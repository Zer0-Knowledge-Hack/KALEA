//! Kalea per-order USDC escrow (Soroban), v1.
//!
//! Implements the on-chain part of the canonical lifecycle in `docs/order-lifecycle.md`. The `created` status
//! lives in the API; an order exists on-chain from the moment the USDC provider locks funds.
//!
//! ```text
//! lock ──► EscrowLocked ──mark_paid──► FiatSent ──release──────────────► Released
//!              │   ├──cancel──► Cancelled      └──dispute / confirmation timeout──► Disputed
//!              │   └──expire (payment timeout)──► Expired               Disputed ──resolve──► Released | Cancelled
//! ```
//!
//! Roles per order (the same contract serves buys, sells and QR payments):
//! - **depositor**: provides the USDC and receives the fiat (the merchant on a buy, the end user on a sell).
//!   Only the depositor can confirm fiat receipt and release.
//! - **recipient**: receives the USDC and pays the fiat (the end user on a buy, the merchant on a sell).
//!   Marks the fiat as sent, and is the only one who can cancel before that.
//! - **merchant**: whichever of the two is the liquidity provider; earns the reward.
//! - **arbiter**: resolves disputes. **admin**: configuration and time-locked code upgrades; it cannot redirect
//!   the funds of a locked order.
//!
//! The arbiter, reward vault and insurance fund are fixed in each order at lock. The depositor names them in
//! `LockParams` and the lock fails if they differ from the config, so the signature covers them and a later
//! config change only applies to new orders. A pinned reward vault or insurance fund that cannot receive USDC
//! does not block the recipient: its share is deferred to that pinned address and anyone can retry it later.
//!
//! Amounts are fixed at lock: `recipient_amount + reward + insurance`. On release the recipient is paid first and
//! must receive USDC or the release reverts; the reward vault and insurance fund payments are attempted with
//! `try_transfer`, and a failed part stays in the contract as a deferred payment owed to the address fixed at lock.
//! Kalea's fee is never taken from the escrow: it is debited from the integrator's prefunded balance.
//!
//! Security properties:
//! - Every transition requires the signature of the role allowed to make it.
//! - Strict state machine; `Released`, `Cancelled` and `Expired` are terminal, so an order settles exactly once.
//! - Once fiat is marked sent, the escrow is never refunded automatically: it can only be released or disputed.
//! - State is written before token transfers (checks-effects-interactions).
//! - Reward and insurance are capped relative to the recipient amount, so a bad quote cannot drain a lock.
//! - Pausing only blocks new locks; every exit path keeps working while the token accepts the transfers.
//! - Single token fixed in the constructor (no front-runnable `init`); external reference unique per depositor,
//!   so nobody can squat another party's reference; minimum order size; checked arithmetic (overflow checks are
//!   also on in release); two-step admin transfer.
//! - Deferred release payments are stored separately from the order, can only be retried to the address frozen in
//!   the order at lock, and are reported with events. Future code upgrades must preserve that storage key and
//!   retry entry point.
//! - Code upgrades are time-locked and wait for open orders: the admin proposes a wasm hash, no new order can be
//!   locked while the proposal is pending, and it can only be applied after `UPGRADE_DELAY_SECS` and once no order
//!   is open (every locked order has been released, cancelled or expired). A proposal not applied within
//!   `UPGRADE_WINDOW_SECS` of becoming ready goes stale and stops blocking locks. An order that never settles (a
//!   party that never releases or concedes, an arbiter that never decides, a party that cannot receive USDC) holds
//!   upgrades back for as long as it is open: such a change then ships as a new deployment. Every role or config
//!   change emits an event.
//!
//! Trust assumptions: the arbiter decides disputed orders, and the admin (meant to be a multisig) can change the
//! code after the upgrade delay. If the recipient cannot receive the token (no trustline, frozen by the issuer),
//! `release` fails; the order can then be disputed and the arbiter can refund the depositor. If a pinned vault or
//! fund can never receive the token, its deferred payment remains owed to that address; no admin or caller can
//! redirect it through the current functions. A code upgrade waits for open orders but not for deferred payments,
//! which outlive their closed order, so new code could move that USDC. This is accepted so an address that can
//! never receive the token cannot block upgrades forever; upgrades must preserve the deferred storage key and
//! retry entry point, and the admin multisig is trusted not to redirect deferred funds.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, BytesN, ContractExecutable, Env,
};

