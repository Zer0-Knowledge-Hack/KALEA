//! Kalea merchant reward vault (Soroban), v1.
//!
//! The escrow credits a merchant reward when an order is released. The reward is held here for a
//! 7-day vesting period and can then be withdrawn by the merchant. A resolved dispute can slash
//! **unvested** rewards only, so already-vested merchant funds are never touched.
//!
//! Roles:
//! - **escrow**: the only address allowed to call `credit`.
//! - **merchant**: withdraws its own vested rewards.
//! - **arbiter**: applies a resolved dispute loss against unvested rewards. Slashed rewards always
//!   go to the configured insurance fund, and every slash carries a unique case reference.
//! - **admin**: configuration only; it never moves rewards directly. Escrow/arbiter rotations and
//!   admin transfers are delayed or two-step and visible on-chain.
//!
//! The vault holds USDC (the configured token). Credits are recorded in daily vesting buckets and
//! must be backed by the vault's token balance: `credit` only records the ledger entry, and the
//! escrow transfers the reward to the vault in the same transaction before calling it.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token,
    Address, BytesN, Env, Map,
};

/// Rewards vest seven days after the release that credited them, rounded up to the next UTC day.
pub const VESTING_PERIOD_SECS: u64 = 7 * 24 * 60 * 60;
/// Vesting buckets and rotation delay use UTC days.
pub const DAY_SECS: u64 = 24 * 60 * 60;
/// Delay between proposing and applying an escrow or arbiter rotation.
pub const ROTATION_DELAY_SECS: u64 = 3 * DAY_SECS;

const DAY_LEDGERS: u32 = 17_280; // ~5 s per ledger
const INSTANCE_BUMP: u32 = 30 * DAY_LEDGERS;
const INSTANCE_THRESHOLD: u32 = INSTANCE_BUMP - DAY_LEDGERS;
const CREDITS_BUMP: u32 = 60 * DAY_LEDGERS;
const CREDITS_THRESHOLD: u32 = CREDITS_BUMP - DAY_LEDGERS;

/// Minimal client for the escrow's token read, declared locally so the escrow's contract exports
/// are not linked into the vault wasm.
#[contractclient(name = "EscrowTokenClient")]
pub trait EscrowToken {
    fn get_token(env: Env) -> Address;
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    InsufficientUnvested = 2,
    NothingToWithdraw = 3,
    Overflow = 4,
    NotInitialized = 5,
    InvalidEscrow = 6,
    EscrowAlreadySet = 7,
    NoPendingChange = 8,
    ChangeNotReady = 9,
    InsufficientBacking = 10,
    InvalidDestination = 11,
    CaseAlreadyUsed = 12,
    NoPendingAdmin = 13,
}

/// A proposed escrow or arbiter rotation that becomes applicable after `ready_at`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingChange {
    pub address: Address,
    pub ready_at: u64,
}

#[contracttype]
enum Key {
    Admin,
    PendingAdmin,
    Arbiter,
    PendingArbiter,
    Escrow,
    PendingEscrow,
    Token,
    InsuranceFund,
    TotalOwed,
    Credits(Address),
    UsedSlashes,
}

#[contractevent]
pub struct Credited {
    #[topic]
    pub merchant: Address,
    pub amount: i128,
    pub vest_at: u64,
}

#[contractevent]
pub struct Withdrawn {
    #[topic]
    pub merchant: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Slashed {
    #[topic]
    pub merchant: Address,
    pub amount: i128,
    pub to: Address,
    pub case_ref: BytesN<32>,
}

#[contractevent]
pub struct EscrowChanged {
    pub escrow: Address,
}

#[contractevent]
pub struct EscrowProposed {
    pub escrow: Address,
    pub ready_at: u64,
}

#[contractevent]
pub struct EscrowProposalCancelled {
    pub escrow: Address,
}

#[contractevent]
pub struct ArbiterChanged {
    pub arbiter: Address,
}

#[contractevent]
pub struct ArbiterProposed {
    pub arbiter: Address,
    pub ready_at: u64,
}

#[contractevent]
pub struct ArbiterProposalCancelled {
    pub arbiter: Address,
}

#[contractevent]
pub struct AdminProposed {
    pub new_admin: Address,
}

#[contractevent]
pub struct AdminChanged {
    pub admin: Address,
}

#[contract]
pub struct KaleaRewardVault;

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
}

