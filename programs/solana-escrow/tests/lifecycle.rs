//! LiteSVM lifecycle tests for the Solana escrow program.
//!
//! The program is loaded from the SBF artifact so the tests exercise the same binary shape as
//! devnet. Build the artifact first:
//!
//! ```sh
//! cd programs/solana-escrow && cargo build-sbf
//! cargo test
//! ```

use anchor_lang::{AccountDeserialize, InstructionData};
use kalea_escrow::{Config, LockParams, Order, Status};
use litesvm::LiteSVM;
use litesvm_token::{spl_token::state::Account as TokenAccount, CreateAccount, CreateMint, MintTo};
use solana_address::Address;
use solana_clock::Clock;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_program_pack::Pack;
use solana_signer::Signer;
use solana_system_interface::program as system_program;
use solana_transaction::Transaction;
use std::str::FromStr;

const UNIT: u64 = 1_000_000; // USDC has 6 decimals on devnet
const PAYMENT_TIMEOUT: u64 = 60;
const CONFIRMATION_TIMEOUT: u64 = 600;
const BPF_LOADER_UPGRADEABLE: &str = "BPFLoaderUpgradeab1e11111111111111111111111";

fn program_id() -> Address {
    Address::new_from_array(kalea_escrow::ID.to_bytes())
}

fn pubkey(address: Address) -> anchor_lang::prelude::Pubkey {
    anchor_lang::prelude::Pubkey::new_from_array(address.to_bytes())
}

fn send(
    svm: &mut LiteSVM,
    payer: &Keypair,
    instruction: Instruction,
    signers: &[&Keypair],
) -> Result<(), String> {
    let message = Message::new(&[instruction], Some(&payer.pubkey()));
    let transaction = Transaction::new(signers, message, svm.latest_blockhash());
    svm.send_transaction(transaction)
        .map(|_| ())
        .map_err(|e| format!("{e:?}"))
}

fn account_meta(pubkey: Address, is_signer: bool, is_writable: bool) -> AccountMeta {
    AccountMeta {
        pubkey,
        is_signer,
        is_writable,
    }
}

fn readonly(pubkey: Address) -> AccountMeta {
    account_meta(pubkey, false, false)
}

fn writable(pubkey: Address) -> AccountMeta {
    account_meta(pubkey, false, true)
}

fn signer(pubkey: Address) -> AccountMeta {
    account_meta(pubkey, true, false)
}

fn token_balance(svm: &LiteSVM, address: &Address) -> u64 {
    let account = svm.get_account(address).expect("token account exists");
    TokenAccount::unpack(&account.data)
        .expect("valid token account")
        .amount
}

fn read_config(svm: &LiteSVM, address: &Address) -> Config {
    let account = svm.get_account(address).expect("config exists");
    Config::try_deserialize(&mut &account.data[..]).expect("valid config")
}

fn read_order(svm: &LiteSVM, address: &Address) -> Order {
    let account = svm.get_account(address).expect("order exists");
    Order::try_deserialize(&mut &account.data[..]).expect("valid order")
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
    operator: Keypair,
    merchant: Keypair,
    user: Keypair,
    merchant_token: Address,
    user_token: Address,
}

impl Env {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        let program_id = program_id();
        svm.add_program(
            program_id,
            include_bytes!("../target/deploy/kalea_escrow.so"),
        )
        .expect("program artifact loads");
        let loader = Address::from_str(BPF_LOADER_UPGRADEABLE).expect("loader address");
        let (program_data, _) = Address::find_program_address(&[program_id.as_ref()], &loader);

        let admin = Keypair::new();
        let arbiter = Keypair::new();
        let operator = Keypair::new();
        let merchant = Keypair::new();
        let user = Keypair::new();
        for key in [&admin, &arbiter, &operator, &merchant, &user] {
            svm.airdrop(&key.pubkey(), 100_000_000_000)
                .expect("airdrop");
        }

        // `add_program` creates the ProgramData account with no upgrade authority. The program's
        // `initialize` instruction requires the upgrade authority to be the admin.
        let mut program_data_account = svm
            .get_account(&program_data)
            .expect("program data account exists");
        program_data_account.data[12] = 1; // Option::Some
        program_data_account.data[13..45].copy_from_slice(admin.pubkey().as_ref());
        svm.set_account(program_data, program_data_account)
            .expect("program data is writable");