#[cfg(test)]
mod test;

/// Reward cap: 3% of the recipient amount (the business model uses 1.5%).
pub const MAX_REWARD_BPS: i128 = 300;
/// Insurance cap: 0.5% of the recipient amount (the business model uses about 0.1%).
pub const MAX_INSURANCE_BPS: i128 = 50;
/// Bounds for `payment_timeout` and `confirmation_timeout`, in seconds.
pub const MIN_TIMEOUT_SECS: u64 = 60;
pub const MAX_TIMEOUT_SECS: u64 = 7 * 24 * 60 * 60;
/// Minimum recipient amount: 1 USDC (7 decimals). Blocks dust orders.
pub const MIN_RECIPIENT_AMOUNT: i128 = 10_000_000;
/// Minimum delay between proposing and applying a code upgrade. The upgrade also waits until no order is open.
pub const UPGRADE_DELAY_SECS: u64 = 3 * 24 * 60 * 60;
/// Time after `ready_at` during which a proposed upgrade can be applied; after that it is stale. Long enough for an
/// order locked just before the proposal to run both maximum timeouts and get a dispute decided.
pub const UPGRADE_WINDOW_SECS: u64 = 2 * MAX_TIMEOUT_SECS + 24 * 60 * 60;

const DAY_LEDGERS: u32 = 17_280; // ~5 s per ledger
const INSTANCE_BUMP: u32 = 30 * DAY_LEDGERS;
const INSTANCE_THRESHOLD: u32 = INSTANCE_BUMP - DAY_LEDGERS;
const ORDER_BUMP: u32 = 60 * DAY_LEDGERS;
const ORDER_THRESHOLD: u32 = ORDER_BUMP - DAY_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    InvalidTimeout = 2,
    SameParties = 3,
    InvalidMerchant = 4,
    OrderNotFound = 5,
    InvalidState = 6,
    DeadlinePassed = 7,
    NotExpired = 8,
    Paused = 9,
    DuplicateRef = 10,
    NoPendingAdmin = 11,
    Overflow = 12,
    NotAllowed = 13,
    NoPendingUpgrade = 14,
    UpgradeNotReady = 15,
    // 16 is reserved for the reward vault checks (PR #42).
    UpgradePending = 17,
    UpgradeExpired = 18,
    ArbiterIsParty = 19,
    OrdersOpen = 20,
    ConfigChanged = 21,
    SameVaults = 22,
    NoDeferredPayment = 23,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    EscrowLocked,
    FiatSent,
    Disputed,
    Released,
    Cancelled,
    Expired,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub depositor: Address,
    pub recipient: Address,
    pub merchant: Address,
    pub recipient_amount: i128,
    pub reward: i128,
    pub insurance: i128,
    pub payment_deadline: u64,
    pub confirmation_timeout: u64,
    /// Set when the fiat is marked sent; 0 before that.
    pub confirmation_deadline: u64,
    /// Hash of the payment receipt attached when marking the fiat as sent (zeros before that).
    pub evidence: BytesN<32>,
    pub status: Status,
    pub external_ref: BytesN<32>,
    /// Arbiter, reward vault and insurance fund copied from the config at lock.
    pub arbiter: Address,
    pub reward_vault: Address,
    pub insurance_fund: Address,
}

impl Order {
    pub fn total(&self) -> Result<i128, Error> {
        self.recipient_amount
            .checked_add(self.reward)
            .and_then(|x| x.checked_add(self.insurance))
            .ok_or(Error::Overflow)
    }
}