fn admin(env: &Env) -> Address {
    env.storage().instance().get(&Key::Admin).unwrap()
}

fn arbiter(env: &Env) -> Result<Address, Error> {
    env.storage()
        .instance()
        .get(&Key::Arbiter)
        .ok_or(Error::NotInitialized)
}

fn escrow(env: &Env) -> Result<Address, Error> {
    env.storage()
        .instance()
        .get(&Key::Escrow)
        .ok_or(Error::NotInitialized)
}

fn token_address(env: &Env) -> Address {
    env.storage().instance().get(&Key::Token).unwrap()
}

fn insurance_fund(env: &Env) -> Address {
    env.storage().instance().get(&Key::InsuranceFund).unwrap()
}

fn total_owed(env: &Env) -> i128 {
    env.storage().instance().get(&Key::TotalOwed).unwrap_or(0)
}

fn validate_escrow(env: &Env, escrow: &Address) -> Result<(), Error> {
    let escrow_token = EscrowTokenClient::new(env, escrow)
        .try_get_token()
        .map_err(|_| Error::InvalidEscrow)?
        .map_err(|_| Error::InvalidEscrow)?;
    if escrow_token != token_address(env) {
        return Err(Error::InvalidEscrow);
    }
    Ok(())
}

fn load_credits(env: &Env, merchant: &Address) -> Map<u64, i128> {
    let key = Key::Credits(merchant.clone());
    let credits = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| Map::new(env));
    if env.storage().persistent().has(&key) {
        env.storage()
            .persistent()
            .extend_ttl(&key, CREDITS_THRESHOLD, CREDITS_BUMP);
    }
    credits
}

fn save_credits(env: &Env, merchant: &Address, credits: &Map<u64, i128>) {
    let key = Key::Credits(merchant.clone());
    env.storage().persistent().set(&key, credits);
    env.storage()
        .persistent()
        .extend_ttl(&key, CREDITS_THRESHOLD, CREDITS_BUMP);
}

fn vested_of(credits: &Map<u64, i128>, now_day: u64) -> Result<i128, Error> {
    let mut total = 0i128;
    for (day, amount) in credits.iter() {
        if day <= now_day {
            total = total.checked_add(amount).ok_or(Error::Overflow)?;
        }
    }
    Ok(total)
}

fn unvested_of(credits: &Map<u64, i128>, now_day: u64) -> Result<i128, Error> {
    let mut total = 0i128;
    for (day, amount) in credits.iter() {
        if day > now_day {
            total = total.checked_add(amount).ok_or(Error::Overflow)?;
        }
    }
    Ok(total)
}

#[contractimpl]
impl KaleaRewardVault {
    /// Runs once at deployment. `escrow` is set once by the admin afterwards, so the vault can be
    /// deployed before the escrow and the escrow can point at the vault in its constructor.
    pub fn __constructor(
        env: Env,
        admin: Address,
        arbiter: Address,
        token: Address,
        insurance_fund: Address,
    ) {
        env.storage().instance().set(&Key::Admin, &admin);
        env.storage().instance().set(&Key::Arbiter, &arbiter);
        env.storage().instance().set(&Key::Token, &token);
        env.storage()
            .instance()
            .set(&Key::InsuranceFund, &insurance_fund);
        bump_instance(&env);
    }