        let mint = CreateMint::new(&mut svm, &admin)
            .decimals(6)
            .send()
            .expect("mint");
        let reward_vault = CreateAccount::new(&mut svm, &admin, &mint)
            .owner(&admin.pubkey())
            .send()
            .expect("reward vault");
        let insurance_fund = CreateAccount::new(&mut svm, &admin, &mint)
            .owner(&admin.pubkey())
            .send()
            .expect("insurance fund");
        let merchant_token = CreateAccount::new(&mut svm, &admin, &mint)
            .owner(&merchant.pubkey())
            .send()
            .expect("merchant token");
        let user_token = CreateAccount::new(&mut svm, &admin, &mint)
            .owner(&user.pubkey())
            .send()
            .expect("user token");
        MintTo::new(&mut svm, &admin, &mint, &merchant_token, 1_000 * UNIT)
            .send()
            .expect("mint merchant USDC");
        MintTo::new(&mut svm, &admin, &mint, &user_token, 1_000 * UNIT)
            .send()
            .expect("mint user USDC");

        let config = Address::find_program_address(&[b"config"], &program_id).0;
        let initialize = Instruction {
            program_id,
            accounts: vec![
                writable(admin.pubkey()), // payer and upgrade authority
                writable(config),
                readonly(mint),
                readonly(reward_vault),
                readonly(insurance_fund),
                readonly(program_id),
                readonly(program_data),
                readonly(system_program::ID),
            ],
            data: kalea_escrow::instruction::Initialize {
                arbiter: pubkey(arbiter.pubkey()),
                operator: pubkey(operator.pubkey()),
            }
            .data(),
        };
        send(&mut svm, &admin, initialize, &[&admin]).expect("initialize");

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
            operator,
            merchant,
            user,
            merchant_token,
            user_token,
        }
    }

    fn order_address(&self, depositor: &Address, external_ref: [u8; 32]) -> Address {
        Address::find_program_address(
            &[b"order", depositor.as_ref(), external_ref.as_ref()],
            &self.program_id,
        )
        .0
    }

    fn vault_address(&self, order: &Address) -> Address {
        Address::find_program_address(&[b"vault", order.as_ref()], &self.program_id).0
    }

    fn lock_instruction(
        &self,
        depositor: Address,
        recipient: Address,
        merchant: Address,
        external_ref: u8,
    ) -> Instruction {
        let order = self.order_address(&depositor, [external_ref; 32]);
        let vault = self.vault_address(&order);
        let depositor_token = self.token_for(&depositor);
        let p = LockParams {
            recipient: pubkey(recipient),
            merchant: pubkey(merchant),
            recipient_amount: 100 * UNIT,
            reward: 15 * UNIT / 10,
            insurance: UNIT / 10,
            payment_timeout: PAYMENT_TIMEOUT,
            confirmation_timeout: CONFIRMATION_TIMEOUT,
            external_ref: [external_ref; 32],
        };
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                signer(depositor),
                readonly(self.config),
                readonly(self.mint),
                writable(order),
                writable(vault),
                writable(depositor_token),
                readonly(litesvm_token::TOKEN_ID),
                readonly(system_program::ID),
            ],
            data: kalea_escrow::instruction::Lock { p }.data(),
        }
    }

    fn token_for(&self, owner: &Address) -> Address {
        if owner == &self.merchant.pubkey() {
            self.merchant_token
        } else {
            self.user_token
        }
    }

    fn mark_paid_instruction(
        &self,
        recipient: &Keypair,
        order: Address,
        evidence: u8,
    ) -> Instruction {
        Instruction {
            program_id: self.program_id,
            accounts: vec![signer(recipient.pubkey()), writable(order)],
            data: kalea_escrow::instruction::MarkPaid {
                evidence: [evidence; 32],
            }
            .data(),
        }
    }

    fn release_instruction(
        &self,
        caller: &Keypair,
        order: Address,
        recipient_token: Address,
    ) -> Instruction {
        let vault = self.vault_address(&order);
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                signer(caller.pubkey()),
                readonly(self.config),
                readonly(self.mint),
                writable(order),
                writable(vault),
                writable(self.order_depositor(&order)),
                writable(recipient_token),
                writable(self.reward_vault),
                writable(self.insurance_fund),
                readonly(litesvm_token::TOKEN_ID),
            ],
            data: kalea_escrow::instruction::Release {}.data(),
        }
    }

    fn resolve_release_instruction(
        &self,
        arbiter: &Keypair,
        order: Address,
        recipient_token: Address,
    ) -> Instruction {
        let vault = self.vault_address(&order);
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                signer(arbiter.pubkey()),
                readonly(self.config),
                readonly(self.mint),
                writable(order),
                writable(vault),
                writable(self.order_depositor(&order)),
                writable(recipient_token),
                writable(self.reward_vault),
                writable(self.insurance_fund),
                readonly(litesvm_token::TOKEN_ID),
            ],
            data: kalea_escrow::instruction::ResolveRelease {}.data(),
        }
    }

    fn refund_instruction(
        &self,
        caller: &Keypair,
        order: Address,
        kind: RefundKind,
    ) -> Instruction {
        let vault = self.vault_address(&order);
        let depositor = self.order_depositor(&order);
        let depositor_token = self.token_for(&depositor);
        let data = match kind {
            RefundKind::Cancel => kalea_escrow::instruction::Cancel {}.data(),
            RefundKind::Expire => kalea_escrow::instruction::Expire {}.data(),
            RefundKind::ResolveRefund => kalea_escrow::instruction::ResolveRefund {}.data(),
        };
        Instruction {
            program_id: self.program_id,
            accounts: vec![
                signer(caller.pubkey()),
                readonly(self.config),
                readonly(self.mint),
                writable(order),
                writable(vault),
                writable(depositor),
                writable(depositor_token),
                readonly(litesvm_token::TOKEN_ID),
            ],
            data,
        }
    }

    fn order_depositor(&self, order: &Address) -> Address {
        read_order(&self.svm, order).depositor
    }

    fn advance_clock(&mut self, seconds: i64) {
        let mut clock = self.svm.get_sysvar::<Clock>();
        clock.unix_timestamp += seconds;
        self.svm.set_sysvar(&clock);
        self.svm.expire_blockhash();
    }
}

