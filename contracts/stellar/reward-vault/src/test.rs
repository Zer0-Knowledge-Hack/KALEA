#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    contract, contractimpl,
    testutils::{
        storage::Instance as _, storage::Persistent as _, Address as _, Ledger, MockAuth,
        MockAuthInvoke,
    },
    token::{StellarAssetClient, TokenClient},
    IntoVal,
};

const UNIT: i128 = 10_000_000; // 1 USDC, 7 decimals
const DAY: u64 = 24 * 60 * 60;
/// Aligned to a UTC day boundary so vesting buckets are easy to assert.
const START: u64 = 1_700_006_400;

#[contract]
pub struct MockEscrow;

#[contractimpl]
impl MockEscrow {
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&0u32, &token);
    }

    pub fn get_token(env: Env) -> Address {
        env.storage().instance().get(&0u32).unwrap()
    }
}

struct S<'a> {
    env: Env,
    vault: KaleaRewardVaultClient<'a>,
    token: TokenClient<'a>,
    admin: Address,
    arbiter: Address,
    escrow: Address,
    fund: Address,
    merchant: Address,
}

fn setup() -> S<'static> {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = START);
    let g = || Address::generate(&env);
    let (admin, arbiter, merchant, fund) = (g(), g(), g(), g());
    let sac = env.register_stellar_asset_contract_v2(g());
    let escrow = env.register(MockEscrow, (sac.address(),));
    let vault_id = env.register(
        KaleaRewardVault,
        (admin.clone(), arbiter.clone(), sac.address(), fund.clone()),
    );
    let vault = KaleaRewardVaultClient::new(&env, &vault_id);
    // The escrow is configured after deployment, so the vault can be deployed first.
    env.mock_all_auths();
    vault.set_escrow(&escrow);
    StellarAssetClient::new(&env, &sac.address()).mint(&vault_id, &(10_000 * UNIT));
    env.set_auths(&[]);
    let token = TokenClient::new(&env, &sac.address());
    S {
        env,
        vault,
        token,
        admin,
        arbiter,
        escrow,
        fund,
        merchant,
    }
}