/// Which of the two non-recipient parts of a release was deferred.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PayoutKind {
    Reward,
    Insurance,
}

/// A release payment that could not be sent during the release transaction.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeferredPayment {
    pub order_id: u64,
    pub kind: PayoutKind,
    pub recipient: Address,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub arbiter: Address,
    pub token: Address,
    pub reward_vault: Address,
    pub insurance_fund: Address,
    pub paused: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LockParams {
    pub depositor: Address,
    pub recipient: Address,
    pub merchant: Address,
    pub recipient_amount: i128,
    pub reward: i128,
    pub insurance: i128,
    pub payment_timeout: u64,
    pub confirmation_timeout: u64,
    pub external_ref: BytesN<32>,
    /// The current config values, named by the depositor so the signature covers them.
    pub arbiter: Address,
    pub reward_vault: Address,
    pub insurance_fund: Address,
}

#[contracttype]
enum Key {
    Config,
    PendingAdmin,
    NextId,
    Order(u64),
    Ref(Address, BytesN<32>),
    PendingUpgrade,
    /// Orders not yet released, cancelled or expired.
    OpenOrders,
    /// A release payment still owed to the address fixed in the order at lock.
    Deferred(u64, PayoutKind),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingUpgrade {
    pub wasm_hash: BytesN<32>,
    pub ready_at: u64,
}

// ---------- events ----------

#[contractevent]
pub struct Locked {
    #[topic]
    pub id: u64,
    pub depositor: Address,
    pub recipient: Address,
    pub merchant: Address,
    pub external_ref: BytesN<32>,
    pub arbiter: Address,
    pub reward_vault: Address,
    pub insurance_fund: Address,
    pub recipient_amount: i128,
    pub reward: i128,
    pub insurance: i128,
    pub total: i128,
    pub payment_deadline: u64,
}

#[contractevent]
pub struct FiatSent {
    #[topic]
    pub id: u64,
    pub evidence: BytesN<32>,
    pub confirmation_deadline: u64,
}

#[contractevent]
pub struct Released {
    #[topic]
    pub id: u64,
    pub merchant: Address,
    pub recipient_amount: i128,
    pub reward: i128,
    pub insurance: i128,
}

#[contractevent]
pub struct Refunded {
    #[topic]
    pub id: u64,
    pub status: Status,
    pub amount: i128,
}

#[contractevent]
pub struct PayoutDeferred {
    #[topic]
    pub id: u64,
    pub kind: PayoutKind,
    pub recipient: Address,
    pub amount: i128,
}

#[contractevent]
pub struct PayoutRetried {
    #[topic]
    pub id: u64,
    pub kind: PayoutKind,
    pub recipient: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Resolved {
    #[topic]
    pub id: u64,
    pub arbiter: Address,
    pub fiat_was_paid: bool,
}

#[contractevent]
pub struct Disputed {
    #[topic]
    pub id: u64,
    pub by: Address,
}

#[contractevent]
pub struct ConfigChanged {
    pub admin: Address,
    pub arbiter: Address,
    pub reward_vault: Address,
    pub insurance_fund: Address,
    pub paused: bool,
}

#[contractevent]
pub struct AdminProposed {
    pub new_admin: Address,
}

#[contractevent]
pub struct UpgradeProposed {
    pub wasm_hash: BytesN<32>,
    pub ready_at: u64,
}

#[contractevent]
pub struct UpgradeCancelled {
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
pub struct Upgraded {
    pub wasm_hash: BytesN<32>,
}

// ---------- helpers ----------

#[contract]
pub struct KaleaEscrow;

fn config(env: &Env) -> Config {
    env.storage().instance().get(&Key::Config).unwrap()
}

fn save_config(env: &Env, c: &Config) {
    env.storage().instance().set(&Key::Config, c);
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
    ConfigChanged {
        admin: c.admin.clone(),
        arbiter: c.arbiter.clone(),
        reward_vault: c.reward_vault.clone(),
        insurance_fund: c.insurance_fund.clone(),
        paused: c.paused,
    }
    .publish(env);
}

/// The reward vault and the insurance fund hold different money, so they are never the same account.
fn check_vaults(c: &Config) -> Result<(), Error> {
    if c.reward_vault == c.insurance_fund {
        return Err(Error::SameVaults);
    }
    Ok(())
}

fn load(env: &Env, id: u64) -> Result<Order, Error> {
    let key = Key::Order(id);
    let o: Order = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(Error::OrderNotFound)?;
    env.storage()
        .persistent()
        .extend_ttl(&key, ORDER_THRESHOLD, ORDER_BUMP);
    // exits must keep the contract alive too, not only new locks
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
    Ok(o)
}

/// The config as it applies to one order: the payout addresses and the arbiter fixed at lock.
fn order_config(c: Config, o: &Order) -> Config {
    Config {
        arbiter: o.arbiter.clone(),
        reward_vault: o.reward_vault.clone(),
        insurance_fund: o.insurance_fund.clone(),
        ..c
    }
}

fn save(env: &Env, id: u64, o: &Order) {
    let key = Key::Order(id);
    env.storage().persistent().set(&key, o);
    env.storage()
        .persistent()
        .extend_ttl(&key, ORDER_THRESHOLD, ORDER_BUMP);
}

fn open_orders(env: &Env) -> u64 {
    env.storage().instance().get(&Key::OpenOrders).unwrap_or(0)
}

/// Counts an order leaving the open set (released, cancelled, expired or resolved).
fn close_order(env: &Env) -> Result<(), Error> {
    let n = open_orders(env).checked_sub(1).ok_or(Error::Overflow)?;
    env.storage().instance().set(&Key::OpenOrders, &n);
    Ok(())
}

/// A proposal blocks locks until it is applied, cancelled or stale.
fn upgrade_pending(env: &Env) -> bool {
    let p: Option<PendingUpgrade> = env.storage().instance().get(&Key::PendingUpgrade);
    p.is_some_and(|p| env.ledger().timestamp() < p.ready_at.saturating_add(UPGRADE_WINDOW_SECS))
}

/// `part <= base * cap_bps / 10_000`, with checked arithmetic.
pub fn within_cap(part: i128, base: i128, cap_bps: i128) -> Result<bool, Error> {
    let lhs = part.checked_mul(10_000).ok_or(Error::Overflow)?;
    let rhs = base.checked_mul(cap_bps).ok_or(Error::Overflow)?;
    Ok(lhs <= rhs)
}

fn check_timeout(t: u64) -> Result<(), Error> {
    if (MIN_TIMEOUT_SECS..=MAX_TIMEOUT_SECS).contains(&t) {
        Ok(())
    } else {
        Err(Error::InvalidTimeout)
    }
}

fn record_deferred_payment(
    env: &Env,
    id: u64,
    kind: PayoutKind,
    recipient: &Address,
    amount: i128,
) {
    let payment = DeferredPayment {
        order_id: id,
        kind,
        recipient: recipient.clone(),
        amount,
    };
    let key = Key::Deferred(id, kind);
    env.storage().persistent().set(&key, &payment);
    env.storage()
        .persistent()
        .extend_ttl(&key, ORDER_THRESHOLD, ORDER_BUMP);
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
    PayoutDeferred {
        id,
        kind,
        recipient: recipient.clone(),
        amount,
    }
    .publish(env);
}

fn try_transfer(tk: &token::Client<'_>, from: &Address, to: &Address, amount: i128) -> bool {
    matches!(tk.try_transfer(from, to, &amount), Ok(Ok(())))
}

/// Pays the release split. The recipient must receive USDC or the whole transaction reverts. A reward vault or
/// insurance fund that cannot receive its part leaves that amount deferred in the contract, owed to the address
/// fixed in the order at lock. The order must already be saved as `Released`.
fn pay_release(env: &Env, c: &Config, id: u64, o: &Order) {
    let tk = token::Client::new(env, &c.token);
    let me = env.current_contract_address();
    tk.transfer(&me, &o.recipient, &o.recipient_amount);
    if o.reward > 0 && !try_transfer(&tk, &me, &c.reward_vault, o.reward) {
        record_deferred_payment(env, id, PayoutKind::Reward, &c.reward_vault, o.reward);
    }
    if o.insurance > 0 && !try_transfer(&tk, &me, &c.insurance_fund, o.insurance) {
        record_deferred_payment(
            env,
            id,
            PayoutKind::Insurance,
            &c.insurance_fund,
            o.insurance,
        );
    }
    Released {
        id,
        merchant: o.merchant.clone(),
        recipient_amount: o.recipient_amount,
        reward: o.reward,
        insurance: o.insurance,
    }
    .publish(env);
}

/// Returns the full locked amount to the depositor. The order must already be saved as `Cancelled` or `Expired`.
fn pay_refund(env: &Env, c: &Config, id: u64, o: &Order) -> Result<(), Error> {
    let total = o.total()?;
    token::Client::new(env, &c.token).transfer(
        &env.current_contract_address(),
        &o.depositor,
        &total,
    );
    Refunded {
        id,
        status: o.status,
        amount: total,
    }
    .publish(env);
    Ok(())
}

#[contractimpl]
impl KaleaEscrow {
    /// Runs once at deployment, so there is no `init` a third party could call first.
    pub fn __constructor(
        env: Env,
        admin: Address,
        arbiter: Address,
        token: Address,
        reward_vault: Address,
        insurance_fund: Address,
    ) {
        let c = Config {
            admin,
            arbiter,
            token,
            reward_vault,
            insurance_fund,
            paused: false,
        };
        if let Err(e) = check_vaults(&c) {
            panic_with_error!(&env, e);
        }
        env.storage().instance().set(&Key::Config, &c);
        env.storage().instance().set(&Key::NextId, &0u64);
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
    }