#[derive(Clone, Copy)]
enum RefundKind {
    Cancel,
    Expire,
    ResolveRefund,
}

#[test]
fn initialize_stores_roles_and_mint() {
    let env = Env::new();
    let config = read_config(&env.svm, &env.config);
    assert_eq!(config.admin, pubkey(env.admin.pubkey()));
    assert_eq!(config.arbiter, pubkey(env.arbiter.pubkey()));
    assert_eq!(config.operator, pubkey(env.operator.pubkey()));
    assert_eq!(config.mint, pubkey(env.mint));
    assert!(!config.paused);
    assert_eq!(config.reward_vault, pubkey(env.reward_vault));
    assert_eq!(config.insurance_fund, pubkey(env.insurance_fund));
    assert!(env.svm.get_account(&env.program_data).is_some());
}

#[test]
fn buy_full_flow_releases_recipient_reward_and_insurance() {
    let mut env = Env::new();
    let depositor = env.merchant.pubkey();
    let recipient = env.user.pubkey();
    let order = env.order_address(&depositor, [1; 32]);
    let vault = env.vault_address(&order);
    let merchant_before = token_balance(&env.svm, &env.merchant_token);

    let lock = env.lock_instruction(depositor, recipient, depositor, 1);
    send(&mut env.svm, &env.merchant, lock, &[&env.merchant]).expect("lock");
    assert_eq!(read_order(&env.svm, &order).status, Status::EscrowLocked);
    assert_eq!(
        token_balance(&env.svm, &env.merchant_token),
        merchant_before - 101_600_000
    );
    assert_eq!(token_balance(&env.svm, &vault), 101_600_000);

    // Only the recipient can mark the fiat as sent.
    let wrong = env.mark_paid_instruction(&env.merchant, order, 7);
    assert!(send(&mut env.svm, &env.merchant, wrong, &[&env.merchant]).is_err());
    let mark = env.mark_paid_instruction(&env.user, order, 7);
    send(&mut env.svm, &env.user, mark, &[&env.user]).expect("mark paid");
    assert_eq!(read_order(&env.svm, &order).status, Status::FiatSent);
    assert_eq!(read_order(&env.svm, &order).evidence, [7; 32]);

    // Only the depositor can release.
    let wrong = env.release_instruction(&env.user, order, env.user_token);
    assert!(send(&mut env.svm, &env.user, wrong, &[&env.user]).is_err());

    let release = env.release_instruction(&env.merchant, order, env.user_token);
    send(&mut env.svm, &env.merchant, release, &[&env.merchant]).expect("release");
    assert_eq!(read_order(&env.svm, &order).status, Status::Released);
    assert_eq!(token_balance(&env.svm, &env.user_token), 1_100 * UNIT);
    assert_eq!(token_balance(&env.svm, &env.reward_vault), 15 * UNIT / 10);
    assert_eq!(token_balance(&env.svm, &env.insurance_fund), UNIT / 10);
    assert!(env.svm.get_account(&vault).is_none());

    env.svm.expire_blockhash();
    let released_again = env.release_instruction(&env.merchant, order, env.user_token);
    assert!(send(
        &mut env.svm,
        &env.merchant,
        released_again,
        &[&env.merchant]
    )
    .is_err());
}