    /// Registers the escrow allowed to credit rewards. This bootstrap call is allowed once; later
    /// rotations go through `propose_escrow` and the rotation delay.
    pub fn set_escrow(env: Env, escrow: Address) -> Result<(), Error> {
        admin(&env).require_auth();
        if env.storage().instance().has(&Key::Escrow) {
            return Err(Error::EscrowAlreadySet);
        }
        validate_escrow(&env, &escrow)?;
        env.storage().instance().set(&Key::Escrow, &escrow);
        bump_instance(&env);
        EscrowChanged { escrow }.publish(&env);
        Ok(())
    }

    pub fn propose_escrow(env: Env, escrow: Address) -> Result<(), Error> {
        admin(&env).require_auth();
        validate_escrow(&env, &escrow)?;
        let ready_at = env
            .ledger()
            .timestamp()
            .checked_add(ROTATION_DELAY_SECS)
            .ok_or(Error::Overflow)?;
        let pending = PendingChange {
            address: escrow.clone(),
            ready_at,
        };
        env.storage().instance().set(&Key::PendingEscrow, &pending);
        bump_instance(&env);
        EscrowProposed { escrow, ready_at }.publish(&env);
        Ok(())
    }

    pub fn cancel_escrow(env: Env) -> Result<(), Error> {
        admin(&env).require_auth();
        let pending: PendingChange = env
            .storage()
            .instance()
            .get(&Key::PendingEscrow)
            .ok_or(Error::NoPendingChange)?;
        env.storage().instance().remove(&Key::PendingEscrow);
        bump_instance(&env);
        EscrowProposalCancelled {
            escrow: pending.address,
        }
        .publish(&env);
        Ok(())
    }

    /// Applies a proposed escrow rotation once the delay has passed. Anyone can trigger it, since
    /// the new escrow was already announced by the admin.
    pub fn apply_escrow(env: Env) -> Result<(), Error> {
        let pending: PendingChange = env
            .storage()
            .instance()
            .get(&Key::PendingEscrow)
            .ok_or(Error::NoPendingChange)?;
        if env.ledger().timestamp() < pending.ready_at {
            return Err(Error::ChangeNotReady);
        }
        env.storage().instance().remove(&Key::PendingEscrow);
        env.storage().instance().set(&Key::Escrow, &pending.address);
        bump_instance(&env);
        EscrowChanged {
            escrow: pending.address,
        }
        .publish(&env);
        Ok(())
    }

    pub fn propose_arbiter(env: Env, arbiter: Address) -> Result<(), Error> {
        admin(&env).require_auth();
        let ready_at = env
            .ledger()
            .timestamp()
            .checked_add(ROTATION_DELAY_SECS)
            .ok_or(Error::Overflow)?;
        let pending = PendingChange {
            address: arbiter.clone(),
            ready_at,
        };
        env.storage().instance().set(&Key::PendingArbiter, &pending);
        bump_instance(&env);
        ArbiterProposed { arbiter, ready_at }.publish(&env);
        Ok(())
    }

    pub fn cancel_arbiter(env: Env) -> Result<(), Error> {
        admin(&env).require_auth();
        let pending: PendingChange = env
            .storage()
            .instance()
            .get(&Key::PendingArbiter)
            .ok_or(Error::NoPendingChange)?;
        env.storage().instance().remove(&Key::PendingArbiter);
        bump_instance(&env);
        ArbiterProposalCancelled {
            arbiter: pending.address,
        }
        .publish(&env);
        Ok(())
    }

    /// Applies a proposed arbiter rotation once the delay has passed.
    pub fn apply_arbiter(env: Env) -> Result<(), Error> {
        let pending: PendingChange = env
            .storage()
            .instance()
            .get(&Key::PendingArbiter)
            .ok_or(Error::NoPendingChange)?;
        if env.ledger().timestamp() < pending.ready_at {
            return Err(Error::ChangeNotReady);
        }
        env.storage().instance().remove(&Key::PendingArbiter);
        env.storage()
            .instance()
            .set(&Key::Arbiter, &pending.address);
        bump_instance(&env);
        ArbiterChanged {
            arbiter: pending.address,
        }
        .publish(&env);
        Ok(())
    }

