#![cfg(test)]
extern crate std;

use super::*;
use kalea_insurance_fund::{KaleaInsuranceFund, KaleaInsuranceFundClient};
use kalea_reward_vault::{
    Error as VaultError, KaleaRewardVault, KaleaRewardVaultClient, DAY_SECS, VESTING_PERIOD_SECS,
};
use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, IssuerFlags, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    IntoVal, Symbol,
};

const UNIT: i128 = 10_000_000; // 1 USDC, 7 decimals
const PAY: u64 = 30 * 60; // payment_timeout
const CONF: u64 = 2 * 60 * 60; // confirmation_timeout
const START: u64 = 1_700_000_000;

struct S<'a> {
    env: Env,
    esc: KaleaEscrowClient<'a>,
    usdc: TokenClient<'a>,
    reward_vault: KaleaRewardVaultClient<'a>,
    insurance: KaleaInsuranceFundClient<'a>,
    admin: Address,
    arbiter: Address,
    vault: Address,
    fund: Address,
    merchant: Address,
    user: Address,
}

fn setup() -> S<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = START);
    let g = || Address::generate(&env);
    let (admin, arbiter, merchant, user) = (g(), g(), g(), g());
    let sac = env.register_stellar_asset_contract_v2(g());
    // USDC on Stellar is issued with AUTH_REVOCABLE (Circle can freeze accounts)
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    StellarAssetClient::new(&env, &sac.address()).mint(&merchant, &(10_000 * UNIT));
    StellarAssetClient::new(&env, &sac.address()).mint(&user, &(10_000 * UNIT));

    // Deploy the fund first, then the vault (whose slash destination is the fund); the vault learns
    // the escrow address after the escrow exists.
    let fund = env.register(KaleaInsuranceFund, (admin.clone(), sac.address()));
    let vault = env.register(
        KaleaRewardVault,
        (admin.clone(), arbiter.clone(), sac.address(), fund.clone()),
    );
    let id = env.register(
        KaleaEscrow,
        (
            admin.clone(),
            arbiter.clone(),
            sac.address(),
            vault.clone(),
            fund.clone(),
        ),
    );
    let esc = KaleaEscrowClient::new(&env, &id);
    let usdc = TokenClient::new(&env, &sac.address());
    let reward_vault = KaleaRewardVaultClient::new(&env, &vault);
    reward_vault.set_escrow(&id);
    let insurance = KaleaInsuranceFundClient::new(&env, &fund);
    S {
        env,
        esc,
        usdc,
        reward_vault,
        insurance,
        admin,
        arbiter,
        vault,
        fund,
        merchant,
        user,
    }
}

fn rf(env: &Env, n: u8) -> BytesN<32> {
    BytesN::from_array(env, &[n; 32])
}

/// Business-model example: 100 USDC to the recipient + 1.5 reward + 0.1 insurance = 101.6 locked.
fn params(
    s: &S,
    depositor: &Address,
    recipient: &Address,
    merchant: &Address,
    n: u8,
) -> LockParams {
    LockParams {
        depositor: depositor.clone(),
        recipient: recipient.clone(),
        merchant: merchant.clone(),
        recipient_amount: 100 * UNIT,
        reward: 15 * UNIT / 10,
        insurance: UNIT / 10,
        payment_timeout: PAY,
        confirmation_timeout: CONF,
        external_ref: rf(&s.env, n),
        arbiter: s.esc.get_config().arbiter,
        reward_vault: s.esc.get_config().reward_vault,
        insurance_fund: s.esc.get_config().insurance_fund,
    }
}

/// Deploys another reward vault registered to this escrow.
fn new_vault(s: &S) -> Address {
    let vault = s.env.register(
        KaleaRewardVault,
        (
            s.admin.clone(),
            s.arbiter.clone(),
            s.usdc.address.clone(),
            s.fund.clone(),
        ),
    );
    KaleaRewardVaultClient::new(&s.env, &vault).set_escrow(&s.esc.address);
    vault
}

/// Buy (on-ramp): the merchant locks USDC, the end user pays fiat.
fn buy(s: &S, n: u8) -> u64 {
    s.esc.lock(&params(s, &s.merchant, &s.user, &s.merchant, n))
}

/// Sell (off-ramp): the end user locks USDC, the merchant pays fiat.
fn sell(s: &S, n: u8) -> u64 {
    s.esc.lock(&params(s, &s.user, &s.merchant, &s.merchant, n))
}

fn ev(s: &S) -> BytesN<32> {
    BytesN::from_array(&s.env, &[0xab; 32])
}

fn advance(s: &S, secs: u64) {
    s.env.ledger().with_mut(|l| l.timestamp += secs);
}

fn signed_by(s: &S, who: &Address, f: &str) -> bool {
    s.env.auths().iter().any(|(a, inv)| a == who && matches!(&inv.function, AuthorizedFunction::Contract((c, name, _)) if *c == s.esc.address && *name == Symbol::new(&s.env, f)))
}

fn status(s: &S, id: u64) -> Status {
    s.esc.get_order(&id).status
}

// ---------------- constructor ----------------

#[test]
fn constructor_stores_config() {
    let s = setup();
    let c = s.esc.get_config();
    assert_eq!(
        (
            c.admin,
            c.arbiter,
            c.reward_vault,
            c.insurance_fund,
            c.token
        ),
        (
            s.admin.clone(),
            s.arbiter.clone(),
            s.vault.clone(),
            s.fund.clone(),
            s.usdc.address.clone()
        )
    );
    assert!(!c.paused);
}

#[test]
#[should_panic(expected = "Error(Contract, #22)")]
fn constructor_rejects_one_account_for_vault_and_fund() {
    let env = Env::default();
    let g = || Address::generate(&env);
    let shared = g();
    env.register(KaleaEscrow, (g(), g(), g(), shared.clone(), shared));
}

// ---------------- lock ----------------