    // ----- order lifecycle -----

    /// `created -> escrow_locked`: the USDC provider locks the fixed total. Returns the on-chain order id.
    pub fn lock(env: Env, p: LockParams) -> Result<u64, Error> {
        p.depositor.require_auth();
        let c = config(&env);
        if c.paused {
            return Err(Error::Paused);
        }
        if upgrade_pending(&env) {
            return Err(Error::UpgradePending);
        }
        if p.arbiter != c.arbiter
            || p.reward_vault != c.reward_vault
            || p.insurance_fund != c.insurance_fund
        {
            return Err(Error::ConfigChanged);
        }
        if p.depositor == p.recipient {
            return Err(Error::SameParties);
        }
        if p.depositor == c.arbiter || p.recipient == c.arbiter {
            return Err(Error::ArbiterIsParty);
        }
        if p.merchant != p.depositor && p.merchant != p.recipient {
            return Err(Error::InvalidMerchant);
        }
        if p.recipient_amount < MIN_RECIPIENT_AMOUNT || p.reward < 0 || p.insurance < 0 {
            return Err(Error::InvalidAmount);
        }
        if !within_cap(p.reward, p.recipient_amount, MAX_REWARD_BPS)?
            || !within_cap(p.insurance, p.recipient_amount, MAX_INSURANCE_BPS)?
        {
            return Err(Error::InvalidAmount);
        }
        check_timeout(p.payment_timeout)?;
        check_timeout(p.confirmation_timeout)?;
        let ref_key = Key::Ref(p.depositor.clone(), p.external_ref.clone());
        if env.storage().persistent().has(&ref_key) {
            return Err(Error::DuplicateRef);
        }
        let payment_deadline = env
            .ledger()
            .timestamp()
            .checked_add(p.payment_timeout)
            .ok_or(Error::Overflow)?;
        let id: u64 = env.storage().instance().get(&Key::NextId).unwrap_or(0);
        let next = id.checked_add(1).ok_or(Error::Overflow)?;
        let open = open_orders(&env).checked_add(1).ok_or(Error::Overflow)?;
        let o = Order {
            depositor: p.depositor.clone(),
            recipient: p.recipient.clone(),
            merchant: p.merchant.clone(),
            recipient_amount: p.recipient_amount,
            reward: p.reward,
            insurance: p.insurance,
            payment_deadline,
            confirmation_timeout: p.confirmation_timeout,
            confirmation_deadline: 0,
            evidence: BytesN::from_array(&env, &[0; 32]),
            status: Status::EscrowLocked,
            external_ref: p.external_ref.clone(),
            arbiter: p.arbiter.clone(),
            reward_vault: p.reward_vault.clone(),
            insurance_fund: p.insurance_fund.clone(),
        };
        let total = o.total()?;

        // effects before the token interaction
        env.storage().instance().set(&Key::NextId, &next);
        env.storage().instance().set(&Key::OpenOrders, &open);
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
        save(&env, id, &o);
        env.storage().persistent().set(&ref_key, &id);
        env.storage()
            .persistent()
            .extend_ttl(&ref_key, ORDER_THRESHOLD, ORDER_BUMP);

        token::Client::new(&env, &c.token).transfer(
            &p.depositor,
            env.current_contract_address(),
            &total,
        );
        Locked {
            id,
            depositor: p.depositor,
            recipient: p.recipient,
            merchant: p.merchant,
            external_ref: p.external_ref,
            arbiter: p.arbiter,
            reward_vault: p.reward_vault,
            insurance_fund: p.insurance_fund,
            recipient_amount: p.recipient_amount,
            reward: p.reward,
            insurance: p.insurance,
            total,
            payment_deadline,
        }
        .publish(&env);
        Ok(id)
    }