fn credit(s: &S, merchant: &Address, amount: i128) {
    s.env.mock_auths(&[MockAuth {
        address: &s.escrow,
        invoke: &MockAuthInvoke {
            contract: &s.vault.address,
            fn_name: "credit",
            args: (merchant.clone(), amount).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    s.vault.credit(merchant, &amount);
}

fn auth_withdraw(s: &S, merchant: &Address) {
    s.env.mock_auths(&[MockAuth {
        address: merchant,
        invoke: &MockAuthInvoke {
            contract: &s.vault.address,
            fn_name: "withdraw",
            args: (merchant.clone(),).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
}

fn withdraw(s: &S, merchant: &Address) -> i128 {
    auth_withdraw(s, merchant);
    s.vault.withdraw(merchant)
}

fn auth_slash(s: &S, merchant: &Address, amount: i128, to: &Address, case_ref: &BytesN<32>) {
    s.env.mock_auths(&[MockAuth {
        address: &s.arbiter,
        invoke: &MockAuthInvoke {
            contract: &s.vault.address,
            fn_name: "slash",
            args: (merchant.clone(), amount, to.clone(), case_ref.clone()).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
}

fn slash(s: &S, merchant: &Address, amount: i128, to: &Address, case_ref: &BytesN<32>) {
    auth_slash(s, merchant, amount, to, case_ref);
    s.vault.slash(merchant, &amount, to, case_ref);
}

fn case_ref(env: &Env, n: u8) -> BytesN<32> {
    BytesN::from_array(env, &[n; 32])
}

fn advance(s: &S, secs: u64) {
    s.env.ledger().with_mut(|l| l.timestamp += secs);
}

#[test]
fn constructor_stores_configuration() {
    let s = setup();
    assert_eq!(s.vault.get_admin(), s.admin);
    assert_eq!(s.vault.get_arbiter(), s.arbiter.clone());
    assert_eq!(s.vault.get_escrow(), s.escrow.clone());
    assert_eq!(s.vault.get_token(), s.token.address);
    assert_eq!(s.vault.get_insurance_fund(), s.fund);
}

#[test]
fn only_the_registered_escrow_can_credit() {
    let s = setup();
    credit(&s, &s.merchant, 10 * UNIT);
    assert_eq!(s.vault.unvested(&s.merchant), 10 * UNIT);

    s.env.set_auths(&[]);
    assert!(s.vault.try_credit(&s.merchant, &UNIT).is_err());
}

#[test]
fn credit_must_be_backed_by_the_vault_balance() {
    let s = setup();
    let too_much = 10_000 * UNIT + 1;
    s.env.mock_auths(&[MockAuth {
        address: &s.escrow,
        invoke: &MockAuthInvoke {
            contract: &s.vault.address,
            fn_name: "credit",
            args: (s.merchant.clone(), too_much).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert_eq!(
        s.vault.try_credit(&s.merchant, &too_much),
        Err(Ok(Error::InsufficientBacking))
    );
    assert_eq!(s.vault.total_owed(), 0);

    credit(&s, &s.merchant, 100 * UNIT);
    assert_eq!(s.vault.total_owed(), 100 * UNIT);
}

#[test]
fn credit_vests_seven_days_after_it_is_recorded() {
    let s = setup();
    credit(&s, &s.merchant, 100 * UNIT);
    assert_eq!(s.vault.vested(&s.merchant), 0);
    assert_eq!(s.vault.unvested(&s.merchant), 100 * UNIT);
    assert_eq!(s.vault.total(&s.merchant), 100 * UNIT);

    advance(&s, VESTING_PERIOD_SECS - 1);
    assert_eq!(s.vault.vested(&s.merchant), 0);
    advance(&s, 1);
    assert_eq!(s.vault.vested(&s.merchant), 100 * UNIT);
    assert_eq!(s.vault.unvested(&s.merchant), 0);
}

#[test]
fn credit_rejects_non_positive_amounts() {
    let s = setup();
    s.env.mock_auths(&[MockAuth {
        address: &s.escrow,
        invoke: &MockAuthInvoke {
            contract: &s.vault.address,
            fn_name: "credit",
            args: (s.merchant.clone(), 0i128).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert_eq!(
        s.vault.try_credit(&s.merchant, &0),
        Err(Ok(Error::InvalidAmount))
    );
}

#[test]
fn merchant_cannot_withdraw_before_vesting() {
    let s = setup();
    credit(&s, &s.merchant, 100 * UNIT);
    auth_withdraw(&s, &s.merchant);
    assert_eq!(
        s.vault.try_withdraw(&s.merchant),
        Err(Ok(Error::NothingToWithdraw))
    );
    assert_eq!(s.token.balance(&s.vault.address), 10_000 * UNIT);
}

#[test]
fn merchant_withdraws_exactly_the_vested_amount_once() {
    let s = setup();
    credit(&s, &s.merchant, 100 * UNIT);
    advance(&s, VESTING_PERIOD_SECS);

    let before = s.token.balance(&s.merchant);
    assert_eq!(withdraw(&s, &s.merchant), 100 * UNIT);
    assert_eq!(s.token.balance(&s.merchant), before + 100 * UNIT);
    assert_eq!(
        s.token.balance(&s.vault.address),
        10_000 * UNIT - 100 * UNIT
    );
    assert_eq!(s.vault.total(&s.merchant), 0);
    assert_eq!(s.vault.total_owed(), 0);
    auth_withdraw(&s, &s.merchant);
    assert_eq!(
        s.vault.try_withdraw(&s.merchant),
        Err(Ok(Error::NothingToWithdraw))
    );
}

#[test]
fn only_the_merchant_can_withdraw_its_rewards() {
    let s = setup();
    credit(&s, &s.merchant, 100 * UNIT);
    advance(&s, VESTING_PERIOD_SECS);
    s.env.set_auths(&[]);
    assert!(s.vault.try_withdraw(&s.merchant).is_err());
}

#[test]
fn slash_only_touches_unvested_rewards() {
    let s = setup();
    let reference = case_ref(&s.env, 1);
    credit(&s, &s.merchant, 100 * UNIT);
    advance(&s, VESTING_PERIOD_SECS); // vested
    credit(&s, &s.merchant, 50 * UNIT); // unvested

    auth_slash(&s, &s.merchant, 0, &s.fund, &reference);
    assert_eq!(
        s.vault.try_slash(&s.merchant, &0, &s.fund, &reference),
        Err(Ok(Error::InvalidAmount))
    );
    auth_slash(&s, &s.merchant, 60 * UNIT, &s.fund, &reference);
    assert_eq!(
        s.vault
            .try_slash(&s.merchant, &(60 * UNIT), &s.fund, &reference),
        Err(Ok(Error::InsufficientUnvested))
    );
    slash(&s, &s.merchant, 40 * UNIT, &s.fund, &reference);

    assert_eq!(s.vault.vested(&s.merchant), 100 * UNIT);
    assert_eq!(s.vault.unvested(&s.merchant), 10 * UNIT);
    assert_eq!(s.token.balance(&s.fund), 40 * UNIT);
    assert_eq!(s.vault.total_owed(), 110 * UNIT);

    // The vested principal is still withdrawable after the slash.
    assert_eq!(withdraw(&s, &s.merchant), 100 * UNIT);
}

#[test]
fn slash_consumes_unvested_entries_oldest_first() {
    let s = setup();
    let reference = case_ref(&s.env, 2);
    credit(&s, &s.merchant, 100 * UNIT);
    advance(&s, 3 * DAY);
    credit(&s, &s.merchant, 50 * UNIT);

    slash(&s, &s.merchant, 120 * UNIT, &s.fund, &reference);
    assert_eq!(s.vault.unvested(&s.merchant), 30 * UNIT);

    advance(&s, VESTING_PERIOD_SECS);
    assert_eq!(s.vault.vested(&s.merchant), 30 * UNIT);
    assert_eq!(withdraw(&s, &s.merchant), 30 * UNIT);
}

#[test]
fn slash_rejects_a_reused_case_reference() {
    let s = setup();
    let reference = case_ref(&s.env, 3);
    credit(&s, &s.merchant, 100 * UNIT);
    slash(&s, &s.merchant, 10 * UNIT, &s.fund, &reference);
    auth_slash(&s, &s.merchant, 10 * UNIT, &s.fund, &reference);
    assert_eq!(
        s.vault
            .try_slash(&s.merchant, &(10 * UNIT), &s.fund, &reference),
        Err(Ok(Error::CaseAlreadyUsed))
    );
}

#[test]
fn slash_only_pays_the_configured_insurance_fund() {
    let s = setup();
    let reference = case_ref(&s.env, 4);
    credit(&s, &s.merchant, 100 * UNIT);
    auth_slash(&s, &s.merchant, 10 * UNIT, &s.escrow, &reference);
    assert_eq!(
        s.vault
            .try_slash(&s.merchant, &(10 * UNIT), &s.escrow, &reference),
        Err(Ok(Error::InvalidDestination))
    );
}

#[test]
fn only_the_arbiter_can_slash() {
    let s = setup();
    let reference = case_ref(&s.env, 5);
    credit(&s, &s.merchant, 100 * UNIT);
    s.env.set_auths(&[]);
    assert!(s
        .vault
        .try_slash(&s.merchant, &(10 * UNIT), &s.fund, &reference)
        .is_err());
}

#[test]
fn arbiter_rotation_is_delayed_and_the_escrow_is_set_once() {
    let s = setup();
    let new_escrow = s.env.register(MockEscrow, (s.token.address.clone(),));
    let new_arbiter = Address::generate(&s.env);

    s.env.mock_all_auths();
    assert_eq!(
        s.vault.try_set_escrow(&new_escrow),
        Err(Ok(Error::EscrowAlreadySet))
    );

    assert_eq!(s.vault.get_escrow(), s.escrow);

    s.vault.propose_arbiter(&new_arbiter);
    advance(&s, ROTATION_DELAY_SECS);
    s.vault.apply_arbiter();
    assert_eq!(s.vault.get_arbiter(), new_arbiter);

    // The old admin can still propose, but non-admin callers cannot.
    s.env.set_auths(&[]);
    assert!(s.vault.try_propose_arbiter(&s.arbiter).is_err());
    assert!(s.vault.try_propose_admin(&s.admin).is_err());
}

#[test]
fn admin_transfer_is_two_step() {
    let s = setup();
    let new_admin = Address::generate(&s.env);
    s.env.mock_all_auths();
    s.vault.propose_admin(&new_admin);
    assert_eq!(s.vault.get_pending_admin(), Some(new_admin.clone()));
    assert_eq!(s.vault.get_admin(), s.admin);
    s.vault.accept_admin();
    assert_eq!(s.vault.get_admin(), new_admin);
    assert_eq!(s.vault.get_pending_admin(), None);
    assert_eq!(s.vault.try_accept_admin(), Err(Ok(Error::NoPendingAdmin)));
}

#[test]
fn credit_many_times_in_one_window_stays_in_one_bucket() {
    let s = setup();
    for _ in 0..100 {
        credit(&s, &s.merchant, UNIT / 10);
    }
    let key = Key::Credits(s.merchant.clone());
    let credits: Map<u64, i128> = s
        .env
        .as_contract(&s.vault.address, || s.env.storage().persistent().get(&key))
        .expect("credits exist");
    assert_eq!(credits.len(), 1);
    assert_eq!(s.vault.unvested(&s.merchant), 10 * UNIT);
}

#[test]
fn ledger_ttls_are_extended_on_use() {
    let s = setup();
    credit(&s, &s.merchant, 100 * UNIT);
    let key = Key::Credits(s.merchant.clone());
    let ttls = || {
        s.env.as_contract(&s.vault.address, || {
            (
                s.env.storage().persistent().get_ttl(&key),
                s.env.storage().instance().get_ttl(),
            )
        })
    };
    // two days later both entries are below their threshold
    let two_days = || {
        s.env
            .ledger()
            .with_mut(|l| l.sequence_number += 2 * DAY_LEDGERS)
    };

    two_days();
    assert!(ttls().0 < CREDITS_THRESHOLD);
    let _ = s.vault.vested(&s.merchant);
    assert_eq!(ttls().0, CREDITS_BUMP);

    assert!(ttls().1 < INSTANCE_THRESHOLD);
    s.env.mock_all_auths();
    s.vault.propose_arbiter(&Address::generate(&s.env));
    assert_eq!(ttls().1, INSTANCE_BUMP);
}

#[test]
fn many_slash_cases_do_not_fill_the_instance_entry() {
    let s = setup();
    credit(&s, &s.merchant, 2_000 * UNIT);
    for n in 0u32..1_500 {
        let mut bytes = [0u8; 32];
        bytes[..4].copy_from_slice(&n.to_be_bytes());
        slash(
            &s,
            &s.merchant,
            UNIT,
            &s.fund,
            &BytesN::from_array(&s.env, &bytes),
        );
    }
    assert_eq!(s.vault.total_owed(), 500 * UNIT);
}

#[test]
fn matured_rewards_left_in_the_vault_share_one_bucket() {
    let s = setup();
    for _ in 0..40 {
        credit(&s, &s.merchant, UNIT);
        advance(&s, DAY);
    }
    let buckets = s.env.as_contract(&s.vault.address, || {
        s.env
            .storage()
            .persistent()
            .get::<Key, Map<u64, i128>>(&Key::Credits(s.merchant.clone()))
            .unwrap()
            .len()
    });
    assert!(buckets <= 9, "{buckets} buckets");
    assert_eq!(s.vault.total(&s.merchant), 40 * UNIT);
    assert_eq!(withdraw(&s, &s.merchant), 34 * UNIT);
}

#[test]
fn only_the_admin_registers_an_escrow_that_holds_the_same_token() {
    let s = setup();
    let vault_id = s.env.register(
        KaleaRewardVault,
        (
            s.admin.clone(),
            s.arbiter.clone(),
            s.token.address.clone(),
            s.fund.clone(),
        ),
    );
    let vault = KaleaRewardVaultClient::new(&s.env, &vault_id);
    s.env.set_auths(&[]);
    assert!(vault.try_set_escrow(&s.escrow).is_err());

    s.env.mock_all_auths();
    let other_token = Address::generate(&s.env);
    let other = s.env.register(MockEscrow, (other_token,));
    assert_eq!(vault.try_set_escrow(&other), Err(Ok(Error::InvalidEscrow)));
    assert_eq!(vault.try_get_escrow(), Err(Ok(Error::NotInitialized)));
}

#[test]
fn arbiter_rotation_waits_and_only_the_admin_cancels_it() {
    let s = setup();
    s.env.mock_all_auths();
    s.vault.propose_arbiter(&Address::generate(&s.env));
    assert_eq!(s.vault.try_apply_arbiter(), Err(Ok(Error::ChangeNotReady)));
    s.env.set_auths(&[]);
    assert!(s.vault.try_cancel_arbiter().is_err());
    assert!(s.vault.get_pending_arbiter().is_some());
}

#[test]
fn only_the_proposed_admin_accepts() {
    let s = setup();
    s.env.mock_all_auths();
    s.vault.propose_admin(&Address::generate(&s.env));
    s.env.set_auths(&[]);
    assert!(s.vault.try_accept_admin().is_err());
    assert_eq!(s.vault.get_admin(), s.admin);
}

#[test]
fn a_cancelled_arbiter_rotation_never_applies() {
    let s = setup();
    s.env.mock_all_auths();
    s.vault.propose_arbiter(&Address::generate(&s.env));
    s.vault.cancel_arbiter();
    assert_eq!(s.vault.get_pending_arbiter(), None);
    advance(&s, ROTATION_DELAY_SECS);
    assert_eq!(s.vault.try_apply_arbiter(), Err(Ok(Error::NoPendingChange)));
    assert_eq!(s.vault.get_arbiter(), s.arbiter);
}
