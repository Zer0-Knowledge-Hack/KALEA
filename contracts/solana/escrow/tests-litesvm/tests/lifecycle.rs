//! LiteSVM lifecycle tests for the Kalea Solana escrow program (`contracts/solana/escrow`).
//!
//! The tests load the SBF artifact built by `cargo build-sbf`, so they run the same binary shape as devnet,
//! and drive it with raw instructions. Every rejection asserts the exact error code, so a test cannot pass
//! because a transaction failed for an unrelated reason.
//!
//! The scenario list started from the LiteSVM suite proposed in #49.

#![allow(clippy::result_large_err)] // LiteSVM's error type is large; fine in tests.

use anchor_lang::{
    error::ErrorCode as AnchorError, AccountDeserialize, AnchorDeserialize, Discriminator,
    InstructionData,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use kalea_escrow::{
    AdminProposed, Config, ConfigChanged, EscrowError, FiatMarkedSent, LockParams, Order,
    OrderDisputed, OrderLocked, OrderRefunded, OrderReleased, PayoutDeferred, PayoutKind,
    PayoutRetried, Status,
};
use litesvm::{types::TransactionResult, LiteSVM};
use litesvm_token::{spl_token, CreateAccount, CreateMint, MintTo};
use solana_address::Address;
use solana_clock::Clock;
use solana_instruction::{AccountMeta, Instruction};
use solana_instruction_error::InstructionError;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_program_pack::Pack;
use solana_signer::Signer;
use solana_system_interface::program as system_program;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;
use std::{path::Path, str::FromStr};

const UNIT: u64 = 1_000_000; // USDC has 6 decimals
const AMOUNT: u64 = 100 * UNIT;
const REWARD: u64 = 15 * UNIT / 10; // 1.5%
const INSURANCE: u64 = UNIT / 10; // 0.1%
const TOTAL: u64 = AMOUNT + REWARD + INSURANCE;
const PAYMENT_TIMEOUT: u64 = 60;
const CONFIRMATION_TIMEOUT: u64 = 600;
const START_BALANCE: u64 = 1_000 * UNIT;
const BPF_LOADER_UPGRADEABLE: &str = "BPFLoaderUpgradeab1e11111111111111111111111";
const PROGRAM_SO: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../target/deploy/kalea_escrow.so"
);
/// Inputs of the program build: the artifact must be newer than all of them.
const PROGRAM_INPUTS: [&str; 3] = [
    concat!(env!("CARGO_MANIFEST_DIR"), "/../src/lib.rs"),
    concat!(env!("CARGO_MANIFEST_DIR"), "/../Cargo.toml"),
    concat!(env!("CARGO_MANIFEST_DIR"), "/../Cargo.lock"),
];

// ---------- helpers ----------

fn pk(address: Address) -> anchor_lang::prelude::Pubkey {
    anchor_lang::prelude::Pubkey::new_from_array(address.to_bytes())
}

fn meta(pubkey: Address, is_signer: bool, is_writable: bool) -> AccountMeta {
    AccountMeta {
        pubkey,
        is_signer,
        is_writable,
    }
}
fn ro(pubkey: Address) -> AccountMeta {
    meta(pubkey, false, false)
}
fn rw(pubkey: Address) -> AccountMeta {
    meta(pubkey, false, true)
}
fn signer(pubkey: Address) -> AccountMeta {
    meta(pubkey, true, false)
}

fn escrow(e: EscrowError) -> u32 {
    u32::from(e)
}
fn anchor(e: AnchorError) -> u32 {
    u32::from(e)
}

/// Asserts that the transaction failed with `InstructionError::Custom(code)`.
#[track_caller]
fn assert_code(result: TransactionResult, code: u32) {
    match result {
        Ok(_) => panic!("expected error {code}, but the transaction succeeded"),
        Err(failed) => match failed.err {
            TransactionError::InstructionError(_, InstructionError::Custom(got)) => assert_eq!(
                got,
                code,
                "expected error {code}, got {got}. Logs:\n{}",
                failed.meta.logs.join("\n")
            ),
            other => panic!(
                "expected error {code}, got {other:?}. Logs:\n{}",
                failed.meta.logs.join("\n")
            ),
        },
    }
}

/// Like `assert_code`, and also checks which account Anchor blamed, for constraints that more than one
/// account could trip with the same code.
#[track_caller]
fn assert_code_on(result: TransactionResult, code: u32, account: &str) {
    let logs = match &result {
        Err(failed) => failed.meta.logs.join("\n"),
        Ok(_) => String::new(),
    };
    assert!(
        logs.contains(&format!("caused by account: {account}.")),
        "expected the error on account `{account}`. Logs:\n{logs}"
    );
    assert_code(result, code);
}

#[track_caller]
fn assert_ok(result: TransactionResult) {
    if let Err(failed) = result {
        panic!(
            "transaction failed: {:?}. Logs:\n{}",
            failed.err,
            failed.meta.logs.join("\n")
        );
    }
}

/// Asserts that a create-account step failed because the account already exists. Custom error 0 is also
/// SPL Token's first error, so the log line is checked too.
#[track_caller]
fn assert_already_in_use(result: TransactionResult) {
    let logs = match &result {
        Err(failed) => failed.meta.logs.join("\n"),
        Ok(_) => String::new(),
    };
    assert!(
        logs.contains("already in use"),
        "expected 'already in use' in logs:\n{logs}"
    );
    assert_code(result, 0);
}

/// Decodes the Anchor events of type `T` emitted in a transaction's logs.
fn events<T: AnchorDeserialize + Discriminator>(logs: &[String]) -> Vec<T> {
    logs.iter()
        .filter_map(|l| l.strip_prefix("Program data: "))
        .filter_map(|b| B64.decode(b).ok())
        .filter(|d| d.starts_with(T::DISCRIMINATOR))
        .map(|d| T::try_from_slice(&d[T::DISCRIMINATOR.len()..]).expect("event decodes"))
        .collect()
}

/// Fails loudly when the program artifact is missing or older than its source, manifest or lockfile, so the
/// tests never run against a stale binary.
fn program_bytes() -> Vec<u8> {
    let so = Path::new(PROGRAM_SO);
    let built = so
        .metadata()
        .and_then(|m| m.modified())
        .unwrap_or_else(|_| {
            panic!("{PROGRAM_SO} not found: run `cargo build-sbf` in contracts/solana/escrow first")
        });
    for input in PROGRAM_INPUTS {
        let changed = Path::new(input).metadata().unwrap().modified().unwrap();
        assert!(
            built >= changed,
            "{PROGRAM_SO} is older than {input}: run `cargo build-sbf` in contracts/solana/escrow again"
        );
    }
    std::fs::read(so).unwrap()
}

#[derive(Clone, Copy)]
enum Exit {
    Cancel,
    Expire,
    ResolveRefund,
}

#[derive(Clone, Copy)]
enum Settle {
    Release,
    ResolveRelease,
}

struct Env {
    svm: LiteSVM,
    program_id: Address,
    program_data: Address,
    config: Address,
    mint: Address,
    reward_vault: Address,
    insurance_fund: Address,
    admin: Keypair,
    arbiter: Keypair,
    merchant: Keypair,
    user: Keypair,
    outsider: Keypair,
    merchant_token: Address,
    user_token: Address,
}

impl Env {
    /// A fresh SVM with the program, a 6-decimal mint, funded parties and an initialized config.
    fn new() -> Self {
        let mut env = Self::uninitialized();
        let ix = env.initialize_ix(
            &env.admin.insecure_clone(),
            env.reward_vault,
            env.insurance_fund,
        );
        let admin = env.admin.insecure_clone();
        assert_ok(env.send(ix, &[&admin]));
        env
    }

    /// Same as `new`, without calling `initialize`.
    fn uninitialized() -> Self {
        let mut svm = LiteSVM::new();
        let program_id = Address::new_from_array(kalea_escrow::ID.to_bytes());
        svm.add_program(program_id, &program_bytes())
            .expect("program loads");
        let loader = Address::from_str(BPF_LOADER_UPGRADEABLE).unwrap();
        let (program_data, _) = Address::find_program_address(&[program_id.as_ref()], &loader);

        let [admin, arbiter, merchant, user, outsider] =
            std::array::from_fn(|_| Keypair::new());
        for k in [&admin, &arbiter, &merchant, &user, &outsider] {
            svm.airdrop(&k.pubkey(), 100_000_000_000).unwrap();
        }

        // `add_program` leaves the upgrade authority empty; `initialize` requires it to be the admin.
        // ProgramData layout: u32 tag, u64 slot, Option<Pubkey> (1-byte tag + 32 bytes).
        let mut pd = svm.get_account(&program_data).expect("program data exists");
        pd.data[12] = 1;
        pd.data[13..45].copy_from_slice(admin.pubkey().as_ref());
        svm.set_account(program_data, pd).unwrap();

        let mint = CreateMint::new(&mut svm, &admin)
            .decimals(6)
            .send()
            .unwrap();
        let token = |svm: &mut LiteSVM, owner: &Address| {
            CreateAccount::new(svm, &admin, &mint)
                .owner(owner)
                .send()
                .unwrap()
        };
        let reward_vault = token(&mut svm, &Keypair::new().pubkey());
        let insurance_fund = token(&mut svm, &Keypair::new().pubkey());
        let merchant_token = token(&mut svm, &merchant.pubkey());
        let user_token = token(&mut svm, &user.pubkey());
        for to in [merchant_token, user_token] {
            MintTo::new(&mut svm, &admin, &mint, &to, START_BALANCE)
                .send()
                .unwrap();
        }
        let config = Address::find_program_address(&[b"config"], &program_id).0;

        Self {
            svm,
            program_id,
            program_data,
            config,
            mint,
            reward_vault,
            insurance_fund,
            admin,
            arbiter,
            merchant,
            user,
            outsider,
            merchant_token,
            user_token,
        }
    }

    fn send(&mut self, ix: Instruction, signers: &[&Keypair]) -> TransactionResult {
        self.svm.expire_blockhash();
        let msg = Message::new(&[ix], Some(&signers[0].pubkey()));
        let tx = Transaction::new(signers, msg, self.svm.latest_blockhash());
        self.svm.send_transaction(tx)
    }

    /// Sends with `payer` paying the fee, for transactions where the named key must not sign.
    fn send_as(&mut self, ix: Instruction, payer: &Keypair) -> TransactionResult {
        self.svm.expire_blockhash();
        let msg = Message::new(&[ix], Some(&payer.pubkey()));
        let tx = Transaction::new(&[payer], msg, self.svm.latest_blockhash());
        self.svm.send_transaction(tx)
    }

    fn balance(&self, token_account: &Address) -> u64 {
        let acc = self.svm.get_account(token_account).expect("token account");
        spl_token::state::Account::unpack(&acc.data).unwrap().amount
    }