#[test]
fn sell_full_flow_pays_the_merchant() {
    let mut env = Env::new();
    let depositor = env.user.pubkey();
    let recipient = env.merchant.pubkey();
    let order = env.order_address(&depositor, [11; 32]);
    let vault = env.vault_address(&order);
    let depositor_before = token_balance(&env.svm, &env.user_token);

    let lock = env.lock_instruction(depositor, recipient, recipient, 11);
    send(&mut env.svm, &env.user, lock, &[&env.user]).expect("lock");
    assert_eq!(
        token_balance(&env.svm, &env.user_token),
        depositor_before - 101_600_000
    );

    let mark = env.mark_paid_instruction(&env.merchant, order, 3);
    send(&mut env.svm, &env.merchant, mark, &[&env.merchant]).expect("mark paid");
    let release = env.release_instruction(&env.user, order, env.merchant_token);
    send(&mut env.svm, &env.user, release, &[&env.user]).expect("release");

    assert_eq!(read_order(&env.svm, &order).status, Status::Released);
    assert_eq!(token_balance(&env.svm, &env.merchant_token), 1_100 * UNIT);
    assert_eq!(token_balance(&env.svm, &env.reward_vault), 15 * UNIT / 10);
    assert_eq!(token_balance(&env.svm, &env.insurance_fund), UNIT / 10);
    assert!(env.svm.get_account(&vault).is_none());
}

#[test]
fn cancel_refunds_before_fiat_and_cannot_run_after_payment() {
    let mut env = Env::new();
    let depositor = env.merchant.pubkey();
    let recipient = env.user.pubkey();
    let order = env.order_address(&depositor, [2; 32]);
    let vault = env.vault_address(&order);
    let lock = env.lock_instruction(depositor, recipient, depositor, 2);
    send(&mut env.svm, &env.merchant, lock, &[&env.merchant]).expect("lock");

    // The depositor cannot cancel its own escrow.
    let wrong = env.refund_instruction(&env.merchant, order, RefundKind::Cancel);
    assert!(send(&mut env.svm, &env.merchant, wrong, &[&env.merchant]).is_err());

    let before = token_balance(&env.svm, &env.merchant_token);
    let cancel = env.refund_instruction(&env.user, order, RefundKind::Cancel);
    send(&mut env.svm, &env.user, cancel, &[&env.user]).expect("cancel");
    assert_eq!(read_order(&env.svm, &order).status, Status::Cancelled);
    assert_eq!(
        token_balance(&env.svm, &env.merchant_token),
        before + 101_600_000
    );
    assert!(env.svm.get_account(&vault).is_none());

    let next = env.order_address(&depositor, [3; 32]);
    let lock = env.lock_instruction(depositor, recipient, depositor, 3);
    send(&mut env.svm, &env.merchant, lock, &[&env.merchant]).expect("second lock");
    let mark = env.mark_paid_instruction(&env.user, next, 9);
    send(&mut env.svm, &env.user, mark, &[&env.user]).expect("mark paid");
    let late = env.refund_instruction(&env.user, next, RefundKind::Cancel);
    assert!(send(&mut env.svm, &env.user, late, &[&env.user]).is_err());
}

#[test]
fn expire_needs_the_payment_timeout_and_refunds_the_depositor() {
    let mut env = Env::new();
    let depositor = env.merchant.pubkey();
    let recipient = env.user.pubkey();
    let order = env.order_address(&depositor, [4; 32]);
    let lock = env.lock_instruction(depositor, recipient, depositor, 4);
    send(&mut env.svm, &env.merchant, lock, &[&env.merchant]).expect("lock");

    let early = env.refund_instruction(&env.admin, order, RefundKind::Expire);
    assert!(send(&mut env.svm, &env.admin, early, &[&env.admin]).is_err());

    env.advance_clock(PAYMENT_TIMEOUT as i64);
    let late_mark = env.mark_paid_instruction(&env.user, order, 4);
    assert!(send(&mut env.svm, &env.user, late_mark, &[&env.user]).is_err());
    let before = token_balance(&env.svm, &env.merchant_token);
    let expire = env.refund_instruction(&env.admin, order, RefundKind::Expire);
    send(&mut env.svm, &env.admin, expire, &[&env.admin]).expect("expire");
    assert_eq!(read_order(&env.svm, &order).status, Status::Expired);
    assert_eq!(
        token_balance(&env.svm, &env.merchant_token),
        before + 101_600_000
    );
}