#[test]
fn lock_takes_the_fixed_total_and_requires_the_depositor() {
    let s = setup();
    let id = buy(&s, 1);
    assert!(signed_by(&s, &s.merchant, "lock"));
    assert_eq!(id, 0);
    assert_eq!(s.usdc.balance(&s.esc.address), 1016 * UNIT / 10);
    assert_eq!(
        s.usdc.balance(&s.merchant),
        10_000 * UNIT - 1016 * UNIT / 10
    );
    let o = s.esc.get_order(&id);
    assert_eq!(o.status, Status::EscrowLocked);
    assert_eq!(o.payment_deadline, START + PAY);
    assert_eq!(o.confirmation_deadline, 0);
    assert_eq!(s.esc.order_by_ref(&s.merchant, &rf(&s.env, 1)), id);
}

#[test]
fn ids_are_sequential() {
    let s = setup();
    assert_eq!(buy(&s, 1), 0);
    assert_eq!(sell(&s, 2), 1);
    assert_eq!(buy(&s, 3), 2);
}

#[test]
fn lock_validates_parties() {
    let s = setup();
    let other = Address::generate(&s.env);
    assert_eq!(
        s.esc
            .try_lock(&params(&s, &s.merchant, &s.merchant, &s.merchant, 1)),
        Err(Ok(Error::SameParties))
    );
    assert_eq!(
        s.esc.try_lock(&params(&s, &s.merchant, &s.user, &other, 1)),
        Err(Ok(Error::InvalidMerchant))
    );
}

#[test]
fn lock_validates_amounts_and_caps() {
    let s = setup();
    let base = params(&s, &s.merchant, &s.user, &s.merchant, 1);
    let mut p = base.clone();
    p.recipient_amount = 0;
    assert_eq!(s.esc.try_lock(&p), Err(Ok(Error::InvalidAmount)));
    let mut p = base.clone();
    p.reward = -1;
    assert_eq!(s.esc.try_lock(&p), Err(Ok(Error::InvalidAmount)));
    let mut p = base.clone();
    p.insurance = -1;
    assert_eq!(s.esc.try_lock(&p), Err(Ok(Error::InvalidAmount)));
    // reward cap 3%: 3 USDC on 100 is allowed, 3 USDC + 1 stroop is not
    let mut p = base.clone();
    p.reward = 3 * UNIT + 1;
    assert_eq!(s.esc.try_lock(&p), Err(Ok(Error::InvalidAmount)));
    // insurance cap 0.5%
    let mut p = base.clone();
    p.insurance = UNIT / 2 + 1;
    assert_eq!(s.esc.try_lock(&p), Err(Ok(Error::InvalidAmount)));
    let mut p = base.clone();
    p.reward = 3 * UNIT;
    p.insurance = UNIT / 2;
    s.esc.lock(&p);
    // zero reward and insurance are valid
    let mut p = base;
    p.reward = 0;
    p.insurance = 0;
    p.external_ref = rf(&s.env, 2);
    s.esc.lock(&p);
}

#[test]
fn lock_validates_timeouts() {
    let s = setup();
    let base = params(&s, &s.merchant, &s.user, &s.merchant, 1);
    for (pay, conf) in [
        (MIN_TIMEOUT_SECS - 1, CONF),
        (MAX_TIMEOUT_SECS + 1, CONF),
        (PAY, MIN_TIMEOUT_SECS - 1),
        (PAY, MAX_TIMEOUT_SECS + 1),
    ] {
        let mut p = base.clone();
        p.payment_timeout = pay;
        p.confirmation_timeout = conf;
        assert_eq!(s.esc.try_lock(&p), Err(Ok(Error::InvalidTimeout)));
    }
    let mut p = base;
    p.payment_timeout = MIN_TIMEOUT_SECS;
    p.confirmation_timeout = MAX_TIMEOUT_SECS;
    s.esc.lock(&p);
}

#[test]
fn lock_rejects_duplicate_reference() {
    let s = setup();
    buy(&s, 7);
    assert_eq!(
        s.esc
            .try_lock(&params(&s, &s.merchant, &s.user, &s.merchant, 7)),
        Err(Ok(Error::DuplicateRef))
    );
}

#[test]
fn a_reference_cannot_be_squatted_by_another_depositor() {
    // an attacker locking first with the same reference does not block the real order
    let s = setup();
    let attacker = Address::generate(&s.env);
    StellarAssetClient::new(&s.env, &s.usdc.address).mint(&attacker, &(10 * UNIT));
    let mut p = params(&s, &attacker, &s.user, &attacker, 7);
    p.recipient_amount = MIN_RECIPIENT_AMOUNT;
    p.reward = 0;
    p.insurance = 0;
    let squat = s.esc.lock(&p);
    let real = buy(&s, 7);
    assert_ne!(squat, real);
    assert_eq!(s.esc.order_by_ref(&s.merchant, &rf(&s.env, 7)), real);
}

#[test]
fn lock_rejects_dust_orders() {
    let s = setup();
    let mut p = params(&s, &s.merchant, &s.user, &s.merchant, 1);
    p.recipient_amount = MIN_RECIPIENT_AMOUNT - 1;
    p.reward = 0;
    p.insurance = 0;
    assert_eq!(s.esc.try_lock(&p), Err(Ok(Error::InvalidAmount)));
    p.recipient_amount = MIN_RECIPIENT_AMOUNT;
    s.esc.lock(&p);
}

#[test]
fn frozen_recipient_can_be_refunded_through_a_dispute() {
    // the issuer revokes the recipient's authorization: release fails, the arbiter refunds the depositor
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    StellarAssetClient::new(&s.env, &s.usdc.address).set_authorized(&s.user, &false);
    assert!(s.esc.try_release(&id).is_err());
    assert_eq!(status(&s, id), Status::FiatSent);
    s.esc.dispute(&id, &s.merchant);
    s.esc.resolve(&id, &false);
    assert_eq!(s.usdc.balance(&s.merchant), 10_000 * UNIT);
    assert_eq!(s.usdc.balance(&s.esc.address), 0);
}

#[test]
fn failed_lock_leaves_no_trace() {
    let s = setup();
    let broke = Address::generate(&s.env);
    assert!(s
        .esc
        .try_lock(&params(&s, &broke, &s.user, &broke, 1))
        .is_err());
    assert_eq!(s.esc.try_get_order(&0), Err(Ok(Error::OrderNotFound)));
    assert_eq!(
        s.esc.try_order_by_ref(&broke, &rf(&s.env, 1)),
        Err(Ok(Error::OrderNotFound))
    );
    assert_eq!(buy(&s, 1), 0);
}