    fn config_state(&self) -> Config {
        let acc = self.svm.get_account(&self.config).expect("config");
        Config::try_deserialize(&mut &acc.data[..]).unwrap()
    }

    fn order_state(&self, order: &Address) -> Order {
        let acc = self.svm.get_account(order).expect("order");
        Order::try_deserialize(&mut &acc.data[..]).unwrap()
    }

    fn order_address(&self, depositor: &Address, external_ref: u8) -> Address {
        Address::find_program_address(
            &[b"order", depositor.as_ref(), &[external_ref; 32]],
            &self.program_id,
        )
        .0
    }

    fn vault_address(&self, order: &Address) -> Address {
        Address::find_program_address(&[b"vault", order.as_ref()], &self.program_id).0
    }

    fn token_of(&self, owner: &Address) -> Address {
        if *owner == self.merchant.pubkey() {
            self.merchant_token
        } else if *owner == self.user.pubkey() {
            self.user_token
        } else {
            panic!("no token account for {owner}")
        }
    }

    fn advance(&mut self, seconds: i64) {
        let mut clock = self.svm.get_sysvar::<Clock>();
        clock.unix_timestamp += seconds;
        self.svm.set_sysvar(&clock);
    }

    // ----- instruction builders -----

    fn initialize_ix(
        &self,
        admin: &Keypair,
        reward_vault: Address,
        insurance_fund: Address,
    ) -> Instruction {
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                meta(admin.pubkey(), true, true),
                rw(self.config),
                ro(self.mint),
                ro(reward_vault),
                ro(insurance_fund),
                ro(self.program_id),
                ro(self.program_data),
                ro(system_program::ID),
            ],
            data: kalea_escrow::instruction::Initialize {
                arbiter: pk(self.arbiter.pubkey()),
            }
            .data(),
        }
    }

    fn default_params(
        &self,
        recipient: Address,
        merchant: Address,
        external_ref: u8,
    ) -> LockParams {
        LockParams {
            recipient: pk(recipient),
            merchant: pk(merchant),
            recipient_amount: AMOUNT,
            reward: REWARD,
            insurance: INSURANCE,
            payment_timeout: PAYMENT_TIMEOUT,
            confirmation_timeout: CONFIRMATION_TIMEOUT,
            external_ref: [external_ref; 32],
        }
    }

    fn lock_ix_with(
        &self,
        depositor: Address,
        depositor_token: Address,
        mint: Address,
        p: LockParams,
    ) -> Instruction {
        let order = Address::find_program_address(
            &[b"order", depositor.as_ref(), &p.external_ref],
            &self.program_id,
        )
        .0;
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                meta(depositor, true, true),
                ro(self.config),
                ro(mint),
                rw(order),
                rw(self.vault_address(&order)),
                rw(depositor_token),
                ro(litesvm_token::TOKEN_ID),
                ro(system_program::ID),
            ],
            data: kalea_escrow::instruction::Lock { p }.data(),
        }
    }

    fn lock_ix(&self, depositor: Address, p: LockParams) -> Instruction {
        self.lock_ix_with(depositor, self.token_of(&depositor), self.mint, p)
    }

    /// Locks a standard order and returns its address.
    fn lock(
        &mut self,
        depositor: &Keypair,
        recipient: Address,
        merchant: Address,
        external_ref: u8,
    ) -> Address {
        let p = self.default_params(recipient, merchant, external_ref);
        let ix = self.lock_ix(depositor.pubkey(), p);
        assert_ok(self.send(ix, &[depositor]));
        self.order_address(&depositor.pubkey(), external_ref)
    }

    fn mark_paid_ix(&self, caller: Address, order: Address) -> Instruction {
        Instruction {
            program_id: self.program_id,
            accounts: vec![signer(caller), rw(order)],
            data: kalea_escrow::instruction::MarkPaid { evidence: [7; 32] }.data(),
        }
    }

    fn dispute_ix(&self, caller: Address, order: Address) -> Instruction {
        Instruction {
            program_id: self.program_id,
            accounts: vec![signer(caller), rw(order)],
            data: kalea_escrow::instruction::Dispute {}.data(),
        }
    }

    fn settle_ix_with(
        &self,
        kind: Settle,
        caller: Address,
        order: Address,
        recipient_token: Address,
        reward_vault: Address,
        insurance_fund: Address,
    ) -> Instruction {
        let depositor = Address::new_from_array(self.order_state(&order).depositor.to_bytes());
        self.settle_ix_full(
            kind,
            caller,
            order,
            self.mint,
            depositor,
            [recipient_token, reward_vault, insurance_fund],
        )
    }

    /// `payouts` is `[recipient_token, reward_vault, insurance_fund]`.
    fn settle_ix_full(
        &self,
        kind: Settle,
        caller: Address,
        order: Address,
        mint: Address,
        depositor: Address,
        payouts: [Address; 3],
    ) -> Instruction {
        let [recipient_token, reward_vault, insurance_fund] = payouts;
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                signer(caller),
                ro(self.config),
                ro(mint),
                rw(order),
                rw(self.vault_address(&order)),
                rw(depositor),
                rw(recipient_token),
                rw(reward_vault),
                rw(insurance_fund),
                ro(litesvm_token::TOKEN_ID),
            ],
            data: match kind {
                Settle::Release => kalea_escrow::instruction::Release {}.data(),
                Settle::ResolveRelease => kalea_escrow::instruction::ResolveRelease {}.data(),
            },
        }
    }

    fn settle_ix(&self, kind: Settle, caller: Address, order: Address) -> Instruction {
        let recipient = Address::new_from_array(self.order_state(&order).recipient.to_bytes());
        self.settle_ix_with(
            kind,
            caller,
            order,
            self.token_of(&recipient),
            self.reward_vault,
            self.insurance_fund,
        )
    }

    fn retry_ix(&self, kind: PayoutKind, order: Address, destination: Address) -> Instruction {
        let depositor = Address::new_from_array(self.order_state(&order).depositor.to_bytes());
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                ro(self.mint),
                rw(order),
                rw(self.vault_address(&order)),
                rw(depositor),
                rw(destination),
                ro(litesvm_token::TOKEN_ID),
            ],
            data: kalea_escrow::instruction::RetryPayout { kind }.data(),
        }
    }

    fn refund_ix(&self, kind: Exit, caller: Address, order: Address) -> Instruction {
        let depositor = Address::new_from_array(self.order_state(&order).depositor.to_bytes());
        self.refund_ix_with(
            kind,
            caller,
            order,
            self.mint,
            depositor,
            self.token_of(&depositor),
        )
    }

    fn refund_ix_with(
        &self,
        kind: Exit,
        caller: Address,
        order: Address,
        mint: Address,
        depositor: Address,
        depositor_token: Address,
    ) -> Instruction {
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                signer(caller),
                ro(self.config),
                ro(mint),
                rw(order),
                rw(self.vault_address(&order)),
                rw(depositor),
                rw(depositor_token),
                ro(litesvm_token::TOKEN_ID),
            ],
            data: match kind {
                Exit::Cancel => kalea_escrow::instruction::Cancel {}.data(),
                Exit::Expire => kalea_escrow::instruction::Expire {}.data(),
                Exit::ResolveRefund => kalea_escrow::instruction::ResolveRefund {}.data(),
            },
        }
    }

    fn admin_ix(&self, caller: Address, data: Vec<u8>) -> Instruction {
        Instruction {
            program_id: self.program_id,
            accounts: vec![signer(caller), rw(self.config)],
            data,
        }
    }

    fn set_vaults_ix(
        &self,
        caller: Address,
        reward_vault: Address,
        insurance_fund: Address,
    ) -> Instruction {
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                signer(caller),
                rw(self.config),
                ro(self.mint),
                ro(reward_vault),
                ro(insurance_fund),
            ],
            data: kalea_escrow::instruction::SetVaults {}.data(),
        }
    }

    fn new_token_account(&mut self, owner: &Address) -> Address {
        let admin = self.admin.insecure_clone();
        CreateAccount::new(&mut self.svm, &admin, &self.mint)
            .owner(owner)
            .send()
            .unwrap()
    }

    /// Creates a second 6-decimal mint and a funded token account of it owned by `owner`.
    fn other_mint(&mut self, owner: &Address) -> (Address, Address) {
        let admin = self.admin.insecure_clone();
        let mint = CreateMint::new(&mut self.svm, &admin)
            .decimals(6)
            .send()
            .unwrap();
        let token = CreateAccount::new(&mut self.svm, &admin, &mint)
            .owner(owner)
            .send()
            .unwrap();
        MintTo::new(&mut self.svm, &admin, &mint, &token, START_BALANCE)
            .send()
            .unwrap();
        (mint, token)
    }

    /// Puts a funded token account back at a settled order's (closed) vault address, so a second settlement
    /// attempt reaches the program's own state checks instead of failing on the missing vault.
    fn revive_vault(&mut self, order: &Address) {
        let scratch = self.new_token_account(order);
        let mut account = self.svm.get_account(&scratch).unwrap();
        let mut state = spl_token::state::Account::unpack(&account.data).unwrap();
        state.amount = TOTAL;
        spl_token::state::Account::pack(state, &mut account.data).unwrap();
        self.svm
            .set_account(self.vault_address(order), account)
            .unwrap();
    }

    /// Freezes or thaws a token account, as the freeze authority of the mint does.
    fn set_frozen(&mut self, token_account: &Address, frozen: bool) {
        let mut account = self.svm.get_account(token_account).unwrap();
        let mut state = spl_token::state::Account::unpack(&account.data).unwrap();
        state.state = if frozen {
            spl_token::state::AccountState::Frozen
        } else {
            spl_token::state::AccountState::Initialized
        };
        spl_token::state::Account::pack(state, &mut account.data).unwrap();
        self.svm.set_account(*token_account, account).unwrap();
    }

    /// Leaves nothing at the address, as closing the token account does.
    fn close_token_account(&mut self, token_account: &Address) {
        self.svm
            .set_account(*token_account, Default::default())
            .unwrap();
    }

    fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    fn lamports(&self, address: &Address) -> u64 {
        self.svm.get_balance(address).unwrap_or(0)
    }

    /// Sum of the escrow-related token balances plus every open order vault.
    fn tracked_supply(&self, vaults: &[Address]) -> u64 {
        let mut sum = self.balance(&self.merchant_token)
            + self.balance(&self.user_token)
            + self.balance(&self.reward_vault)
            + self.balance(&self.insurance_fund);
        for v in vaults {
            if self.svm.get_account(v).is_some_and(|a| a.lamports > 0) {
                sum += self.balance(v);
            }
        }
        sum
    }
}

// ---------- initialization and administration ----------