#[test]
fn confirmation_timeout_lets_anyone_open_a_dispute() {
    let mut env = Env::new();
    let depositor = env.merchant.pubkey();
    let recipient = env.user.pubkey();
    let order = env.order_address(&depositor, [13; 32]);
    let lock = env.lock_instruction(depositor, recipient, depositor, 13);
    send(&mut env.svm, &env.merchant, lock, &[&env.merchant]).expect("lock");
    let mark = env.mark_paid_instruction(&env.user, order, 5);
    send(&mut env.svm, &env.user, mark, &[&env.user]).expect("mark paid");

    let early = Instruction {
        program_id: env.program_id,
        accounts: vec![signer(env.admin.pubkey()), writable(order)],
        data: kalea_escrow::instruction::Dispute {}.data(),
    };
    assert!(send(&mut env.svm, &env.admin, early, &[&env.admin]).is_err());

    env.advance_clock(CONFIRMATION_TIMEOUT as i64);
    let late = Instruction {
        program_id: env.program_id,
        accounts: vec![signer(env.admin.pubkey()), writable(order)],
        data: kalea_escrow::instruction::Dispute {}.data(),
    };
    send(&mut env.svm, &env.admin, late, &[&env.admin]).expect("timeout dispute");
    assert_eq!(read_order(&env.svm, &order).status, Status::Disputed);
}

#[test]
fn disputes_resolve_to_release_or_refund_through_the_arbiter() {
    let mut env = Env::new();
    let depositor = env.merchant.pubkey();
    let recipient = env.user.pubkey();

    let order = env.order_address(&depositor, [5; 32]);
    let lock = env.lock_instruction(depositor, recipient, depositor, 5);
    send(&mut env.svm, &env.merchant, lock, &[&env.merchant]).expect("lock");
    let mark = env.mark_paid_instruction(&env.user, order, 1);
    send(&mut env.svm, &env.user, mark, &[&env.user]).expect("mark paid");
    let dispute = Instruction {
        program_id: env.program_id,
        accounts: vec![signer(env.user.pubkey()), writable(order)],
        data: kalea_escrow::instruction::Dispute {}.data(),
    };
    send(&mut env.svm, &env.user, dispute, &[&env.user]).expect("dispute");
    assert_eq!(read_order(&env.svm, &order).status, Status::Disputed);

    let resolve_refund = env.refund_instruction(&env.arbiter, order, RefundKind::ResolveRefund);
    let before = token_balance(&env.svm, &env.merchant_token);
    send(&mut env.svm, &env.arbiter, resolve_refund, &[&env.arbiter]).expect("resolve refund");
    assert_eq!(read_order(&env.svm, &order).status, Status::Cancelled);
    assert_eq!(
        token_balance(&env.svm, &env.merchant_token),
        before + 101_600_000
    );

    let order = env.order_address(&depositor, [6; 32]);
    let lock = env.lock_instruction(depositor, recipient, depositor, 6);
    send(&mut env.svm, &env.merchant, lock, &[&env.merchant]).expect("lock");
    let mark = env.mark_paid_instruction(&env.user, order, 2);
    send(&mut env.svm, &env.user, mark, &[&env.user]).expect("mark paid");
    let dispute = Instruction {
        program_id: env.program_id,
        accounts: vec![signer(env.user.pubkey()), writable(order)],
        data: kalea_escrow::instruction::Dispute {}.data(),
    };
    send(&mut env.svm, &env.user, dispute, &[&env.user]).expect("dispute");

    let wrong = env.release_instruction(&env.arbiter, order, env.user_token);
    assert!(send(&mut env.svm, &env.arbiter, wrong, &[&env.arbiter]).is_err());

    let before = token_balance(&env.svm, &env.user_token);
    let resolve_release = env.resolve_release_instruction(&env.arbiter, order, env.user_token);
    send(&mut env.svm, &env.arbiter, resolve_release, &[&env.arbiter]).expect("resolve release");
    assert_eq!(read_order(&env.svm, &order).status, Status::Released);
    assert_eq!(
        token_balance(&env.svm, &env.user_token),
        before + 100 * UNIT
    );
    assert_eq!(token_balance(&env.svm, &env.reward_vault), 15 * UNIT / 10);
}