#[test]
fn pause_blocks_only_new_locks() {
    let s = setup();
    let a = buy(&s, 1);
    let b = buy(&s, 2);
    let c = buy(&s, 3);
    let d = buy(&s, 4);
    s.esc.set_paused(&true);
    assert_eq!(
        s.esc
            .try_lock(&params(&s, &s.merchant, &s.user, &s.merchant, 9)),
        Err(Ok(Error::Paused))
    );
    s.esc.mark_paid(&a, &ev(&s));
    s.esc.release(&a);
    s.esc.cancel(&b, &s.user);
    s.esc.mark_paid(&c, &ev(&s));
    s.esc.dispute(&c, &s.user);
    s.esc.resolve(&c, &false);
    advance(&s, PAY);
    s.esc.expire(&d);
    assert_eq!(s.usdc.balance(&s.esc.address), 0);
    s.esc.set_paused(&false);
    buy(&s, 9);
}

// ---------------- buy (on-ramp) happy path ----------------

#[test]
fn buy_full_flow_splits_recipient_reward_and_insurance() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    assert!(signed_by(&s, &s.user, "mark_paid"));
    let o = s.esc.get_order(&id);
    assert_eq!(o.status, Status::FiatSent);
    assert_eq!(o.evidence, ev(&s));
    assert_eq!(o.confirmation_deadline, START + CONF);
    s.esc.release(&id);
    assert!(signed_by(&s, &s.merchant, "release"));
    assert_eq!(s.usdc.balance(&s.user), 10_000 * UNIT + 100 * UNIT);
    assert_eq!(s.usdc.balance(&s.vault), 15 * UNIT / 10);
    assert_eq!(s.usdc.balance(&s.fund), UNIT / 10);
    assert_eq!(s.usdc.balance(&s.esc.address), 0);
    assert_eq!(status(&s, id), Status::Released);
    assert_eq!(s.reward_vault.unvested(&s.merchant), (15 * UNIT / 10));
    assert_eq!(s.reward_vault.vested(&s.merchant), (0));
    assert_eq!(s.insurance.balance(), UNIT / 10);
}

#[test]
fn release_credits_the_vault_and_the_merchant_withdraws_after_vesting() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    s.esc.release(&id);
    let reward = 15 * UNIT / 10;

    assert_eq!(s.reward_vault.unvested(&s.merchant), (reward));
    assert_eq!(
        s.reward_vault.try_withdraw(&s.merchant),
        Err(Ok(VaultError::NothingToWithdraw))
    );

    advance(&s, VESTING_PERIOD_SECS + DAY_SECS);
    let before = s.usdc.balance(&s.merchant);
    assert_eq!(s.reward_vault.withdraw(&s.merchant), reward);
    assert_eq!(s.usdc.balance(&s.merchant), before + reward);
    assert_eq!(s.usdc.balance(&s.vault), 0);
    assert_eq!(s.reward_vault.total(&s.merchant), (0));
}

#[test]
fn release_funds_the_insurance_fund_and_the_admin_pays_a_claim() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    s.esc.release(&id);

    let insurance = UNIT / 10;
    assert_eq!(s.insurance.balance(), insurance);
    let reference = rf(&s.env, 9);
    let before = s.usdc.balance(&s.user);
    s.insurance.payout(&s.user, &insurance, &reference);
    assert_eq!(s.usdc.balance(&s.user), before + insurance);
    assert_eq!(s.insurance.balance(), 0);
}

// ---------------- sell (off-ramp) and QR payment ----------------

#[test]
fn sell_full_flow_pays_the_merchant() {
    let s = setup();
    let id = sell(&s, 1);
    assert!(signed_by(&s, &s.user, "lock"));
    s.esc.mark_paid(&id, &ev(&s)); // the merchant paid the user (or a third-party QR) in fiat
    assert!(signed_by(&s, &s.merchant, "mark_paid"));
    s.esc.release(&id); // the user confirms receipt
    assert!(signed_by(&s, &s.user, "release"));
    assert_eq!(s.usdc.balance(&s.merchant), 10_000 * UNIT + 100 * UNIT);
    assert_eq!(s.usdc.balance(&s.vault), 15 * UNIT / 10);
    assert_eq!(s.esc.get_order(&id).merchant, s.merchant);
    assert_eq!(s.reward_vault.unvested(&s.merchant), (15 * UNIT / 10));
}

// ---------------- mark_paid ----------------