#[test]
fn initialize_stores_roles_mint_and_vaults() {
    let env = Env::new();
    let c = env.config_state();
    assert_eq!(c.admin, pk(env.admin.pubkey()));
    assert_eq!(c.arbiter, pk(env.arbiter.pubkey()));
    assert_eq!(c.mint, pk(env.mint));
    assert_eq!(c.reward_vault, pk(env.reward_vault));
    assert_eq!(c.insurance_fund, pk(env.insurance_fund));
    assert_eq!(c.pending_admin, None);
    assert!(!c.paused);
}

#[test]
fn initialize_is_restricted_to_the_upgrade_authority() {
    let mut env = Env::uninitialized();
    let outsider = env.outsider.insecure_clone();
    let ix = env.initialize_ix(&outsider, env.reward_vault, env.insurance_fund);
    assert_code(env.send(ix, &[&outsider]), escrow(EscrowError::NotAllowed));
}

#[test]
fn initialize_rejects_the_same_reward_vault_and_insurance_fund() {
    let mut env = Env::uninitialized();
    let admin = env.admin.insecure_clone();
    let ix = env.initialize_ix(&admin, env.reward_vault, env.reward_vault);
    assert_code(env.send(ix, &[&admin]), escrow(EscrowError::SameVaults));
}

#[test]
fn initialize_cannot_run_twice() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let ix = env.initialize_ix(&admin, env.reward_vault, env.insurance_fund);
    // The config PDA already exists, so the system program refuses to create it again.
    assert_already_in_use(env.send(ix, &[&admin]));
}

#[test]
fn admin_instructions_reject_other_signers() {
    let mut env = Env::new();
    let outsider = env.outsider.insecure_clone();
    let o = outsider.pubkey();
    let not_allowed = escrow(EscrowError::NotAllowed);

    let ix = env.admin_ix(
        o,
        kalea_escrow::instruction::SetPaused { paused: true }.data(),
    );
    assert_code(env.send(ix, &[&outsider]), not_allowed);
    let ix = env.admin_ix(
        o,
        kalea_escrow::instruction::SetRoles { arbiter: pk(o) }.data(),
    );
    assert_code(env.send(ix, &[&outsider]), not_allowed);
    let ix = env.admin_ix(
        o,
        kalea_escrow::instruction::ProposeAdmin { new_admin: pk(o) }.data(),
    );
    assert_code(env.send(ix, &[&outsider]), not_allowed);
    let ix = env.set_vaults_ix(o, env.insurance_fund, env.reward_vault);
    assert_code(env.send(ix, &[&outsider]), not_allowed);

    // The arbiter has no admin rights either.
    let role = env.arbiter.insecure_clone();
    let r = role.pubkey();
    for data in [
        kalea_escrow::instruction::SetPaused { paused: true }.data(),
        kalea_escrow::instruction::SetRoles { arbiter: pk(r) }.data(),
        kalea_escrow::instruction::ProposeAdmin { new_admin: pk(r) }.data(),
    ] {
        let ix = env.admin_ix(r, data);
        assert_code(env.send(ix, &[&role]), not_allowed);
    }
    let ix = env.set_vaults_ix(r, env.insurance_fund, env.reward_vault);
    assert_code(env.send(ix, &[&role]), not_allowed);

    let c = env.config_state();
    assert!(!c.paused);
    assert_eq!(c.admin, pk(env.admin.pubkey()));
    assert_eq!(c.reward_vault, pk(env.reward_vault));
}

#[test]
fn set_roles_and_set_vaults_update_the_config() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let new_arbiter = Keypair::new().pubkey();
    let ix = env.admin_ix(
        admin.pubkey(),
        kalea_escrow::instruction::SetRoles {
            arbiter: pk(new_arbiter),
        }
        .data(),
    );
    let meta = env.send(ix, &[&admin]).expect("set_roles");
    let changed: Vec<ConfigChanged> = events(&meta.logs);
    assert_eq!(changed.len(), 1);
    assert_eq!(
        (changed[0].admin, changed[0].arbiter),
        (pk(admin.pubkey()), pk(new_arbiter))
    );
    assert_eq!(
        (
            changed[0].reward_vault,
            changed[0].insurance_fund,
            changed[0].paused
        ),
        (pk(env.reward_vault), pk(env.insurance_fund), false)
    );

    let new_reward = env.new_token_account(&Keypair::new().pubkey());
    let new_insurance = env.new_token_account(&Keypair::new().pubkey());
    let ix = env.set_vaults_ix(admin.pubkey(), new_reward, new_reward);
    assert_code(env.send(ix, &[&admin]), escrow(EscrowError::SameVaults));
    let ix = env.set_vaults_ix(admin.pubkey(), new_reward, new_insurance);
    assert_ok(env.send(ix, &[&admin]));

    let c = env.config_state();
    assert_eq!(c.arbiter, pk(new_arbiter));
    assert_eq!(c.reward_vault, pk(new_reward));
    assert_eq!(c.insurance_fund, pk(new_insurance));
}

#[test]
fn role_changes_take_effect_on_orders() {
    let mut env = Env::new();
    let (admin, old_arbiter) = (env.admin.insecure_clone(), env.arbiter.insecure_clone());
    let new_arbiter = Keypair::new();
    env.svm.airdrop(&new_arbiter.pubkey(), 1_000_000_000).unwrap();
    let ix = env.admin_ix(
        admin.pubkey(),
        kalea_escrow::instruction::SetRoles {
            arbiter: pk(new_arbiter.pubkey()),
        }
        .data(),
    );
    assert_ok(env.send(ix, &[&admin]));

    let disputed = disputed_order(&mut env, 60);
    let ix = env.refund_ix(Exit::ResolveRefund, old_arbiter.pubkey(), disputed);
    assert_code(
        env.send(ix, &[&old_arbiter]),
        escrow(EscrowError::NotAllowed),
    );
    let ix = env.refund_ix(Exit::ResolveRefund, new_arbiter.pubkey(), disputed);
    assert_ok(env.send(ix, &[&new_arbiter]));
    assert_eq!(env.balance(&env.merchant_token), START_BALANCE);
}

#[test]
fn set_vaults_and_initialize_reject_accounts_of_another_mint() {
    let mut env = Env::uninitialized();
    let admin = env.admin.insecure_clone();
    let (other_mint, other_token) = env.other_mint(&Keypair::new().pubkey());

    let ix = env.initialize_ix(&admin, other_token, env.insurance_fund);
    assert_code(
        env.send(ix, &[&admin]),
        anchor(AnchorError::ConstraintTokenMint),
    );

    // The ProgramData of another program the caller controls: valid on its own, but not this program's.
    let decoy = Keypair::new().pubkey();
    env.svm.add_program(decoy, &program_bytes()).unwrap();
    let loader = Address::from_str(BPF_LOADER_UPGRADEABLE).unwrap();
    let decoy_data = Address::find_program_address(&[decoy.as_ref()], &loader).0;
    let mut pd = env.svm.get_account(&decoy_data).unwrap();
    pd.data[12] = 1;
    pd.data[13..45].copy_from_slice(admin.pubkey().as_ref());
    env.svm.set_account(decoy_data, pd).unwrap();
    let mut ix = env.initialize_ix(&admin, env.reward_vault, env.insurance_fund);
    ix.accounts[6] = ro(decoy_data);
    assert_code(env.send(ix, &[&admin]), anchor(AnchorError::ConstraintRaw));

    let ix = env.initialize_ix(&admin, env.reward_vault, env.insurance_fund);
    assert_ok(env.send(ix, &[&admin]));
    let ix = env.set_vaults_ix(admin.pubkey(), other_token, env.insurance_fund);
    assert_code(
        env.send(ix, &[&admin]),
        anchor(AnchorError::ConstraintTokenMint),
    );
    let mut ix = env.set_vaults_ix(admin.pubkey(), env.insurance_fund, env.reward_vault);
    ix.accounts[2] = ro(other_mint);
    assert_code(
        env.send(ix, &[&admin]),
        anchor(AnchorError::ConstraintHasOne),
    );
    assert_eq!(env.config_state().reward_vault, pk(env.reward_vault));
}

#[test]
fn admin_transfer_takes_two_steps() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let next = Keypair::new();
    env.svm.airdrop(&next.pubkey(), 1_000_000_000).unwrap();
    let outsider = env.outsider.insecure_clone();
    let (program_id, config) = (env.program_id, env.config);
    let accept = |caller: Address| Instruction {
        program_id,
        accounts: vec![signer(caller), rw(config)],
        data: kalea_escrow::instruction::AcceptAdmin {}.data(),
    };

    let ix = accept(next.pubkey());
    assert_code(env.send(ix, &[&next]), escrow(EscrowError::NoPendingAdmin));

    let ix = env.admin_ix(
        admin.pubkey(),
        kalea_escrow::instruction::ProposeAdmin {
            new_admin: pk(next.pubkey()),
        }
        .data(),
    );
    assert_ok(env.send(ix, &[&admin]));
    assert_eq!(env.config_state().admin, pk(admin.pubkey()));

    let ix = accept(outsider.pubkey());
    assert_code(env.send(ix, &[&outsider]), escrow(EscrowError::NotAllowed));
    let ix = accept(next.pubkey());
    assert_ok(env.send(ix, &[&next]));

    let c = env.config_state();
    assert_eq!(c.admin, pk(next.pubkey()));
    assert_eq!(c.pending_admin, None);

    // The handover is complete: the old admin lost its rights, the new one has them, and the proposal is spent.
    let pause = kalea_escrow::instruction::SetPaused { paused: true }.data();
    let ix = env.admin_ix(admin.pubkey(), pause.clone());
    assert_code(env.send(ix, &[&admin]), escrow(EscrowError::NotAllowed));
    let ix = env.admin_ix(next.pubkey(), pause);
    assert_ok(env.send(ix, &[&next]));
    assert!(env.config_state().paused);
    let ix = accept(next.pubkey());
    assert_code(env.send(ix, &[&next]), escrow(EscrowError::NoPendingAdmin));
}

// ---------- happy paths ----------