    /// `escrow_locked -> fiat_sent`: the fiat payer (the recipient) marks the local payment as sent, before the
    /// payment deadline, attaching the receipt hash. From here the escrow is never refunded automatically.
    pub fn mark_paid(env: Env, id: u64, evidence: BytesN<32>) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        o.recipient.require_auth();
        if o.status != Status::EscrowLocked {
            return Err(Error::InvalidState);
        }
        let now = env.ledger().timestamp();
        if now >= o.payment_deadline {
            return Err(Error::DeadlinePassed);
        }
        o.status = Status::FiatSent;
        o.confirmation_deadline = now
            .checked_add(o.confirmation_timeout)
            .ok_or(Error::Overflow)?;
        o.evidence = evidence.clone();
        save(&env, id, &o);
        FiatSent {
            id,
            evidence,
            confirmation_deadline: o.confirmation_deadline,
        }
        .publish(&env);
        Ok(())
    }

    /// `fiat_sent -> released`: the fiat recipient (the depositor) confirms receipt. Also valid while disputed
    /// (the depositor concedes).
    pub fn release(env: Env, id: u64) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        o.depositor.require_auth();
        if o.status != Status::FiatSent && o.status != Status::Disputed {
            return Err(Error::InvalidState);
        }
        o.status = Status::Released;
        save(&env, id, &o);
        close_order(&env)?;
        pay_release(&env, &order_config(config(&env), &o), id, &o);
        Ok(())
    }