    /// Credits one reward to a merchant. Only the registered escrow may call this, in the same
    /// transaction that transfers the reward USDC into the vault. The vault balance must cover
    /// every outstanding ledger entry, so an unfunded credit is always rejected.
    pub fn credit(env: Env, merchant: Address, amount: i128) -> Result<(), Error> {
        escrow(&env)?.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let owed = total_owed(&env)
            .checked_add(amount)
            .ok_or(Error::Overflow)?;
        let balance =
            token::Client::new(&env, &token_address(&env)).balance(&env.current_contract_address());
        if balance < owed {
            return Err(Error::InsufficientBacking);
        }

        let now = env.ledger().timestamp();
        let vest_at = now
            .checked_add(VESTING_PERIOD_SECS)
            .ok_or(Error::Overflow)?;
        let vest_day = vest_at.checked_add(DAY_SECS - 1).ok_or(Error::Overflow)? / DAY_SECS;
        let vest_at = vest_day.checked_mul(DAY_SECS).ok_or(Error::Overflow)?;

        let mut credits = load_credits(&env, &merchant);
        let current = credits.get(vest_day).unwrap_or(0);
        let bucket = current.checked_add(amount).ok_or(Error::Overflow)?;
        credits.set(vest_day, bucket);
        save_credits(&env, &merchant, &credits);
        env.storage().instance().set(&Key::TotalOwed, &owed);
        bump_instance(&env);
        Credited {
            merchant,
            amount,
            vest_at,
        }
        .publish(&env);
        Ok(())
    }

    /// Pays every vested reward to the merchant. Unvested entries stay in the ledger.
    pub fn withdraw(env: Env, merchant: Address) -> Result<i128, Error> {
        merchant.require_auth();
        let now_day = env.ledger().timestamp() / DAY_SECS;
        let credits = load_credits(&env, &merchant);
        let vested = vested_of(&credits, now_day)?;
        if vested == 0 {
            return Err(Error::NothingToWithdraw);
        }

        let mut remaining = Map::new(&env);
        for (day, amount) in credits.iter() {
            if day > now_day {
                remaining.set(day, amount);
            }
        }
        save_credits(&env, &merchant, &remaining);
        let owed = total_owed(&env)
            .checked_sub(vested)
            .ok_or(Error::Overflow)?;
        env.storage().instance().set(&Key::TotalOwed, &owed);
        bump_instance(&env);

        token::Client::new(&env, &token_address(&env)).transfer(
            &env.current_contract_address(),
            &merchant,
            &vested,
        );
        Withdrawn {
            merchant,
            amount: vested,
        }
        .publish(&env);
        Ok(vested)
    }

    /// Applies a resolved dispute loss to unvested rewards. Vested rewards are never touched.
    /// Slashed rewards always go to the vault's configured insurance fund. The case reference is
    /// single-use, and unvested buckets are consumed oldest-first (the latest vesting stays intact
    /// for the fraud buffer).
    pub fn slash(
        env: Env,
        merchant: Address,
        amount: i128,
        to: Address,
        case_ref: BytesN<32>,
    ) -> Result<(), Error> {
        arbiter(&env)?.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if to != insurance_fund(&env) {
            return Err(Error::InvalidDestination);
        }
        let mut used: Map<BytesN<32>, bool> = env
            .storage()
            .instance()
            .get(&Key::UsedSlashes)
            .unwrap_or_else(|| Map::new(&env));
        if used.get(case_ref.clone()).unwrap_or(false) {
            return Err(Error::CaseAlreadyUsed);
        }

        let now_day = env.ledger().timestamp() / DAY_SECS;
        let mut credits = load_credits(&env, &merchant);
        let unvested = unvested_of(&credits, now_day)?;
        if amount > unvested {
            return Err(Error::InsufficientUnvested);
        }

        let mut remaining_to_slash = amount;
        while remaining_to_slash > 0 {
            let mut chosen_day: Option<u64> = None;
            for (day, day_amount) in credits.iter() {
                if day > now_day && day_amount > 0 {
                    chosen_day = match chosen_day {
                        Some(chosen) if chosen <= day => Some(chosen),
                        _ => Some(day),
                    };
                }
            }
            let day = chosen_day.ok_or(Error::InsufficientUnvested)?;
            let day_amount = credits.get(day).ok_or(Error::InsufficientUnvested)?;
            let take = if day_amount < remaining_to_slash {
                day_amount
            } else {
                remaining_to_slash
            };
            let left = day_amount - take;
            if left > 0 {
                credits.set(day, left);
            } else {
                credits.remove(day);
            }
            remaining_to_slash -= take;
        }
        save_credits(&env, &merchant, &credits);
        let owed = total_owed(&env)
            .checked_sub(amount)
            .ok_or(Error::Overflow)?;
        env.storage().instance().set(&Key::TotalOwed, &owed);
        used.set(case_ref.clone(), true);
        env.storage().instance().set(&Key::UsedSlashes, &used);
        bump_instance(&env);

        token::Client::new(&env, &token_address(&env)).transfer(
            &env.current_contract_address(),
            &to,
            &amount,
        );
        Slashed {
            merchant,
            amount,
            to,
            case_ref,
        }
        .publish(&env);
        Ok(())
    }