#[test]
fn buy_merchant_locks_user_pays_fiat_merchant_releases() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let t0 = env.now();
    let p = env.default_params(user.pubkey(), merchant.pubkey(), 1);
    let ix = env.lock_ix(merchant.pubkey(), p);
    let meta = env.send(ix, &[&merchant]).expect("lock");
    let order = env.order_address(&merchant.pubkey(), 1);
    let vault = env.vault_address(&order);
    let locked: Vec<OrderLocked> = events(&meta.logs);
    assert_eq!(locked.len(), 1);
    assert_eq!(locked[0].order, pk(order));
    assert_eq!(locked[0].total, TOTAL);
    assert_eq!(locked[0].payment_deadline, t0 + PAYMENT_TIMEOUT as i64);
    assert_eq!(env.balance(&vault), TOTAL);
    assert_eq!(env.balance(&env.merchant_token), START_BALANCE - TOTAL);
    let o = env.order_state(&order);
    assert_eq!(o.status, Status::EscrowLocked);
    assert_eq!(
        (o.recipient_amount, o.reward, o.insurance),
        (AMOUNT, REWARD, INSURANCE)
    );
    assert_eq!(o.merchant, pk(merchant.pubkey()));
    assert_eq!(o.payment_deadline, t0 + PAYMENT_TIMEOUT as i64);
    assert_eq!(o.confirmation_deadline, 0);

    env.advance(10);
    let t_mark = env.now();
    let ix = env.mark_paid_ix(user.pubkey(), order);
    let meta = env.send(ix, &[&user]).expect("mark_paid");
    let sent: Vec<FiatMarkedSent> = events(&meta.logs);
    assert_eq!(sent.len(), 1);
    assert_eq!((sent[0].order, sent[0].evidence), (pk(order), [7; 32]));
    assert_eq!(
        sent[0].confirmation_deadline,
        t_mark + CONFIRMATION_TIMEOUT as i64
    );
    let o = env.order_state(&order);
    assert_eq!(o.status, Status::FiatSent);
    assert_eq!(o.evidence, [7; 32]);
    assert_eq!(
        o.confirmation_deadline,
        t_mark + CONFIRMATION_TIMEOUT as i64
    );

    let vault_rent = env.lamports(&vault);
    let before = env.lamports(&merchant.pubkey());
    let ix = env.settle_ix(Settle::Release, merchant.pubkey(), order);
    let meta = env.send(ix, &[&merchant]).expect("release");
    // The depositor paid the fee and got the vault rent back.
    assert_eq!(
        env.lamports(&merchant.pubkey()),
        before + vault_rent - meta.fee
    );
    let released: Vec<OrderReleased> = events(&meta.logs);
    assert_eq!(released.len(), 1);
    assert_eq!(
        (
            released[0].recipient_amount,
            released[0].reward,
            released[0].insurance
        ),
        (AMOUNT, REWARD, INSURANCE)
    );
    assert_eq!(released[0].merchant, pk(merchant.pubkey()));

    assert_eq!(env.order_state(&order).status, Status::Released);
    assert_eq!(env.balance(&env.user_token), START_BALANCE + AMOUNT);
    assert_eq!(env.balance(&env.merchant_token), START_BALANCE - TOTAL);
    assert_eq!(env.balance(&env.reward_vault), REWARD);
    assert_eq!(env.balance(&env.insurance_fund), INSURANCE);
    assert_eq!(env.lamports(&vault), 0);
}

#[test]
fn sell_user_locks_merchant_pays_fiat_user_releases() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());

    let order = env.lock(&user, merchant.pubkey(), merchant.pubkey(), 2);
    let ix = env.mark_paid_ix(merchant.pubkey(), order);
    assert_ok(env.send(ix, &[&merchant]));
    let ix = env.settle_ix(Settle::Release, user.pubkey(), order);
    assert_ok(env.send(ix, &[&user]));

    assert_eq!(env.order_state(&order).status, Status::Released);
    assert_eq!(env.balance(&env.user_token), START_BALANCE - TOTAL);
    assert_eq!(env.balance(&env.merchant_token), START_BALANCE + AMOUNT);
    assert_eq!(env.balance(&env.reward_vault), REWARD);
    assert_eq!(env.balance(&env.insurance_fund), INSURANCE);
}

// ---------- mark_paid, release ----------

#[test]
fn only_the_recipient_marks_paid_and_only_before_the_deadline() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let outsider = env.outsider.insecure_clone();
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 3);

    for caller in [&merchant, &outsider] {
        let ix = env.mark_paid_ix(caller.pubkey(), order);
        assert_code(env.send(ix, &[caller]), escrow(EscrowError::NotAllowed));
    }
    env.advance(PAYMENT_TIMEOUT as i64);
    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_code(env.send(ix, &[&user]), escrow(EscrowError::DeadlinePassed));
    assert_eq!(env.order_state(&order).status, Status::EscrowLocked);
}

#[test]
fn release_needs_the_depositor_and_fiat_sent() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 4);

    let ix = env.settle_ix(Settle::Release, merchant.pubkey(), order);
    assert_code(
        env.send(ix, &[&merchant]),
        escrow(EscrowError::InvalidState),
    );

    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_code(env.send(ix, &[&user]), escrow(EscrowError::InvalidState));
    for caller in [&user, &env.arbiter.insecure_clone()] {
        let ix = env.settle_ix(Settle::Release, caller.pubkey(), order);
        assert_code(env.send(ix, &[caller]), escrow(EscrowError::NotAllowed));
    }
    assert_eq!(env.balance(&env.vault_address(&order)), TOTAL);
}

#[test]
fn release_settles_once() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 5);
    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.settle_ix(Settle::Release, merchant.pubkey(), order);
    assert_ok(env.send(ix, &[&merchant]));

    // The vault is closed after the first settlement, so every second payout attempt fails.
    let ix = env.settle_ix(Settle::Release, merchant.pubkey(), order);
    assert_code(
        env.send(ix, &[&merchant]),
        anchor(AnchorError::AccountNotInitialized),
    );
    let arbiter = env.arbiter.insecure_clone();
    let ix = env.refund_ix(Exit::ResolveRefund, arbiter.pubkey(), order);
    assert_code(
        env.send(ix, &[&arbiter]),
        anchor(AnchorError::AccountNotInitialized),
    );
    assert_eq!(env.balance(&env.user_token), START_BALANCE + AMOUNT);
}

#[test]
fn terminal_orders_reject_every_transition() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let (arbiter, outsider) = (env.arbiter.insecure_clone(), env.outsider.insecure_clone());
    let (m, u) = (merchant.pubkey(), user.pubkey());

    let released = env.lock(&merchant, u, m, 70);
    let ix = env.mark_paid_ix(u, released);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.settle_ix(Settle::Release, m, released);
    assert_ok(env.send(ix, &[&merchant]));
    let cancelled = env.lock(&merchant, u, m, 71);
    let ix = env.refund_ix(Exit::Cancel, u, cancelled);
    assert_ok(env.send(ix, &[&user]));
    let refunded = disputed_order(&mut env, 72);
    let ix = env.refund_ix(Exit::ResolveRefund, arbiter.pubkey(), refunded);
    assert_ok(env.send(ix, &[&arbiter]));
    let expired = env.lock(&merchant, u, m, 73);
    env.advance(PAYMENT_TIMEOUT as i64);
    let ix = env.refund_ix(Exit::Expire, outsider.pubkey(), expired);
    assert_ok(env.send(ix, &[&outsider]));

    let invalid = escrow(EscrowError::InvalidState);
    for order in [released, cancelled, refunded, expired] {
        // Without a vault every payout fails at account loading; with one back in place, the state checks fire.
        env.revive_vault(&order);
        let ix = env.settle_ix(Settle::Release, m, order);
        assert_code(env.send(ix, &[&merchant]), invalid);
        let ix = env.settle_ix(Settle::ResolveRelease, arbiter.pubkey(), order);
        assert_code(env.send(ix, &[&arbiter]), invalid);
        let ix = env.refund_ix(Exit::Cancel, u, order);
        assert_code(env.send(ix, &[&user]), invalid);
        let ix = env.refund_ix(Exit::Expire, outsider.pubkey(), order);
        assert_code(env.send(ix, &[&outsider]), invalid);
        let ix = env.refund_ix(Exit::ResolveRefund, arbiter.pubkey(), order);
        assert_code(env.send(ix, &[&arbiter]), invalid);
        let ix = env.mark_paid_ix(u, order);
        assert_code(env.send(ix, &[&user]), invalid);
        let ix = env.dispute_ix(u, order);
        assert_code(env.send(ix, &[&user]), invalid);
    }
    assert_eq!(env.order_state(&released).status, Status::Released);
    assert_eq!(env.order_state(&cancelled).status, Status::Cancelled);
    assert_eq!(env.order_state(&refunded).status, Status::Cancelled);
    assert_eq!(env.order_state(&expired).status, Status::Expired);
}

#[test]
fn release_rejects_wrong_payout_accounts() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 6);
    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_ok(env.send(ix, &[&user]));
    let m = merchant.pubkey();
    let stranger_token = env.new_token_account(&Keypair::new().pubkey());

    // Recipient token account owned by someone other than the order's recipient.
    let ix = env.settle_ix_with(
        Settle::Release,
        m,
        order,
        env.merchant_token,
        env.reward_vault,
        env.insurance_fund,
    );
    assert_code(
        env.send(ix, &[&merchant]),
        anchor(AnchorError::ConstraintTokenOwner),
    );
    // Reward vault or insurance fund that is not the one of the order.
    let ix = env.settle_ix_with(
        Settle::Release,
        m,
        order,
        env.user_token,
        stranger_token,
        env.insurance_fund,
    );
    assert_code(env.send(ix, &[&merchant]), escrow(EscrowError::NotAllowed));
    let ix = env.settle_ix_with(
        Settle::Release,
        m,
        order,
        env.user_token,
        env.reward_vault,
        stranger_token,
    );
    assert_code(env.send(ix, &[&merchant]), escrow(EscrowError::NotAllowed));

    // Another mint, a recipient-owned account of another mint, and a rent destination that is not the depositor.
    let (other_mint, other_token) = env.other_mint(&user.pubkey());
    let payouts = [env.user_token, env.reward_vault, env.insurance_fund];
    let ix = env.settle_ix_full(Settle::Release, m, order, other_mint, m, payouts);
    assert_code(
        env.send(ix, &[&merchant]),
        anchor(AnchorError::ConstraintHasOne),
    );
    let ix = env.settle_ix_full(
        Settle::Release,
        m,
        order,
        env.mint,
        m,
        [other_token, env.reward_vault, env.insurance_fund],
    );
    assert_code(
        env.send(ix, &[&merchant]),
        anchor(AnchorError::ConstraintTokenMint),
    );
    let ix = env.settle_ix_full(Settle::Release, m, order, env.mint, user.pubkey(), payouts);
    assert_code(env.send(ix, &[&merchant]), escrow(EscrowError::NotAllowed));

    assert_eq!(env.balance(&env.vault_address(&order)), TOTAL);
}