#[test]
fn only_the_recipient_marks_paid_and_only_once() {
    let s = setup();
    let id = buy(&s, 1);
    let r = s
        .esc
        .mock_auths(&[MockAuth {
            address: &s.merchant,
            invoke: &MockAuthInvoke {
                contract: &s.esc.address,
                fn_name: "mark_paid",
                args: (id, ev(&s)).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_mark_paid(&id, &ev(&s));
    assert!(r.is_err());
    s.esc.mark_paid(&id, &ev(&s));
    assert_eq!(
        s.esc.try_mark_paid(&id, &ev(&s)),
        Err(Ok(Error::InvalidState))
    );
}

#[test]
fn mark_paid_only_before_the_payment_deadline() {
    let s = setup();
    let id = buy(&s, 1);
    advance(&s, PAY - 1);
    let id2 = buy(&s, 2);
    s.esc.mark_paid(&id, &ev(&s)); // last second is fine
    advance(&s, PAY);
    assert_eq!(
        s.esc.try_mark_paid(&id2, &ev(&s)),
        Err(Ok(Error::DeadlinePassed))
    );
}

// ---------------- release ----------------

#[test]
fn release_needs_fiat_sent() {
    let s = setup();
    let id = buy(&s, 1);
    assert_eq!(s.esc.try_release(&id), Err(Ok(Error::InvalidState)));
}

#[test]
fn release_settles_exactly_once() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    s.esc.release(&id);
    assert_eq!(s.esc.try_release(&id), Err(Ok(Error::InvalidState)));
    assert_eq!(s.esc.try_cancel(&id, &s.user), Err(Ok(Error::InvalidState)));
    assert_eq!(s.esc.try_expire(&id), Err(Ok(Error::InvalidState)));
    assert_eq!(
        s.esc.try_dispute(&id, &s.user),
        Err(Ok(Error::InvalidState))
    );
    assert_eq!(s.esc.try_resolve(&id, &false), Err(Ok(Error::InvalidState)));
}

#[test]
fn recipient_cannot_release_to_itself() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    let r = s
        .esc
        .mock_auths(&[MockAuth {
            address: &s.user,
            invoke: &MockAuthInvoke {
                contract: &s.esc.address,
                fn_name: "release",
                args: (id,).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_release(&id);
    assert!(r.is_err());
    assert_eq!(status(&s, id), Status::FiatSent);
}

#[test]
fn release_still_works_after_the_confirmation_deadline() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    advance(&s, CONF * 3);
    s.esc.release(&id);
    assert_eq!(status(&s, id), Status::Released);
}

// ---------------- cancel ----------------

#[test]
fn only_the_recipient_cancels_before_fiat_is_sent() {
    let s = setup();
    let a = buy(&s, 1);
    let b = sell(&s, 2);
    s.esc.cancel(&a, &s.user);
    assert!(signed_by(&s, &s.user, "cancel"));
    s.esc.cancel(&b, &s.merchant);
    assert!(signed_by(&s, &s.merchant, "cancel"));
    assert_eq!(s.usdc.balance(&s.user), 10_000 * UNIT);
    assert_eq!(s.usdc.balance(&s.merchant), 10_000 * UNIT);
    assert_eq!(s.usdc.balance(&s.vault), 0);
    assert_eq!(s.usdc.balance(&s.fund), 0);
    assert_eq!(status(&s, a), Status::Cancelled);
}

#[test]
fn depositor_and_strangers_cannot_cancel() {
    let s = setup();
    let id = buy(&s, 1);
    assert_eq!(
        s.esc.try_cancel(&id, &s.merchant),
        Err(Ok(Error::NotAllowed))
    );
    assert_eq!(
        s.esc.try_cancel(&id, &Address::generate(&s.env)),
        Err(Ok(Error::NotAllowed))
    );
    for who in [&s.arbiter, &s.admin] {
        assert_eq!(s.esc.try_cancel(&id, who), Err(Ok(Error::NotAllowed)));
    }
}

#[test]
fn no_cancel_after_fiat_is_sent() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    assert_eq!(s.esc.try_cancel(&id, &s.user), Err(Ok(Error::InvalidState)));
}

// ---------------- expire ----------------

#[test]
fn expire_only_after_payment_timeout_and_needs_no_signature() {
    let s = setup();
    let id = buy(&s, 1);
    assert_eq!(s.esc.try_expire(&id), Err(Ok(Error::NotExpired)));
    advance(&s, PAY - 1);
    assert_eq!(s.esc.try_expire(&id), Err(Ok(Error::NotExpired)));
    advance(&s, 1);
    s.env.set_auths(&[]);
    s.esc.expire(&id);
    assert!(s.env.auths().is_empty());
    assert_eq!(s.usdc.balance(&s.merchant), 10_000 * UNIT);
    assert_eq!(status(&s, id), Status::Expired);
}

#[test]
fn never_auto_refund_after_fiat_is_sent() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    advance(&s, PAY + CONF + 1_000_000);
    assert_eq!(s.esc.try_expire(&id), Err(Ok(Error::InvalidState)));
    assert_eq!(s.usdc.balance(&s.esc.address), 1016 * UNIT / 10);
}

// ---------------- disputes ----------------

#[test]
fn either_party_can_dispute_after_fiat_is_sent() {
    let s = setup();
    let a = buy(&s, 1);
    let b = buy(&s, 2);
    s.esc.mark_paid(&a, &ev(&s));
    s.esc.mark_paid(&b, &ev(&s));
    s.esc.dispute(&a, &s.user);
    assert!(signed_by(&s, &s.user, "dispute"));
    s.esc.dispute(&b, &s.merchant);
    assert!(signed_by(&s, &s.merchant, "dispute"));
    assert_eq!(status(&s, a), Status::Disputed);
    assert_eq!(status(&s, b), Status::Disputed);
}

#[test]
fn no_dispute_before_fiat_is_sent() {
    let s = setup();
    let id = buy(&s, 1);
    assert_eq!(
        s.esc.try_dispute(&id, &s.user),
        Err(Ok(Error::InvalidState))
    );
}

#[test]
fn confirmation_timeout_lets_anyone_open_the_dispute() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    let keeper = Address::generate(&s.env);
    advance(&s, CONF - 1);
    assert_eq!(s.esc.try_dispute(&id, &keeper), Err(Ok(Error::NotAllowed)));
    advance(&s, 1);
    s.esc.dispute(&id, &keeper);
    assert_eq!(status(&s, id), Status::Disputed);
}

#[test]
fn resolve_fiat_paid_releases_with_the_split() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    s.esc.dispute(&id, &s.user);
    s.esc.resolve(&id, &true);
    assert!(signed_by(&s, &s.arbiter, "resolve"));
    assert_eq!(s.usdc.balance(&s.user), 10_100 * UNIT);
    assert_eq!(s.usdc.balance(&s.vault), 15 * UNIT / 10);
    assert_eq!(s.usdc.balance(&s.fund), UNIT / 10);
    assert_eq!(status(&s, id), Status::Released);
}

#[test]
fn resolve_fiat_not_paid_refunds_everything() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    s.esc.dispute(&id, &s.merchant);
    s.esc.resolve(&id, &false);
    assert_eq!(s.usdc.balance(&s.merchant), 10_000 * UNIT);
    assert_eq!(s.usdc.balance(&s.vault), 0);
    assert_eq!(status(&s, id), Status::Cancelled);
    assert_eq!(s.esc.try_resolve(&id, &true), Err(Ok(Error::InvalidState)));
}

#[test]
fn resolve_needs_an_open_dispute() {
    let s = setup();
    let id = buy(&s, 1);
    assert_eq!(s.esc.try_resolve(&id, &true), Err(Ok(Error::InvalidState)));
    s.esc.mark_paid(&id, &ev(&s));
    assert_eq!(s.esc.try_resolve(&id, &true), Err(Ok(Error::InvalidState)));
}