#[test]
fn pausing_blocks_new_locks_only() {
    let mut env = Env::new();
    let depositor = env.merchant.pubkey();
    let recipient = env.user.pubkey();

    let order = env.order_address(&depositor, [7; 32]);
    let lock = env.lock_instruction(depositor, recipient, depositor, 7);
    send(&mut env.svm, &env.merchant, lock, &[&env.merchant]).expect("lock");

    let wrong_pause = Instruction {
        program_id: env.program_id,
        accounts: vec![signer(env.user.pubkey()), writable(env.config)],
        data: kalea_escrow::instruction::SetPaused { paused: true }.data(),
    };
    assert!(send(&mut env.svm, &env.user, wrong_pause, &[&env.user]).is_err());

    let pause = Instruction {
        program_id: env.program_id,
        accounts: vec![signer(env.admin.pubkey()), writable(env.config)],
        data: kalea_escrow::instruction::SetPaused { paused: true }.data(),
    };
    send(&mut env.svm, &env.admin, pause, &[&env.admin]).expect("pause");

    let lock = env.lock_instruction(depositor, recipient, depositor, 8);
    assert!(send(&mut env.svm, &env.merchant, lock, &[&env.merchant]).is_err());

    // Exit paths still work while paused.
    let cancel = env.refund_instruction(&env.user, order, RefundKind::Cancel);
    send(&mut env.svm, &env.user, cancel, &[&env.user]).expect("cancel while paused");
    assert_eq!(read_order(&env.svm, &order).status, Status::Cancelled);

    let unpause = Instruction {
        program_id: env.program_id,
        accounts: vec![signer(env.admin.pubkey()), writable(env.config)],
        data: kalea_escrow::instruction::SetPaused { paused: false }.data(),
    };
    send(&mut env.svm, &env.admin, unpause, &[&env.admin]).expect("unpause");
    let lock = env.lock_instruction(depositor, recipient, depositor, 9);
    send(&mut env.svm, &env.merchant, lock, &[&env.merchant]).expect("lock after unpause");
}

#[test]
fn duplicate_external_ref_is_rejected() {
    let mut env = Env::new();
    let depositor = env.merchant.pubkey();
    let recipient = env.user.pubkey();
    let order = env.order_address(&depositor, [12; 32]);
    let lock = env.lock_instruction(depositor, recipient, depositor, 12);
    send(&mut env.svm, &env.merchant, lock, &[&env.merchant]).expect("first lock");
    let balance = token_balance(&env.svm, &env.merchant_token);

    env.svm.expire_blockhash();
    let duplicate = env.lock_instruction(depositor, recipient, depositor, 12);
    assert!(send(&mut env.svm, &env.merchant, duplicate, &[&env.merchant]).is_err());
    assert_eq!(read_order(&env.svm, &order).status, Status::EscrowLocked);
    assert_eq!(token_balance(&env.svm, &env.merchant_token), balance);
}

#[test]
fn caps_and_timeouts_are_checked() {
    let mut env = Env::new();
    let depositor = env.merchant.pubkey();
    let recipient = env.user.pubkey();

    let p = LockParams {
        recipient: pubkey(recipient),
        merchant: pubkey(depositor),
        recipient_amount: 100 * UNIT,
        reward: 300 * UNIT / 100 + 1, // 3% + 1 base unit
        insurance: UNIT / 10,
        payment_timeout: PAYMENT_TIMEOUT,
        confirmation_timeout: CONFIRMATION_TIMEOUT,
        external_ref: [10; 32],
    };
    let order = env.order_address(&depositor, [10; 32]);
    let vault = env.vault_address(&order);
    let instruction = Instruction {
        program_id: env.program_id,
        accounts: vec![
            signer(depositor),
            readonly(env.config),
            readonly(env.mint),
            writable(order),
            writable(vault),
            writable(env.merchant_token),
            readonly(litesvm_token::TOKEN_ID),
            readonly(system_program::ID),
        ],
        data: kalea_escrow::instruction::Lock { p }.data(),
    };
    assert!(send(&mut env.svm, &env.merchant, instruction, &[&env.merchant]).is_err());
    assert!(kalea_escrow::within_cap(300, 10_000, 300));
    assert!(!kalea_escrow::within_cap(301, 10_000, 300));
}