#[test]
fn refunds_reject_substituted_accounts() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let outsider = env.outsider.insecure_clone();
    let (m, u) = (merchant.pubkey(), user.pubkey());
    let order = env.lock(&merchant, u, m, 80);
    let outsider_token = env.new_token_account(&outsider.pubkey());
    let (other_mint, _) = env.other_mint(&m);

    // The recipient (or anyone calling expire) can only ever refund the depositor's own token account.
    for (kind, caller) in [(Exit::Cancel, &user), (Exit::Expire, &outsider)] {
        let c = caller.pubkey();
        let ix = env.refund_ix_with(kind, c, order, env.mint, m, outsider_token);
        assert_code(
            env.send(ix, &[caller]),
            anchor(AnchorError::ConstraintTokenOwner),
        );
        let ix = env.refund_ix_with(kind, c, order, env.mint, c, env.merchant_token);
        assert_code(env.send(ix, &[caller]), escrow(EscrowError::NotAllowed));
        let ix = env.refund_ix_with(kind, c, order, other_mint, m, env.merchant_token);
        assert_code(
            env.send(ix, &[caller]),
            anchor(AnchorError::ConstraintHasOne),
        );
    }
    assert_eq!(env.balance(&env.vault_address(&order)), TOTAL);

    // The arbiter cannot redirect a disputed order's refund either.
    let arbiter = env.arbiter.insecure_clone();
    let disputed = disputed_order(&mut env, 82);
    let arbiter_token = env.new_token_account(&arbiter.pubkey());
    let ix = env.refund_ix_with(
        Exit::ResolveRefund,
        arbiter.pubkey(),
        disputed,
        env.mint,
        m,
        arbiter_token,
    );
    assert_code(
        env.send(ix, &[&arbiter]),
        anchor(AnchorError::ConstraintTokenOwner),
    );
    assert_eq!(env.balance(&env.vault_address(&disputed)), TOTAL);
    assert_eq!(env.balance(&outsider_token), 0);
    assert_eq!(env.balance(&arbiter_token), 0);
}

#[test]
fn tokens_donated_to_a_vault_go_to_the_depositor_on_refund() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let admin = env.admin.insecure_clone();
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 81);
    let donation = 2 * UNIT;
    let vault = env.vault_address(&order);
    MintTo::new(&mut env.svm, &admin, &env.mint, &vault, donation)
        .send()
        .unwrap();
    let ix = env.refund_ix(Exit::Cancel, user.pubkey(), order);
    let meta = env.send(ix, &[&user]).expect("cancel");
    assert_eq!(env.balance(&env.merchant_token), START_BALANCE + donation);
    let refunded: Vec<OrderRefunded> = events(&meta.logs);
    assert_eq!(refunded.len(), 1);
    assert_eq!(refunded[0].amount, TOTAL + donation);
}

#[test]
fn tokens_donated_to_a_vault_do_not_block_release() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let admin = env.admin.insecure_clone();
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 7);
    let vault = env.vault_address(&order);
    let donation = 3 * UNIT;
    MintTo::new(&mut env.svm, &admin, &env.mint, &vault, donation)
        .send()
        .unwrap();

    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.settle_ix(Settle::Release, merchant.pubkey(), order);
    assert_ok(env.send(ix, &[&merchant]));

    // The excess goes to the insurance fund; the recipient and the reward vault get exactly their amounts.
    assert_eq!(env.balance(&env.user_token), START_BALANCE + AMOUNT);
    assert_eq!(env.balance(&env.reward_vault), REWARD);
    assert_eq!(env.balance(&env.insurance_fund), INSURANCE + donation);
}

// ---------- cancel, expire ----------

#[test]
fn cancel_by_recipient_refunds_the_depositor() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());

    let a = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 8);
    let ix = env.refund_ix(Exit::Cancel, user.pubkey(), a);
    assert_ok(env.send(ix, &[&user]));
    assert_eq!(env.order_state(&a).status, Status::Cancelled);

    assert_eq!(env.balance(&env.merchant_token), START_BALANCE);
    assert_eq!(env.balance(&env.user_token), START_BALANCE);
    assert_eq!(env.balance(&env.reward_vault), 0);
}

#[test]
fn cancel_rejects_the_depositor_outsiders_and_orders_past_locked() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 10);

    for caller in [
        &merchant,
        &env.outsider.insecure_clone(),
        &env.arbiter.insecure_clone(),
        &env.admin.insecure_clone(),
    ] {
        let ix = env.refund_ix(Exit::Cancel, caller.pubkey(), order);
        assert_code(env.send(ix, &[caller]), escrow(EscrowError::NotAllowed));
    }
    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.refund_ix(Exit::Cancel, user.pubkey(), order);
    assert_code(env.send(ix, &[&user]), escrow(EscrowError::InvalidState));
    assert_eq!(env.balance(&env.vault_address(&order)), TOTAL);
}

#[test]
fn expire_refunds_after_the_payment_timeout_for_any_caller() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let outsider = env.outsider.insecure_clone();
    let order = env.lock(&user, merchant.pubkey(), merchant.pubkey(), 11);

    let ix = env.refund_ix(Exit::Expire, outsider.pubkey(), order);
    assert_code(env.send(ix, &[&outsider]), escrow(EscrowError::NotExpired));
    env.advance(PAYMENT_TIMEOUT as i64 - 1);
    let ix = env.refund_ix(Exit::Expire, outsider.pubkey(), order);
    assert_code(env.send(ix, &[&outsider]), escrow(EscrowError::NotExpired));

    env.advance(1);
    let vault_rent = env.lamports(&env.vault_address(&order));
    let before = env.lamports(&user.pubkey());
    let ix = env.refund_ix(Exit::Expire, outsider.pubkey(), order);
    assert_ok(env.send(ix, &[&outsider]));
    assert_eq!(env.order_state(&order).status, Status::Expired);
    assert_eq!(env.balance(&env.user_token), START_BALANCE);
    // The depositor did not sign, yet gets the vault rent back.
    assert_eq!(env.lamports(&user.pubkey()), before + vault_rent);
}

#[test]
fn expire_does_not_apply_once_fiat_is_marked_sent() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let order = env.lock(&user, merchant.pubkey(), merchant.pubkey(), 12);
    let ix = env.mark_paid_ix(merchant.pubkey(), order);
    assert_ok(env.send(ix, &[&merchant]));
    env.advance(PAYMENT_TIMEOUT as i64 + CONFIRMATION_TIMEOUT as i64);
    let ix = env.refund_ix(Exit::Expire, user.pubkey(), order);
    assert_code(env.send(ix, &[&user]), escrow(EscrowError::InvalidState));
}

// ---------- disputes ----------

#[test]
fn dispute_rules() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let outsider = env.outsider.insecure_clone();
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 13);

    // Nothing to dispute before fiat is marked sent.
    let ix = env.dispute_ix(user.pubkey(), order);
    assert_code(env.send(ix, &[&user]), escrow(EscrowError::InvalidState));

    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_ok(env.send(ix, &[&user]));
    // An unrelated account must wait for the confirmation timeout, to the second.
    let ix = env.dispute_ix(outsider.pubkey(), order);
    assert_code(env.send(ix, &[&outsider]), escrow(EscrowError::NotAllowed));
    env.advance(CONFIRMATION_TIMEOUT as i64 - 1);
    let ix = env.dispute_ix(outsider.pubkey(), order);
    assert_code(env.send(ix, &[&outsider]), escrow(EscrowError::NotAllowed));
    env.advance(1);
    let ix = env.dispute_ix(outsider.pubkey(), order);
    let meta = env.send(ix, &[&outsider]).expect("dispute");
    let disputed: Vec<OrderDisputed> = events(&meta.logs);
    assert_eq!(disputed.len(), 1);
    assert_eq!(
        (disputed[0].order, disputed[0].by),
        (pk(order), pk(outsider.pubkey()))
    );
    assert_eq!(env.order_state(&order).status, Status::Disputed);

    let ix = env.dispute_ix(user.pubkey(), order);
    assert_code(env.send(ix, &[&user]), escrow(EscrowError::InvalidState));
}

#[test]
fn either_party_can_dispute_at_once() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    for (i, party) in [&merchant, &user].into_iter().enumerate() {
        let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 14 + i as u8);
        let ix = env.mark_paid_ix(user.pubkey(), order);
        assert_ok(env.send(ix, &[&user]));
        let ix = env.dispute_ix(party.pubkey(), order);
        assert_ok(env.send(ix, &[party]));
        assert_eq!(env.order_state(&order).status, Status::Disputed);
    }
}

/// Locks, marks paid and disputes a buy order; returns its address.
fn disputed_order(env: &mut Env, external_ref: u8) -> Address {
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), external_ref);
    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.dispute_ix(merchant.pubkey(), order);
    assert_ok(env.send(ix, &[&merchant]));
    order
}

#[test]
fn arbiter_resolves_a_dispute_to_release() {
    let mut env = Env::new();
    let arbiter = env.arbiter.insecure_clone();
    let order = disputed_order(&mut env, 20);

    for caller in [
        &env.merchant.insecure_clone(),
        &env.user.insecure_clone(),
        &env.outsider.insecure_clone(),
    ] {
        let ix = env.settle_ix(Settle::ResolveRelease, caller.pubkey(), order);
        assert_code(env.send(ix, &[caller]), escrow(EscrowError::NotAllowed));
    }
    let merchant = env.merchant.pubkey();
    let vault_rent = env.lamports(&env.vault_address(&order));
    let before = env.lamports(&merchant);
    let ix = env.settle_ix(Settle::ResolveRelease, arbiter.pubkey(), order);
    assert_ok(env.send(ix, &[&arbiter]));
    assert_eq!(env.order_state(&order).status, Status::Released);
    assert_eq!(env.lamports(&merchant), before + vault_rent);
    assert_eq!(env.balance(&env.user_token), START_BALANCE + AMOUNT);
    assert_eq!(env.balance(&env.reward_vault), REWARD);
    assert_eq!(env.balance(&env.insurance_fund), INSURANCE);
}

#[test]
fn arbiter_resolves_a_dispute_to_refund() {
    let mut env = Env::new();
    let arbiter = env.arbiter.insecure_clone();
    let order = disputed_order(&mut env, 21);

    for caller in [
        &env.merchant.insecure_clone(),
        &env.user.insecure_clone(),
        &env.outsider.insecure_clone(),
    ] {
        let ix = env.refund_ix(Exit::ResolveRefund, caller.pubkey(), order);
        assert_code(env.send(ix, &[caller]), escrow(EscrowError::NotAllowed));
    }
    let ix = env.refund_ix(Exit::ResolveRefund, arbiter.pubkey(), order);
    assert_ok(env.send(ix, &[&arbiter]));
    assert_eq!(env.order_state(&order).status, Status::Cancelled);
    assert_eq!(env.balance(&env.merchant_token), START_BALANCE);
    assert_eq!(env.balance(&env.user_token), START_BALANCE);
}

#[test]
fn arbiter_cannot_act_on_undisputed_orders() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let arbiter = env.arbiter.insecure_clone();
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 22);

    let ix = env.refund_ix(Exit::ResolveRefund, arbiter.pubkey(), order);
    assert_code(env.send(ix, &[&arbiter]), escrow(EscrowError::InvalidState));
    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.settle_ix(Settle::ResolveRelease, arbiter.pubkey(), order);
    assert_code(env.send(ix, &[&arbiter]), escrow(EscrowError::InvalidState));
}