#[test]
fn parties_cannot_resolve_their_own_dispute() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    s.esc.dispute(&id, &s.user);
    for who in [&s.user, &s.merchant, &s.admin] {
        let r = s
            .esc
            .mock_auths(&[MockAuth {
                address: who,
                invoke: &MockAuthInvoke {
                    contract: &s.esc.address,
                    fn_name: "resolve",
                    args: (id, true).into_val(&s.env),
                    sub_invokes: &[],
                },
            }])
            .try_resolve(&id, &true);
        assert!(r.is_err());
    }
    assert_eq!(status(&s, id), Status::Disputed);
}

#[test]
fn depositor_can_concede_a_dispute() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    s.esc.dispute(&id, &s.user);
    s.esc.release(&id);
    assert_eq!(status(&s, id), Status::Released);
}

#[test]
fn unknown_order() {
    let s = setup();
    assert_eq!(
        s.esc.try_mark_paid(&9, &ev(&s)),
        Err(Ok(Error::OrderNotFound))
    );
    assert_eq!(s.esc.try_release(&9), Err(Ok(Error::OrderNotFound)));
    assert_eq!(s.esc.try_cancel(&9, &s.user), Err(Ok(Error::OrderNotFound)));
    assert_eq!(s.esc.try_expire(&9), Err(Ok(Error::OrderNotFound)));
    assert_eq!(
        s.esc.try_dispute(&9, &s.user),
        Err(Ok(Error::OrderNotFound))
    );
    assert_eq!(s.esc.try_resolve(&9, &true), Err(Ok(Error::OrderNotFound)));
}

// ---------------- authorization without mocks ----------------

#[test]
fn nothing_moves_without_signatures() {
    let s = setup();
    let a = buy(&s, 1);
    let b = buy(&s, 2);
    s.esc.mark_paid(&b, &ev(&s));
    let c = buy(&s, 3);
    s.esc.mark_paid(&c, &ev(&s));
    s.esc.dispute(&c, &s.user);
    s.env.set_auths(&[]);
    assert!(s
        .esc
        .try_lock(&params(&s, &s.merchant, &s.user, &s.merchant, 9))
        .is_err());
    assert!(s.esc.try_mark_paid(&a, &ev(&s)).is_err());
    assert!(s.esc.try_cancel(&a, &s.user).is_err());
    assert!(s.esc.try_release(&b).is_err());
    assert!(s.esc.try_dispute(&b, &s.user).is_err());
    assert!(s.esc.try_resolve(&c, &true).is_err());
    assert!(s.esc.try_set_paused(&true).is_err());
    assert!(s.esc.try_set_arbiter(&s.user).is_err());
    assert!(s.esc.try_set_reward_vault(&s.user).is_err());
    assert!(s.esc.try_set_insurance_fund(&s.user).is_err());
    assert!(s.esc.try_propose_admin(&s.user).is_err());
    assert!(s
        .esc
        .try_propose_upgrade(&BytesN::from_array(&s.env, &[1; 32]))
        .is_err());
    assert!(s.esc.try_cancel_upgrade().is_err());
    assert_eq!(s.usdc.balance(&s.esc.address), 3 * 1016 * UNIT / 10);
}

// ---------------- administration ----------------

#[test]
fn admin_transfer_is_two_step() {
    let s = setup();
    let new = Address::generate(&s.env);
    assert_eq!(s.esc.try_accept_admin(), Err(Ok(Error::NoPendingAdmin)));
    s.esc.propose_admin(&new);
    assert_eq!(s.esc.get_config().admin, s.admin);
    s.esc.accept_admin();
    assert!(signed_by(&s, &new, "accept_admin"));
    assert_eq!(s.esc.get_config().admin, new);
    assert_eq!(s.esc.try_accept_admin(), Err(Ok(Error::NoPendingAdmin)));
}

#[test]
fn config_changes_apply_to_release() {
    let s = setup();
    let (arb, fund) = (Address::generate(&s.env), Address::generate(&s.env));
    let vault = new_vault(&s);
    s.esc.set_arbiter(&arb);
    s.esc.set_reward_vault(&vault);
    s.esc.set_insurance_fund(&fund);
    let b = buy(&s, 1);
    s.esc.mark_paid(&b, &ev(&s));
    s.esc.dispute(&b, &s.user);
    s.esc.resolve(&b, &true);
    assert!(signed_by(&s, &arb, "resolve"));
    assert_eq!(s.usdc.balance(&vault), 15 * UNIT / 10);
    assert_eq!(s.usdc.balance(&fund), UNIT / 10);
}

#[test]
fn reward_vault_and_insurance_fund_stay_different() {
    let s = setup();
    assert_eq!(
        s.esc.try_set_reward_vault(&s.fund),
        Err(Ok(Error::SameVaults))
    );
    assert_eq!(
        s.esc.try_set_insurance_fund(&s.vault),
        Err(Ok(Error::SameVaults))
    );
    let c = s.esc.get_config();
    assert_eq!((c.reward_vault, c.insurance_fund), (s.vault, s.fund));
}

#[test]
fn set_reward_vault_rejects_a_non_vault_address() {
    let s = setup();
    assert!(s.esc.try_set_reward_vault(&s.user).is_err());
}

#[test]
fn set_reward_vault_rejects_a_vault_without_this_escrow() {
    let s = setup();
    let unregistered = s.env.register(
        KaleaRewardVault,
        (
            s.admin.clone(),
            s.arbiter.clone(),
            s.usdc.address.clone(),
            s.fund.clone(),
        ),
    );
    assert!(s.esc.try_set_reward_vault(&unregistered).is_err());
}

// ---------------- arithmetic ----------------

#[test]
fn caps_are_exact_and_overflow_safe() {
    assert_eq!(within_cap(300, 10_000, 300), Ok(true));
    assert_eq!(within_cap(301, 10_000, 300), Ok(false));
    assert_eq!(within_cap(0, 1, 0), Ok(true));
    assert_eq!(within_cap(i128::MAX, 1, 300), Err(Error::Overflow));
    assert_eq!(within_cap(1, i128::MAX, 300), Err(Error::Overflow));
}