    /// Retries a deferred reward or insurance payment to the address fixed in the order at lock. Permissionless,
    /// and the destination cannot be changed by the caller or the admin.
    pub fn retry_payout(env: Env, id: u64, kind: PayoutKind) -> Result<(), Error> {
        let key = Key::Deferred(id, kind);
        let payment: DeferredPayment = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NoDeferredPayment)?;
        env.storage().persistent().remove(&key);
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
        let c = config(&env);
        token::Client::new(&env, &c.token).transfer(
            &env.current_contract_address(),
            &payment.recipient,
            &payment.amount,
        );
        PayoutRetried {
            id,
            kind,
            recipient: payment.recipient,
            amount: payment.amount,
        }
        .publish(&env);
        Ok(())
    }

    /// `escrow_locked -> cancelled`: the recipient cancels before fiat is sent. Nobody else can, because only
    /// the fiat payer knows whether the payment has left. The full total goes back to the depositor.
    pub fn cancel(env: Env, id: u64, caller: Address) -> Result<(), Error> {
        caller.require_auth();
        let c = config(&env);
        let mut o = load(&env, id)?;
        if caller != o.recipient {
            return Err(Error::NotAllowed);
        }
        if o.status != Status::EscrowLocked {
            return Err(Error::InvalidState);
        }
        o.status = Status::Cancelled;
        save(&env, id, &o);
        close_order(&env)?;
        pay_refund(&env, &c, id, &o)
    }