#[test]
fn depositor_can_concede_a_dispute_by_releasing() {
    let mut env = Env::new();
    let merchant = env.merchant.insecure_clone();
    let order = disputed_order(&mut env, 23);
    let ix = env.settle_ix(Settle::Release, merchant.pubkey(), order);
    assert_ok(env.send(ix, &[&merchant]));
    assert_eq!(env.order_state(&order).status, Status::Released);
    assert_eq!(env.balance(&env.user_token), START_BALANCE + AMOUNT);
}

// ---------- lock validation ----------

#[test]
fn lock_validates_amounts_timeouts_and_parties() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let (m, u) = (merchant.pubkey(), user.pubkey());
    let base = env.default_params(u, m, 30);
    let cases: Vec<(LockParams, EscrowError)> = vec![
        (
            LockParams {
                recipient_amount: UNIT - 1,
                reward: 0,
                insurance: 0,
                ..base.clone()
            },
            EscrowError::InvalidAmount,
        ),
        (
            LockParams {
                reward: AMOUNT * 3 / 100 + 1,
                ..base.clone()
            },
            EscrowError::InvalidAmount,
        ),
        (
            LockParams {
                insurance: AMOUNT * 5 / 1000 + 1,
                ..base.clone()
            },
            EscrowError::InvalidAmount,
        ),
        (
            LockParams {
                payment_timeout: 59,
                ..base.clone()
            },
            EscrowError::InvalidTimeout,
        ),
        (
            LockParams {
                payment_timeout: 7 * 24 * 3600 + 1,
                ..base.clone()
            },
            EscrowError::InvalidTimeout,
        ),
        (
            LockParams {
                confirmation_timeout: 59,
                ..base.clone()
            },
            EscrowError::InvalidTimeout,
        ),
        (
            LockParams {
                confirmation_timeout: 7 * 24 * 3600 + 1,
                ..base.clone()
            },
            EscrowError::InvalidTimeout,
        ),
        // Within the caps, but recipient_amount + reward does not fit in a u64.
        (
            LockParams {
                recipient_amount: u64::MAX - 1,
                reward: (u64::MAX - 1) / 100 * 3,
                insurance: 0,
                ..base.clone()
            },
            EscrowError::Overflow,
        ),
        (
            LockParams {
                recipient: pk(m),
                ..base.clone()
            },
            EscrowError::SameParties,
        ),
        (
            LockParams {
                merchant: pk(env.outsider.pubkey()),
                ..base.clone()
            },
            EscrowError::InvalidMerchant,
        ),
    ];
    for (p, expected) in cases {
        let ix = env.lock_ix(m, p);
        assert_code(env.send(ix, &[&merchant]), escrow(expected));
    }

    // The caps are inclusive: exactly 1 USDC, 3% reward and 0.5% insurance are accepted.
    let edge = LockParams {
        recipient_amount: UNIT,
        reward: UNIT * 3 / 100,
        insurance: UNIT * 5 / 1000,
        payment_timeout: 60,
        confirmation_timeout: 7 * 24 * 3600,
        ..base
    };
    let ix = env.lock_ix(m, edge);
    assert_ok(env.send(ix, &[&merchant]));
    assert_eq!(
        env.balance(&env.merchant_token),
        START_BALANCE - UNIT - UNIT * 3 / 100 - UNIT * 5 / 1000
    );
}

#[test]
fn lock_rejects_a_duplicate_external_ref() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    env.lock(&merchant, user.pubkey(), merchant.pubkey(), 31);
    let p = env.default_params(user.pubkey(), merchant.pubkey(), 31);
    let ix = env.lock_ix(merchant.pubkey(), p);
    // The order PDA already exists, so the system program refuses to create it again.
    assert_already_in_use(env.send(ix, &[&merchant]));
    assert_eq!(env.balance(&env.merchant_token), START_BALANCE - TOTAL);
}

#[test]
fn lock_rejects_another_mint_and_a_foreign_token_account() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let admin = env.admin.insecure_clone();
    let (m, u) = (merchant.pubkey(), user.pubkey());

    let other_mint = CreateMint::new(&mut env.svm, &admin)
        .decimals(6)
        .send()
        .unwrap();
    let other_token = CreateAccount::new(&mut env.svm, &admin, &other_mint)
        .owner(&m)
        .send()
        .unwrap();
    MintTo::new(
        &mut env.svm,
        &admin,
        &other_mint,
        &other_token,
        START_BALANCE,
    )
    .send()
    .unwrap();
    let ix = env.lock_ix_with(m, other_token, other_mint, env.default_params(u, m, 32));
    assert_code(
        env.send(ix, &[&merchant]),
        anchor(AnchorError::ConstraintHasOne),
    );

    // A depositor-owned token account of another mint, with the configured mint passed.
    let ix = env.lock_ix_with(m, other_token, env.mint, env.default_params(u, m, 34));
    assert_code(
        env.send(ix, &[&merchant]),
        anchor(AnchorError::ConstraintTokenMint),
    );

    // Locking from a token account the depositor does not own.
    let ix = env.lock_ix_with(m, env.user_token, env.mint, env.default_params(u, m, 33));
    assert_code(
        env.send(ix, &[&merchant]),
        anchor(AnchorError::ConstraintTokenOwner),
    );

    assert_eq!(env.balance(&env.user_token), START_BALANCE);
    assert_eq!(env.balance(&env.merchant_token), START_BALANCE);
}

#[test]
fn pausing_blocks_new_locks_but_not_exits() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let (admin, arbiter, outsider) = (
        env.admin.insecure_clone(),
        env.arbiter.insecure_clone(),
        env.outsider.insecure_clone(),
    );
    let (m, u) = (merchant.pubkey(), user.pubkey());
    let cancelled = env.lock(&merchant, u, m, 40);
    let released = env.lock(&merchant, u, m, 42);
    let expired = env.lock(&merchant, u, m, 43);
    let resolved_release = env.lock(&merchant, u, m, 44);
    let resolved_refund = env.lock(&merchant, u, m, 45);

    let ix = env.admin_ix(
        admin.pubkey(),
        kalea_escrow::instruction::SetPaused { paused: true }.data(),
    );
    assert_ok(env.send(ix, &[&admin]));
    let p = env.default_params(u, m, 41);
    let ix = env.lock_ix(m, p);
    assert_code(env.send(ix, &[&merchant]), escrow(EscrowError::Paused));

    // Pausing only stops new locks: every other instruction and every exit keeps working.
    let ix = env.refund_ix(Exit::Cancel, u, cancelled);
    assert_ok(env.send(ix, &[&user]));
    for order in [released, resolved_release, resolved_refund] {
        let ix = env.mark_paid_ix(u, order);
        assert_ok(env.send(ix, &[&user]));
    }
    let ix = env.settle_ix(Settle::Release, m, released);
    assert_ok(env.send(ix, &[&merchant]));
    for order in [resolved_release, resolved_refund] {
        let ix = env.dispute_ix(m, order);
        assert_ok(env.send(ix, &[&merchant]));
    }
    let ix = env.settle_ix(Settle::ResolveRelease, arbiter.pubkey(), resolved_release);
    assert_ok(env.send(ix, &[&arbiter]));
    let ix = env.refund_ix(Exit::ResolveRefund, arbiter.pubkey(), resolved_refund);
    assert_ok(env.send(ix, &[&arbiter]));
    env.advance(PAYMENT_TIMEOUT as i64);
    let ix = env.refund_ix(Exit::Expire, outsider.pubkey(), expired);
    assert_ok(env.send(ix, &[&outsider]));

    for (order, status) in [
        (cancelled, Status::Cancelled),
        (released, Status::Released),
        (expired, Status::Expired),
        (resolved_release, Status::Released),
        (resolved_refund, Status::Cancelled),
    ] {
        assert_eq!(env.order_state(&order).status, status);
    }
    assert!(env.config_state().paused);
    // Two orders paid out; the other three came back to the merchant.
    assert_eq!(env.balance(&env.merchant_token), START_BALANCE - 2 * TOTAL);
    assert_eq!(env.balance(&env.user_token), START_BALANCE + 2 * AMOUNT);

    let ix = env.admin_ix(
        admin.pubkey(),
        kalea_escrow::instruction::SetPaused { paused: false }.data(),
    );
    assert_ok(env.send(ix, &[&admin]));
    env.lock(&merchant, u, m, 41);
}

// ---------- conservation ----------

#[test]
fn funds_are_conserved_across_mixed_orders() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let (outsider, arbiter) = (env.outsider.insecure_clone(), env.arbiter.insecure_clone());
    let (m, u) = (merchant.pubkey(), user.pubkey());
    let supply = env.tracked_supply(&[]);
    assert_eq!(supply, 2 * START_BALANCE);

    let buy = env.lock(&merchant, u, m, 50);
    let sell = env.lock(&user, m, m, 51);
    let cancelled = env.lock(&merchant, u, m, 52);
    let expired = env.lock(&user, m, m, 53);
    let refunded = env.lock(&merchant, u, m, 54);
    let vaults: Vec<Address> = [buy, sell, cancelled, expired, refunded]
        .iter()
        .map(|o| env.vault_address(o))
        .collect();
    assert_eq!(env.tracked_supply(&vaults), supply);

    let ix = env.mark_paid_ix(u, buy);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.settle_ix(Settle::Release, m, buy);
    assert_ok(env.send(ix, &[&merchant]));
    let ix = env.mark_paid_ix(m, sell);
    assert_ok(env.send(ix, &[&merchant]));
    let ix = env.settle_ix(Settle::Release, u, sell);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.refund_ix(Exit::Cancel, u, cancelled);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.mark_paid_ix(u, refunded);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.dispute_ix(m, refunded);
    assert_ok(env.send(ix, &[&merchant]));
    let ix = env.refund_ix(Exit::ResolveRefund, arbiter.pubkey(), refunded);
    assert_ok(env.send(ix, &[&arbiter]));
    env.advance(PAYMENT_TIMEOUT as i64);
    let ix = env.refund_ix(Exit::Expire, outsider.pubkey(), expired);
    assert_ok(env.send(ix, &[&outsider]));

    assert_eq!(env.tracked_supply(&vaults), supply);
    // Two releases: each side received one recipient amount and paid one total.
    assert_eq!(
        env.balance(&env.merchant_token),
        START_BALANCE - TOTAL + AMOUNT
    );
    assert_eq!(env.balance(&env.user_token), START_BALANCE - TOTAL + AMOUNT);
    assert_eq!(env.balance(&env.reward_vault), 2 * REWARD);
    assert_eq!(env.balance(&env.insurance_fund), 2 * INSURANCE);
}