#[test]
fn lock_rejects_overflowing_amounts() {
    let s = setup();
    let mut p = params(&s, &s.merchant, &s.user, &s.merchant, 1);
    p.recipient_amount = i128::MAX;
    assert_eq!(s.esc.try_lock(&p), Err(Ok(Error::Overflow)));
}

#[test]
fn funds_are_conserved_across_mixed_orders() {
    // invariant: every stroop locked leaves exactly once, split among the parties
    let s = setup();
    let parties = [&s.merchant, &s.user, &s.vault, &s.fund];
    let before: i128 = parties.iter().map(|a| s.usdc.balance(a)).sum();
    let mut ids = std::vec::Vec::new();
    for i in 0..24u8 {
        let mut p = if i % 2 == 0 {
            params(&s, &s.merchant, &s.user, &s.merchant, i)
        } else {
            params(&s, &s.user, &s.merchant, &s.merchant, i)
        };
        p.recipient_amount = (i as i128 + 1) * 7 * UNIT + 13;
        p.reward = p.recipient_amount * 150 / 10_000;
        p.insurance = p.recipient_amount * 10 / 10_000;
        ids.push(s.esc.lock(&p));
    }
    for (k, id) in ids.iter().enumerate() {
        let o = s.esc.get_order(id);
        match k % 6 {
            0 => {
                s.esc.mark_paid(id, &ev(&s));
                s.esc.release(id);
            }
            1 | 4 => s.esc.cancel(id, &o.recipient),
            2 => {
                s.esc.mark_paid(id, &ev(&s));
                s.esc.dispute(id, &o.depositor);
                s.esc.resolve(id, &true);
            }
            3 => {
                s.esc.mark_paid(id, &ev(&s));
                s.esc.dispute(id, &o.recipient);
                s.esc.resolve(id, &false);
            }
            _ => {}
        }
    }
    advance(&s, PAY);
    for (k, id) in ids.iter().enumerate() {
        if k % 6 == 5 {
            s.esc.expire(id);
        }
    }
    assert_eq!(s.usdc.balance(&s.esc.address), 0);

    // Release the vault ledger and the insurance fund too, so the invariant covers all three
    // contracts rather than only their token balances at rest.
    advance(&s, VESTING_PERIOD_SECS + DAY_SECS);
    let _ = s.reward_vault.withdraw(&s.merchant);
    let insurance = s.insurance.balance();
    if insurance > 0 {
        s.insurance.payout(&s.user, &insurance, &rf(&s.env, 200));
    }

    assert_eq!(s.usdc.balance(&s.esc.address), 0);
    assert_eq!(s.usdc.balance(&s.vault), 0);
    assert_eq!(s.usdc.balance(&s.fund), 0);
    let after: i128 = parties.iter().map(|a| s.usdc.balance(a)).sum();
    assert_eq!(before, after);
}

// ---------------- upgrades ----------------

#[test]
fn upgrade_is_time_locked() {
    let s = setup();
    let h = BytesN::from_array(&s.env, &[1; 32]);
    assert_eq!(s.esc.try_upgrade(), Err(Ok(Error::NoPendingUpgrade)));
    s.esc.propose_upgrade(&h);
    assert!(signed_by(&s, &s.admin, "propose_upgrade"));
    let p = s.esc.pending_upgrade().unwrap();
    assert_eq!(
        (p.wasm_hash, p.ready_at),
        (h.clone(), START + UPGRADE_DELAY_SECS)
    );
    advance(&s, UPGRADE_DELAY_SECS - 1);
    assert_eq!(s.esc.try_upgrade(), Err(Ok(Error::UpgradeNotReady)));
    s.esc.cancel_upgrade();
    assert!(signed_by(&s, &s.admin, "cancel_upgrade"));
    assert_eq!(s.esc.pending_upgrade(), None);
    assert_eq!(s.esc.try_cancel_upgrade(), Err(Ok(Error::NoPendingUpgrade)));
    advance(&s, 1);
    assert_eq!(s.esc.try_upgrade(), Err(Ok(Error::NoPendingUpgrade)));
}

#[test]
fn only_the_admin_proposes_upgrades() {
    let s = setup();
    let h = BytesN::from_array(&s.env, &[1; 32]);
    for who in [&s.arbiter, &s.merchant] {
        let r = s
            .esc
            .mock_auths(&[MockAuth {
                address: who,
                invoke: &MockAuthInvoke {
                    contract: &s.esc.address,
                    fn_name: "propose_upgrade",
                    args: (h.clone(),).into_val(&s.env),
                    sub_invokes: &[],
                },
            }])
            .try_propose_upgrade(&h);
        assert!(r.is_err());
    }
    assert_eq!(s.esc.pending_upgrade(), None);
}

#[test]
fn config_changes_are_announced() {
    use soroban_sdk::testutils::Events as _;
    let s = setup();
    let arb = Address::generate(&s.env);
    s.esc.set_arbiter(&arb);
    assert_eq!(
        s.env
            .events()
            .all()
            .filter_by_contract(&s.esc.address)
            .events()
            .len(),
        1
    );
    s.esc.propose_admin(&arb);
    assert_eq!(
        s.env
            .events()
            .all()
            .filter_by_contract(&s.esc.address)
            .events()
            .len(),
        1
    );
}

// ---------------- audit hardening ----------------

fn data_keys(s: &S) -> std::vec::Vec<std::string::String> {
    use soroban_sdk::testutils::Events as _;
    use soroban_sdk::xdr::{ContractEventBody, ScVal};
    let all = s.env.events().all().filter_by_contract(&s.esc.address);
    let ev = all.events().last().unwrap().clone();
    let ContractEventBody::V0(body) = ev.body;
    match body.data {
        ScVal::Map(Some(m)) => m
            .iter()
            .map(|e| match &e.key {
                ScVal::Symbol(k) => k.to_utf8_string_lossy(),
                _ => std::string::String::new(),
            })
            .collect(),
        _ => std::vec::Vec::new(),
    }
}