    // ----- administration (never moves rewards directly) -----

    pub fn propose_admin(env: Env, new_admin: Address) -> Result<(), Error> {
        admin(&env).require_auth();
        env.storage().instance().set(&Key::PendingAdmin, &new_admin);
        bump_instance(&env);
        AdminProposed { new_admin }.publish(&env);
        Ok(())
    }

    pub fn accept_admin(env: Env) -> Result<(), Error> {
        let pending: Address = env
            .storage()
            .instance()
            .get(&Key::PendingAdmin)
            .ok_or(Error::NoPendingAdmin)?;
        pending.require_auth();
        env.storage().instance().remove(&Key::PendingAdmin);
        env.storage().instance().set(&Key::Admin, &pending);
        bump_instance(&env);
        AdminChanged { admin: pending }.publish(&env);
        Ok(())
    }

    // ----- reads -----

    pub fn vested(env: Env, merchant: Address) -> Result<i128, Error> {
        let now_day = env.ledger().timestamp() / DAY_SECS;
        vested_of(&load_credits(&env, &merchant), now_day)
    }

    pub fn unvested(env: Env, merchant: Address) -> Result<i128, Error> {
        let now_day = env.ledger().timestamp() / DAY_SECS;
        unvested_of(&load_credits(&env, &merchant), now_day)
    }

    pub fn total(env: Env, merchant: Address) -> Result<i128, Error> {
        let now_day = env.ledger().timestamp() / DAY_SECS;
        let credits = load_credits(&env, &merchant);
        vested_of(&credits, now_day)?
            .checked_add(unvested_of(&credits, now_day)?)
            .ok_or(Error::Overflow)
    }

    pub fn total_owed(env: Env) -> i128 {
        total_owed(&env)
    }

    pub fn get_admin(env: Env) -> Address {
        admin(&env)
    }

    pub fn get_pending_admin(env: Env) -> Option<Address> {
        env.storage().instance().get(&Key::PendingAdmin)
    }

    pub fn get_arbiter(env: Env) -> Result<Address, Error> {
        arbiter(&env)
    }

    pub fn get_pending_arbiter(env: Env) -> Option<PendingChange> {
        env.storage().instance().get(&Key::PendingArbiter)
    }

    pub fn get_escrow(env: Env) -> Result<Address, Error> {
        escrow(&env)
    }

    pub fn get_pending_escrow(env: Env) -> Option<PendingChange> {
        env.storage().instance().get(&Key::PendingEscrow)
    }

    pub fn get_token(env: Env) -> Address {
        token_address(&env)
    }

    pub fn get_insurance_fund(env: Env) -> Address {
        insurance_fund(&env)
    }
}

#[cfg(test)]
mod test;