// ---------- signatures and account substitution ----------

/// Marks the first account (the caller) as a non-signer.
fn unsigned(mut ix: Instruction) -> Instruction {
    ix.accounts[0].is_signer = false;
    ix
}

#[test]
fn right_key_without_its_signature_is_rejected() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let (arbiter, admin) = (env.arbiter.insecure_clone(), env.admin.insecure_clone());
    let payer = env.outsider.insecure_clone();
    let not_signer = anchor(AnchorError::AccountNotSigner);
    let (m, u) = (merchant.pubkey(), user.pubkey());

    let locked = env.lock(&merchant, u, m, 90);
    let ix = unsigned(env.mark_paid_ix(u, locked));
    assert_code(env.send_as(ix, &payer), not_signer);
    let ix = unsigned(env.refund_ix(Exit::Cancel, u, locked));
    assert_code(env.send_as(ix, &payer), not_signer);
    let ix = unsigned(env.lock_ix(m, env.default_params(u, m, 91)));
    assert_code(env.send_as(ix, &payer), not_signer);

    let ix = env.mark_paid_ix(u, locked);
    assert_ok(env.send(ix, &[&user]));
    let ix = unsigned(env.settle_ix(Settle::Release, m, locked));
    assert_code(env.send_as(ix, &payer), not_signer);
    let ix = unsigned(env.dispute_ix(m, locked));
    assert_code(env.send_as(ix, &payer), not_signer);

    let disputed = disputed_order(&mut env, 92);
    let ix = unsigned(env.settle_ix(Settle::ResolveRelease, arbiter.pubkey(), disputed));
    assert_code(env.send_as(ix, &payer), not_signer);
    let ix = unsigned(env.refund_ix(Exit::ResolveRefund, arbiter.pubkey(), disputed));
    assert_code(env.send_as(ix, &payer), not_signer);

    let ix = unsigned(env.set_vaults_ix(admin.pubkey(), env.insurance_fund, env.reward_vault));
    assert_code(env.send_as(ix, &payer), not_signer);
    for data in [
        kalea_escrow::instruction::SetPaused { paused: true }.data(),
        kalea_escrow::instruction::SetRoles {
            arbiter: pk(payer.pubkey()),
        }
        .data(),
        kalea_escrow::instruction::ProposeAdmin {
            new_admin: pk(payer.pubkey()),
        }
        .data(),
    ] {
        let ix = unsigned(env.admin_ix(admin.pubkey(), data));
        assert_code(env.send_as(ix, &payer), not_signer);
    }
    // accept_admin with the proposed key, unsigned.
    let next = Keypair::new();
    let ix = env.admin_ix(
        admin.pubkey(),
        kalea_escrow::instruction::ProposeAdmin {
            new_admin: pk(next.pubkey()),
        }
        .data(),
    );
    let meta = env.send(ix, &[&admin]).expect("propose_admin");
    let proposed: Vec<AdminProposed> = events(&meta.logs);
    assert_eq!(proposed.len(), 1);
    assert_eq!(proposed[0].new_admin, pk(next.pubkey()));
    let ix = unsigned(env.admin_ix(
        next.pubkey(),
        kalea_escrow::instruction::AcceptAdmin {}.data(),
    ));
    assert_code(env.send_as(ix, &payer), not_signer);
    assert_eq!(env.config_state().admin, pk(admin.pubkey()));

    assert_eq!(env.order_state(&locked).status, Status::FiatSent);
    assert_eq!(env.order_state(&disputed).status, Status::Disputed);
}

#[test]
fn orders_and_vaults_cannot_be_swapped_or_faked() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let (m, u) = (merchant.pubkey(), user.pubkey());
    let a = env.lock(&merchant, u, m, 93);
    let b = env.lock(&merchant, u, m, 94);
    let ix = env.mark_paid_ix(u, a);
    assert_ok(env.send(ix, &[&user]));

    // Order A with order B's vault.
    let mut ix = env.settle_ix(Settle::Release, m, a);
    ix.accounts[4] = rw(env.vault_address(&b));
    assert_code_on(
        env.send(ix, &[&merchant]),
        anchor(AnchorError::ConstraintSeeds),
        "vault",
    );

    // A copy of order A's data in an account the program does not own.
    let fake = Keypair::new().pubkey();
    let mut account = env.svm.get_account(&a).unwrap();
    account.owner = system_program::ID;
    env.svm.set_account(fake, account).unwrap();
    let mut ix = env.settle_ix(Settle::Release, m, a);
    ix.accounts[3] = rw(fake);
    assert_code(
        env.send(ix, &[&merchant]),
        anchor(AnchorError::AccountOwnedByWrongProgram),
    );

    // A copy of order A's data in an account the program owns, at an address that is not
    // the order PDA. The order's own seeds constraint must reject it (the vault's seeds would
    // also fail later, so the test checks which account Anchor blamed), on release and refund.
    let fake = Keypair::new().pubkey();
    env.svm
        .set_account(fake, env.svm.get_account(&a).unwrap())
        .unwrap();
    let mut ix = env.settle_ix(Settle::Release, m, a);
    ix.accounts[3] = rw(fake);
    assert_code_on(
        env.send(ix, &[&merchant]),
        anchor(AnchorError::ConstraintSeeds),
        "order",
    );
    let mut ix = env.refund_ix(Exit::Cancel, u, a);
    ix.accounts[3] = rw(fake);
    assert_code_on(
        env.send(ix, &[&user]),
        anchor(AnchorError::ConstraintSeeds),
        "order",
    );

    assert_eq!(env.balance(&env.vault_address(&a)), TOTAL);
    assert_eq!(env.balance(&env.vault_address(&b)), TOTAL);
}

#[test]
fn release_fails_closed_when_the_vault_holds_less_than_the_locked_total() {
    // Cannot happen with a supported mint, but a short vault must stop the release instead of
    // paying a smaller split.
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let (m, u) = (merchant.pubkey(), user.pubkey());
    let order = env.lock(&merchant, u, m, 96);
    let ix = env.mark_paid_ix(u, order);
    assert_ok(env.send(ix, &[&user]));

    let vault = env.vault_address(&order);
    let mut account = env.svm.get_account(&vault).unwrap();
    let mut state = spl_token::state::Account::unpack(&account.data).unwrap();
    state.amount = TOTAL - 1;
    spl_token::state::Account::pack(state, &mut account.data).unwrap();
    env.svm.set_account(vault, account).unwrap();

    let ix = env.settle_ix(Settle::Release, m, order);
    assert_code(env.send(ix, &[&merchant]), escrow(EscrowError::Overflow));
    assert_eq!(env.order_state(&order).status, Status::FiatSent);
    assert_eq!(env.balance(&vault), TOTAL - 1);
    assert_eq!(env.balance(&env.user_token), START_BALANCE);
    assert_eq!(env.balance(&env.reward_vault), 0);
    assert_eq!(env.balance(&env.insurance_fund), 0);
}

#[test]
fn disputed_orders_only_accept_the_arbiter_or_the_depositor() {
    let mut env = Env::new();
    let (user, outsider) = (env.user.insecure_clone(), env.outsider.insecure_clone());
    let order = disputed_order(&mut env, 95);
    env.advance(PAYMENT_TIMEOUT as i64 + CONFIRMATION_TIMEOUT as i64);
    let invalid = escrow(EscrowError::InvalidState);
    let ix = env.refund_ix(Exit::Expire, outsider.pubkey(), order);
    assert_code(env.send(ix, &[&outsider]), invalid);
    let ix = env.refund_ix(Exit::Cancel, user.pubkey(), order);
    assert_code(env.send(ix, &[&user]), invalid);
    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_code(env.send(ix, &[&user]), invalid);
    assert_eq!(env.order_state(&order).status, Status::Disputed);
}

#[test]
fn mark_paid_works_until_the_last_second_before_the_deadline() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 96);
    env.advance(PAYMENT_TIMEOUT as i64 - 1);
    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_ok(env.send(ix, &[&user]));
    assert_eq!(env.order_state(&order).status, Status::FiatSent);
}

/// The vault and the fund are fixed at lock, so the admin cannot redirect the payouts of an open order.
#[test]
fn set_vaults_does_not_change_orders_already_open() {
    let mut env = Env::new();
    let (merchant, user, admin) = (
        env.merchant.insecure_clone(),
        env.user.insecure_clone(),
        env.admin.insecure_clone(),
    );
    let order = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 97);
    let new_reward = env.new_token_account(&Keypair::new().pubkey());
    let new_insurance = env.new_token_account(&Keypair::new().pubkey());
    let ix = env.set_vaults_ix(admin.pubkey(), new_reward, new_insurance);
    assert_ok(env.send(ix, &[&admin]));

    let ix = env.mark_paid_ix(user.pubkey(), order);
    assert_ok(env.send(ix, &[&user]));
    let ix = env.settle_ix_with(
        Settle::Release,
        merchant.pubkey(),
        order,
        env.user_token,
        new_reward,
        new_insurance,
    );
    assert_code(env.send(ix, &[&merchant]), escrow(EscrowError::NotAllowed));
    let ix = env.settle_ix(Settle::Release, merchant.pubkey(), order);
    assert_ok(env.send(ix, &[&merchant]));
    assert_eq!(env.balance(&env.reward_vault), REWARD);
    assert_eq!(env.balance(&env.insurance_fund), INSURANCE);
    assert_eq!(env.balance(&new_reward), 0);
    assert_eq!(env.balance(&new_insurance), 0);
}

// ---------- deferred payouts ----------

/// Releases a disputed order, by the depositor or by the arbiter.
fn settle(env: &mut Env, kind: Settle, order: Address) -> TransactionResult {
    let caller = match kind {
        Settle::Release => env.merchant.insecure_clone(),
        Settle::ResolveRelease => env.arbiter.insecure_clone(),
    };
    let ix = env.settle_ix(kind, caller.pubkey(), order);
    env.send(ix, &[&caller])
}

#[test]
fn a_payout_account_that_cannot_receive_does_not_block_the_recipient() {
    for kind in [Settle::Release, Settle::ResolveRelease] {
        for (reward_ok, insurance_ok) in [(false, true), (true, false), (false, false)] {
            for frozen in [true, false] {
                let mut env = Env::new();
                let (reward_vault, insurance_fund) = (env.reward_vault, env.insurance_fund);
                let order = disputed_order(&mut env, 110);
                for (account, ok) in [(reward_vault, reward_ok), (insurance_fund, insurance_ok)] {
                    match (ok, frozen) {
                        (true, _) => {}
                        (false, true) => env.set_frozen(&account, true),
                        (false, false) => env.close_token_account(&account),
                    }
                }
                assert_ok(settle(&mut env, kind, order));

                assert_eq!(env.order_state(&order).status, Status::Released);
                assert_eq!(env.balance(&env.user_token), START_BALANCE + AMOUNT);
                let mut owed = 0;
                for (account, ok, amount) in [
                    (reward_vault, reward_ok, REWARD),
                    (insurance_fund, insurance_ok, INSURANCE),
                ] {
                    if ok {
                        assert_eq!(env.balance(&account), amount);
                    } else {
                        owed += amount;
                        if frozen {
                            assert_eq!(env.balance(&account), 0);
                        }
                    }
                }
                // What was not paid stays in the vault of the order.
                assert_eq!(env.balance(&env.vault_address(&order)), owed);
            }
        }
    }
}