#[test]
fn upgrade_waits_until_no_order_is_open() {
    let s = setup();
    let a = buy(&s, 1);
    let b = buy(&s, 2);
    s.esc.mark_paid(&b, &ev(&s));
    s.esc.dispute(&b, &s.user);
    s.esc.propose_upgrade(&BytesN::from_array(&s.env, &[1; 32]));
    advance(&s, UPGRADE_DELAY_SECS);
    assert_eq!(s.esc.try_upgrade(), Err(Ok(Error::OrdersOpen)));
    s.esc.expire(&a);
    // a dispute with no decision still holds the upgrade back
    assert_eq!(s.esc.try_upgrade(), Err(Ok(Error::OrdersOpen)));
    s.esc.resolve(&b, &true);
    // no order is open: the call gets past every check and only fails because the test wasm hash is not uploaded
    assert!(!matches!(s.esc.try_upgrade(), Err(Ok(_))));
}

#[test]
fn every_exit_closes_its_order() {
    let s = setup();
    let released = buy(&s, 1);
    let cancelled = buy(&s, 2);
    let refunded = buy(&s, 3);
    s.esc.mark_paid(&released, &ev(&s));
    s.esc.mark_paid(&refunded, &ev(&s));
    s.esc.dispute(&refunded, &s.user);
    s.esc.propose_upgrade(&BytesN::from_array(&s.env, &[1; 32]));
    advance(&s, UPGRADE_DELAY_SECS);
    s.esc.release(&released);
    s.esc.cancel(&cancelled, &s.user);
    assert_eq!(s.esc.try_upgrade(), Err(Ok(Error::OrdersOpen)));
    s.esc.resolve(&refunded, &false);
    assert!(!matches!(s.esc.try_upgrade(), Err(Ok(_))));
}

#[test]
fn a_new_proposal_restarts_the_delay() {
    let s = setup();
    s.esc.propose_upgrade(&BytesN::from_array(&s.env, &[1; 32]));
    advance(&s, UPGRADE_DELAY_SECS - 1);
    s.esc.propose_upgrade(&BytesN::from_array(&s.env, &[2; 32]));
    advance(&s, 1);
    assert_eq!(s.esc.try_upgrade(), Err(Ok(Error::UpgradeNotReady)));
    assert_eq!(
        s.esc.pending_upgrade().unwrap().wasm_hash,
        BytesN::from_array(&s.env, &[2; 32])
    );
}

#[test]
fn proposing_an_upgrade_extends_the_instance_ttl() {
    use soroban_sdk::testutils::storage::Instance as _;
    let s = setup();
    let ttl = |s: &S| {
        s.env
            .as_contract(&s.esc.address, || s.env.storage().instance().get_ttl())
    };
    buy(&s, 1);
    let fresh = ttl(&s);
    s.env
        .ledger()
        .with_mut(|l| l.sequence_number += 2 * DAY_LEDGERS);
    s.esc.propose_upgrade(&BytesN::from_array(&s.env, &[1; 32]));
    assert_eq!(ttl(&s), fresh);
}

#[test]
fn stale_proposal_stops_blocking_locks() {
    let s = setup();
    s.esc.propose_upgrade(&BytesN::from_array(&s.env, &[1; 32]));
    advance(&s, UPGRADE_DELAY_SECS + UPGRADE_WINDOW_SECS);
    buy(&s, 1);
}

#[test]
fn lock_must_name_the_current_settings() {
    let s = setup();
    let other = Address::generate(&s.env);
    for f in 0..3 {
        let mut p = params(&s, &s.merchant, &s.user, &s.merchant, 1);
        match f {
            0 => p.arbiter = other.clone(),
            1 => p.reward_vault = other.clone(),
            _ => p.insurance_fund = other.clone(),
        }
        assert_eq!(s.esc.try_lock(&p), Err(Ok(Error::ConfigChanged)));
    }
}

#[test]
fn lock_is_blocked_while_an_upgrade_is_pending() {
    let s = setup();
    s.esc.propose_upgrade(&BytesN::from_array(&s.env, &[1; 32]));
    assert_eq!(
        s.esc
            .try_lock(&params(&s, &s.merchant, &s.user, &s.merchant, 1)),
        Err(Ok(Error::UpgradePending))
    );
    s.esc.cancel_upgrade();
    buy(&s, 1);
}

#[test]
fn upgrade_proposal_goes_stale() {
    let s = setup();
    s.esc.propose_upgrade(&BytesN::from_array(&s.env, &[1; 32]));
    advance(&s, UPGRADE_DELAY_SECS + UPGRADE_WINDOW_SECS);
    assert_eq!(s.esc.try_upgrade(), Err(Ok(Error::UpgradeExpired)));
    // a stale proposal can still be withdrawn, which reopens locks
    s.esc.cancel_upgrade();
    buy(&s, 1);
}

#[test]
fn in_flight_orders_keep_vault_fund_and_arbiter() {
    let s = setup();
    let a = buy(&s, 1);
    let b = buy(&s, 2);
    let (arb, fund) = (Address::generate(&s.env), Address::generate(&s.env));
    let vault = new_vault(&s);
    s.esc.set_arbiter(&arb);
    s.esc.set_reward_vault(&vault);
    s.esc.set_insurance_fund(&fund);
    let o = s.esc.get_order(&a);
    assert_eq!(
        (o.arbiter, o.reward_vault, o.insurance_fund),
        (s.arbiter.clone(), s.vault.clone(), s.fund.clone())
    );
    s.esc.mark_paid(&a, &ev(&s));
    s.esc.release(&a);
    s.esc.mark_paid(&b, &ev(&s));
    s.esc.dispute(&b, &s.user);
    s.esc.resolve(&b, &true);
    assert!(signed_by(&s, &s.arbiter, "resolve"));
    assert!(!signed_by(&s, &arb, "resolve"));
    assert_eq!(s.usdc.balance(&s.vault), 2 * 15 * UNIT / 10);
    assert_eq!(s.usdc.balance(&s.fund), 2 * UNIT / 10);
    assert_eq!((s.usdc.balance(&vault), s.usdc.balance(&fund)), (0, 0));
}