    /// `escrow_locked -> expired`: after the payment timeout, anyone can return the funds to the depositor (the
    /// only possible destination).
    pub fn expire(env: Env, id: u64) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        if o.status != Status::EscrowLocked {
            return Err(Error::InvalidState);
        }
        if env.ledger().timestamp() < o.payment_deadline {
            return Err(Error::NotExpired);
        }
        o.status = Status::Expired;
        save(&env, id, &o);
        close_order(&env)?;
        pay_refund(&env, &config(&env), id, &o)
    }

    /// `fiat_sent -> disputed`: either party can dispute at any time; after the confirmation timeout anyone can
    /// (the canonical "confirmation_timeout -> disputed" rule).
    pub fn dispute(env: Env, id: u64, caller: Address) -> Result<(), Error> {
        caller.require_auth();
        let mut o = load(&env, id)?;
        if o.status != Status::FiatSent {
            return Err(Error::InvalidState);
        }
        let party = caller == o.depositor || caller == o.recipient;
        if !party && env.ledger().timestamp() < o.confirmation_deadline {
            return Err(Error::NotAllowed);
        }
        o.status = Status::Disputed;
        save(&env, id, &o);
        Disputed { id, by: caller }.publish(&env);
        Ok(())
    }

    /// `disputed -> released | cancelled`, decided by the order's arbiter (the one set when it was locked).
    pub fn resolve(env: Env, id: u64, fiat_was_paid: bool) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        o.arbiter.require_auth();
        let c = order_config(config(&env), &o);
        if o.status != Status::Disputed {
            return Err(Error::InvalidState);
        }
        Resolved {
            id,
            arbiter: o.arbiter.clone(),
            fiat_was_paid,
        }
        .publish(&env);
        close_order(&env)?;
        if fiat_was_paid {
            o.status = Status::Released;
            save(&env, id, &o);
            pay_release(&env, &c, id, &o);
            Ok(())
        } else {
            o.status = Status::Cancelled;
            save(&env, id, &o);
            pay_refund(&env, &c, id, &o)
        }
    }

    // ----- administration (never moves order funds) -----

    pub fn set_paused(env: Env, paused: bool) {
        let mut c = config(&env);
        c.admin.require_auth();
        c.paused = paused;
        save_config(&env, &c);
    }

    pub fn set_arbiter(env: Env, arbiter: Address) {
        let mut c = config(&env);
        c.admin.require_auth();
        c.arbiter = arbiter;
        save_config(&env, &c);
    }

    pub fn set_reward_vault(env: Env, reward_vault: Address) -> Result<(), Error> {
        let mut c = config(&env);
        c.admin.require_auth();
        c.reward_vault = reward_vault;
        check_vaults(&c)?;
        save_config(&env, &c);
        Ok(())
    }

    pub fn set_insurance_fund(env: Env, insurance_fund: Address) -> Result<(), Error> {
        let mut c = config(&env);
        c.admin.require_auth();
        c.insurance_fund = insurance_fund;
        check_vaults(&c)?;
        save_config(&env, &c);
        Ok(())
    }

    /// Step 1 of the admin transfer: the current admin proposes.
    pub fn propose_admin(env: Env, new_admin: Address) {
        config(&env).admin.require_auth();
        env.storage().instance().set(&Key::PendingAdmin, &new_admin);
        AdminProposed { new_admin }.publish(&env);
    }

    /// Step 2: the proposed admin accepts by signing (a mistyped address can never take control).
    pub fn accept_admin(env: Env) -> Result<(), Error> {
        let pending: Address = env
            .storage()
            .instance()
            .get(&Key::PendingAdmin)
            .ok_or(Error::NoPendingAdmin)?;
        pending.require_auth();
        let mut c = config(&env);
        c.admin = pending;
        env.storage().instance().remove(&Key::PendingAdmin);
        save_config(&env, &c);
        Ok(())
    }

    /// Step 1 of an upgrade (admin only): announces the new code. It can be applied after `UPGRADE_DELAY_SECS`.
    /// A new proposal replaces a pending one and restarts the delay.
    pub fn propose_upgrade(env: Env, wasm_hash: BytesN<32>) -> Result<(), Error> {
        config(&env).admin.require_auth();
        let ready_at = env
            .ledger()
            .timestamp()
            .checked_add(UPGRADE_DELAY_SECS)
            .ok_or(Error::Overflow)?;
        env.storage().instance().set(
            &Key::PendingUpgrade,
            &PendingUpgrade {
                wasm_hash: wasm_hash.clone(),
                ready_at,
            },
        );
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
        UpgradeProposed {
            wasm_hash,
            ready_at,
        }
        .publish(&env);
        Ok(())
    }

    /// Withdraws a proposed upgrade (admin only).
    pub fn cancel_upgrade(env: Env) -> Result<(), Error> {
        config(&env).admin.require_auth();
        let p: PendingUpgrade = env
            .storage()
            .instance()
            .get(&Key::PendingUpgrade)
            .ok_or(Error::NoPendingUpgrade)?;
        env.storage().instance().remove(&Key::PendingUpgrade);
        UpgradeCancelled {
            wasm_hash: p.wasm_hash,
        }
        .publish(&env);
        Ok(())
    }

    /// Step 2: applies the announced code once the delay has passed, before the proposal goes stale, and only when no
    /// order is open. Anyone can trigger it, because the code was already chosen and announced by the admin.
    pub fn upgrade(env: Env) -> Result<(), Error> {
        let p: PendingUpgrade = env
            .storage()
            .instance()
            .get(&Key::PendingUpgrade)
            .ok_or(Error::NoPendingUpgrade)?;
        let now = env.ledger().timestamp();
        if now < p.ready_at {
            return Err(Error::UpgradeNotReady);
        }
        if now >= p.ready_at.saturating_add(UPGRADE_WINDOW_SECS) {
            return Err(Error::UpgradeExpired);
        }
        if open_orders(&env) > 0 {
            return Err(Error::OrdersOpen);
        }
        env.storage().instance().remove(&Key::PendingUpgrade);
        Upgraded {
            wasm_hash: p.wasm_hash.clone(),
        }
        .publish(&env);
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(p.wasm_hash));
        Ok(())
    }

    pub fn pending_upgrade(env: Env) -> Option<PendingUpgrade> {
        env.storage().instance().get(&Key::PendingUpgrade)
    }

    // ----- reads -----

    pub fn get_order(env: Env, id: u64) -> Result<Order, Error> {
        load(&env, id)
    }

    pub fn order_by_ref(
        env: Env,
        depositor: Address,
        external_ref: BytesN<32>,
    ) -> Result<u64, Error> {
        env.storage()
            .persistent()
            .get(&Key::Ref(depositor, external_ref))
            .ok_or(Error::OrderNotFound)
    }

    pub fn get_config(env: Env) -> Config {
        config(&env)
    }

    /// The deferred reward or insurance payment still owed for an order, if any.
    pub fn get_deferred_payment(env: Env, id: u64, kind: PayoutKind) -> Option<DeferredPayment> {
        let key = Key::Deferred(id, kind);
        let payment: Option<DeferredPayment> = env.storage().persistent().get(&key);
        if payment.is_some() {
            env.storage()
                .persistent()
                .extend_ttl(&key, ORDER_THRESHOLD, ORDER_BUMP);
        }
        payment
    }
}