#[test]
fn deferred_payouts_are_recorded_and_paid_once_by_anyone() {
    let mut env = Env::new();
    let outsider = env.outsider.insecure_clone();
    let (reward_vault, insurance_fund) = (env.reward_vault, env.insurance_fund);
    let merchant = env.merchant.pubkey();
    let order = disputed_order(&mut env, 112);
    let vault = env.vault_address(&order);
    let rent = env.lamports(&vault);
    env.set_frozen(&reward_vault, true);
    env.set_frozen(&insurance_fund, true);

    let meta = settle(&mut env, Settle::ResolveRelease, order).expect("release");
    let deferred: Vec<PayoutDeferred> = events(&meta.logs);
    let seen: Vec<_> = deferred
        .iter()
        .map(|e| (e.order, e.kind, e.destination, e.amount))
        .collect();
    let (o, r, i) = (pk(order), pk(reward_vault), pk(insurance_fund));
    assert_eq!(
        seen,
        [
            (o, PayoutKind::Reward, r, REWARD),
            (o, PayoutKind::Insurance, i, INSURANCE)
        ]
    );
    let released: Vec<OrderReleased> = events(&meta.logs);
    assert_eq!(released.len(), 1);
    let state = env.order_state(&order);
    assert_eq!(
        (state.reward_owed, state.insurance_owed),
        (REWARD, INSURANCE)
    );

    // Still frozen: the retry fails and the part stays owed.
    let retry_reward = env.retry_ix(PayoutKind::Reward, order, reward_vault);
    assert_code(env.send_as(retry_reward.clone(), &outsider), 17);
    assert_eq!(env.order_state(&order).reward_owed, REWARD);

    env.set_frozen(&reward_vault, false);
    let before = env.lamports(&merchant);
    let meta = env
        .send_as(retry_reward.clone(), &outsider)
        .expect("retry the reward");
    let retried: Vec<PayoutRetried> = events(&meta.logs);
    assert_eq!(retried.len(), 1);
    assert_eq!(
        (
            retried[0].order,
            retried[0].kind,
            retried[0].destination,
            retried[0].amount
        ),
        (o, PayoutKind::Reward, r, REWARD)
    );
    assert_eq!(env.balance(&reward_vault), REWARD);
    // The insurance is still in the vault, so it stays open.
    assert_eq!(env.balance(&vault), INSURANCE);
    assert_eq!(env.lamports(&merchant), before);
    assert_code(
        env.send_as(retry_reward.clone(), &outsider),
        escrow(EscrowError::NoDeferredPayout),
    );

    env.set_frozen(&insurance_fund, false);
    let ix = env.retry_ix(PayoutKind::Insurance, order, insurance_fund);
    assert_ok(env.send_as(ix, &outsider));
    assert_eq!(env.balance(&insurance_fund), INSURANCE);
    // The last payment closes the vault and returns its rent to the depositor.
    assert_eq!(env.lamports(&vault), 0);
    assert_eq!(env.lamports(&merchant), before + rent);
    let state = env.order_state(&order);
    assert_eq!((state.reward_owed, state.insurance_owed), (0, 0));
    assert_eq!(state.status, Status::Released);

    // Even with a funded vault back at that address, nothing is paid twice.
    env.revive_vault(&order);
    assert_code(
        env.send_as(retry_reward, &outsider),
        escrow(EscrowError::NoDeferredPayout),
    );
}

#[test]
fn a_deferred_payout_only_reaches_the_account_fixed_at_lock() {
    let mut env = Env::new();
    let (admin, outsider) = (env.admin.insecure_clone(), env.outsider.insecure_clone());
    let (reward_vault, insurance_fund) = (env.reward_vault, env.insurance_fund);
    let order = disputed_order(&mut env, 113);
    env.set_frozen(&reward_vault, true);
    assert_ok(settle(&mut env, Settle::Release, order));

    // The admin moves the config to other accounts, and the old vault can receive again.
    let new_reward = env.new_token_account(&admin.pubkey());
    let new_insurance = env.new_token_account(&admin.pubkey());
    let ix = env.set_vaults_ix(admin.pubkey(), new_reward, new_insurance);
    assert_ok(env.send(ix, &[&admin]));
    env.set_frozen(&reward_vault, false);

    let not_allowed = escrow(EscrowError::NotAllowed);
    for destination in [new_reward, insurance_fund, env.merchant_token] {
        let ix = env.retry_ix(PayoutKind::Reward, order, destination);
        assert_code(env.send_as(ix, &outsider), not_allowed);
    }
    // The rent of the vault only goes to the depositor.
    let mut ix = env.retry_ix(PayoutKind::Reward, order, reward_vault);
    ix.accounts[3] = rw(outsider.pubkey());
    assert_code(env.send_as(ix, &outsider), not_allowed);
    // The insurance of this order was paid at the release.
    let ix = env.retry_ix(PayoutKind::Insurance, order, insurance_fund);
    assert_code(
        env.send_as(ix, &outsider),
        escrow(EscrowError::NoDeferredPayout),
    );

    let ix = env.retry_ix(PayoutKind::Reward, order, reward_vault);
    assert_ok(env.send_as(ix, &outsider));
    assert_eq!(env.balance(&reward_vault), REWARD);
    assert_eq!(env.balance(&new_reward), 0);
}

#[test]
fn retry_payout_rejects_orders_that_are_not_released() {
    let mut env = Env::new();
    let (merchant, user) = (env.merchant.insecure_clone(), env.user.insecure_clone());
    let outsider = env.outsider.insecure_clone();
    let locked = env.lock(&merchant, user.pubkey(), merchant.pubkey(), 114);
    let disputed = disputed_order(&mut env, 115);
    for order in [locked, disputed] {
        for (kind, to) in [
            (PayoutKind::Reward, env.reward_vault),
            (PayoutKind::Insurance, env.insurance_fund),
        ] {
            let ix = env.retry_ix(kind, order, to);
            assert_code(
                env.send_as(ix, &outsider),
                escrow(EscrowError::NoDeferredPayout),
            );
        }
        assert_eq!(env.balance(&env.vault_address(&order)), TOTAL);
    }
}

#[test]
fn tokens_donated_to_a_vault_do_not_block_deferred_payouts() {
    let mut env = Env::new();
    let (admin, outsider) = (env.admin.insecure_clone(), env.outsider.insecure_clone());
    let (reward_vault, insurance_fund) = (env.reward_vault, env.insurance_fund);
    let order = disputed_order(&mut env, 116);
    let vault = env.vault_address(&order);
    let (early, late) = (3 * UNIT, 2 * UNIT);
    let donate = |env: &mut Env, amount: u64| {
        MintTo::new(&mut env.svm, &admin, &env.mint, &vault, amount)
            .send()
            .unwrap();
    };
    donate(&mut env, early);
    env.set_frozen(&reward_vault, true);
    env.set_frozen(&insurance_fund, true);
    assert_ok(settle(&mut env, Settle::Release, order));
    // As when the fund can receive, the excess at the release belongs to it.
    assert_eq!(env.order_state(&order).insurance_owed, INSURANCE + early);

    donate(&mut env, late);
    env.set_frozen(&reward_vault, false);
    env.set_frozen(&insurance_fund, false);
    let ix = env.retry_ix(PayoutKind::Insurance, order, insurance_fund);
    assert_ok(env.send_as(ix, &outsider));
    assert_eq!(env.balance(&insurance_fund), INSURANCE + early);
    // The last payment takes what is left, so the vault can close.
    let ix = env.retry_ix(PayoutKind::Reward, order, reward_vault);
    assert_ok(env.send_as(ix, &outsider));
    assert_eq!(env.balance(&reward_vault), REWARD + late);
    assert_eq!(env.lamports(&vault), 0);
}

#[test]
fn a_payout_account_that_is_not_a_usable_token_account_is_deferred() {
    for shape in 0..5 {
        for kind in [Settle::Release, Settle::ResolveRelease] {
            let mut env = Env::new();
            let outsider = env.outsider.insecure_clone();
            let rv = env.reward_vault;
            let order = disputed_order(&mut env, 201);
            let good = env.svm.get_account(&rv).unwrap();
            let mut bad = good.clone();
            match shape {
                // Not initialized.
                0 => bad.data = vec![0; 165],
                // Of another mint.
                1 => bad.data[..32].copy_from_slice(Address::new_from_array([9; 32]).as_ref()),
                2 => bad.owner = system_program::ID,
                3 => bad = env.svm.get_account(&env.mint).unwrap(),
                // The size of a multisig.
                _ => bad.data = vec![1; 355],
            }
            env.svm.set_account(rv, bad).unwrap();
            assert_ok(settle(&mut env, kind, order));
            assert_eq!(env.order_state(&order).reward_owed, REWARD);
            assert_eq!(env.balance(&env.user_token), START_BALANCE + AMOUNT);
            let ix = env.retry_ix(PayoutKind::Reward, order, rv);
            assert!(env.send_as(ix, &outsider).is_err());
            env.svm.set_account(rv, good).unwrap();
            let ix = env.retry_ix(PayoutKind::Reward, order, rv);
            assert_ok(env.send_as(ix, &outsider));
            assert_eq!(env.balance(&rv), REWARD);
        }
    }
}

#[test]
fn a_frozen_recipient_blocks_the_release_but_not_the_refund() {
    let mut env = Env::new();
    let arbiter = env.arbiter.insecure_clone();
    let order = disputed_order(&mut env, 111);
    let user_token = env.user_token;
    env.set_frozen(&user_token, true);
    for kind in [Settle::Release, Settle::ResolveRelease] {
        // SPL Token error 17: the account is frozen.
        assert_code(settle(&mut env, kind, order), 17);
    }
    assert_eq!(env.order_state(&order).status, Status::Disputed);
    assert_eq!(env.balance(&env.vault_address(&order)), TOTAL);

    let ix = env.refund_ix(Exit::ResolveRefund, arbiter.pubkey(), order);
    assert_ok(env.send(ix, &[&arbiter]));
    assert_eq!(env.order_state(&order).status, Status::Cancelled);
    assert_eq!(env.balance(&env.merchant_token), START_BALANCE);
}

#[path = "lifecycle/vectors.rs"]
mod vectors;