#[test]
fn only_the_order_arbiter_resolves() {
    let s = setup();
    let id = buy(&s, 1);
    s.esc.mark_paid(&id, &ev(&s));
    s.esc.dispute(&id, &s.user);
    let arb = Address::generate(&s.env);
    s.esc.set_arbiter(&arb);
    let r = s
        .esc
        .mock_auths(&[MockAuth {
            address: &arb,
            invoke: &MockAuthInvoke {
                contract: &s.esc.address,
                fn_name: "resolve",
                args: (id, false).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_resolve(&id, &false);
    assert!(r.is_err());
    assert_eq!(status(&s, id), Status::Disputed);
}

#[test]
fn lock_rejects_the_arbiter_as_a_party() {
    let s = setup();
    for (dep, rec) in [(&s.arbiter, &s.user), (&s.merchant, &s.arbiter)] {
        StellarAssetClient::new(&s.env, &s.usdc.address).mint(&s.arbiter, &(200 * UNIT));
        let p = params(&s, dep, rec, dep, 9);
        assert_eq!(s.esc.try_lock(&p), Err(Ok(Error::ArbiterIsParty)));
    }
}

#[test]
fn order_activity_extends_the_instance_ttl() {
    use soroban_sdk::testutils::storage::Instance as _;
    let s = setup();
    let ttl = |s: &S| {
        s.env
            .as_contract(&s.esc.address, || s.env.storage().instance().get_ttl())
    };
    let id = buy(&s, 1);
    let fresh = ttl(&s);
    s.env
        .ledger()
        .with_mut(|l| l.sequence_number += 2 * DAY_LEDGERS);
    s.esc.mark_paid(&id, &ev(&s));
    s.esc.release(&id);
    assert_eq!(ttl(&s), fresh);
}

#[test]
fn events_carry_what_reconciliation_needs() {
    let s = setup();
    let id = buy(&s, 1);
    let keys = data_keys(&s);
    for k in [
        "external_ref",
        "recipient_amount",
        "reward",
        "insurance",
        "arbiter",
        "reward_vault",
        "insurance_fund",
    ] {
        assert!(keys.iter().any(|x| x == k), "Locked lacks {k}: {keys:?}");
    }
    s.esc.mark_paid(&id, &ev(&s));
    s.esc.dispute(&id, &s.user);
    s.esc.resolve(&id, &false);
    // the arbiter's decision comes right before the payout event
    use soroban_sdk::testutils::Events as _;
    use soroban_sdk::xdr::{ContractEventBody, ScVal};
    let names: std::vec::Vec<std::string::String> = s
        .env
        .events()
        .all()
        .filter_by_contract(&s.esc.address)
        .events()
        .iter()
        .map(|e| {
            let ContractEventBody::V0(b) = &e.body;
            match b.topics.first() {
                Some(ScVal::Symbol(n)) => n.to_utf8_string_lossy(),
                _ => std::string::String::new(),
            }
        })
        .collect();
    assert_eq!(names, ["resolved", "refunded"]);
}

#[test]
fn longest_order_settles_inside_the_upgrade_window() {
    // locked just before the proposal, marked paid at the last second, disputed by a stranger once confirmation
    // times out and resolved: the upgrade is still applicable afterwards
    let s = setup();
    let mut p = params(&s, &s.merchant, &s.user, &s.merchant, 1);
    p.payment_timeout = MAX_TIMEOUT_SECS;
    p.confirmation_timeout = MAX_TIMEOUT_SECS;
    let id = s.esc.lock(&p);
    s.esc.propose_upgrade(&BytesN::from_array(&s.env, &[1; 32]));
    advance(&s, MAX_TIMEOUT_SECS - 1);
    s.esc.mark_paid(&id, &ev(&s));
    advance(&s, MAX_TIMEOUT_SECS);
    s.esc.dispute(&id, &Address::generate(&s.env));
    advance(&s, 12 * 60 * 60); // arbiter response time
    s.esc.resolve(&id, &true);
    assert!(!matches!(s.esc.try_upgrade(), Err(Ok(_))));
}

#[path = "vectors.rs"]
mod vectors;

#[test]
fn lock_rejects_a_reward_for_a_vault_not_registered_to_this_escrow() {
    let s = setup();
    let g = || Address::generate(&s.env);
    // a plain account as vault: the credit on release would fail for every order pinned to it
    let id = s.env.register(
        KaleaEscrow,
        (
            s.admin.clone(),
            s.arbiter.clone(),
            s.usdc.address.clone(),
            g(),
            s.fund.clone(),
        ),
    );
    let esc = KaleaEscrowClient::new(&s.env, &id);
    let mut p = params(&s, &s.merchant, &s.user, &s.merchant, 1);
    p.reward_vault = esc.get_config().reward_vault;
    assert_eq!(esc.try_lock(&p), Err(Ok(Error::InvalidVault)));
    p.reward = 0;
    esc.lock(&p);
}

#[test]
fn set_reward_vault_rejects_a_vault_of_another_escrow_or_token() {
    let s = setup();
    // registered to this escrow, but holding another token
    let other_token = Address::generate(&s.env);
    let wrong_token = s
        .env
        .register(MockVault, (s.esc.address.clone(), other_token));
    assert_eq!(
        s.esc.try_set_reward_vault(&wrong_token),
        Err(Ok(Error::InvalidVault))
    );
    // same token, registered to another escrow
    let wrong_escrow = s.env.register(
        MockVault,
        (Address::generate(&s.env), s.usdc.address.clone()),
    );
    assert_eq!(
        s.esc.try_set_reward_vault(&wrong_escrow),
        Err(Ok(Error::InvalidVault))
    );
}

mod mock_vault {
    use soroban_sdk::{contract, contractimpl, Address, Env};

    #[contract]
    pub struct MockVault;

    #[contractimpl]
    impl MockVault {
        pub fn __constructor(env: Env, escrow: Address, token: Address) {
            env.storage().instance().set(&0u32, &escrow);
            env.storage().instance().set(&1u32, &token);
        }

        pub fn get_escrow(env: Env) -> Address {
            env.storage().instance().get(&0u32).unwrap()
        }

        pub fn get_token(env: Env) -> Address {
            env.storage().instance().get(&1u32).unwrap()
        }
    }
}
use mock_vault::MockVault;
