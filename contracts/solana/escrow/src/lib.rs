//! Kalea per-order USDC escrow (Solana, Anchor 1.2), v1.
//!
//! Solana port of `contracts/stellar/escrow` (Soroban). It implements the on-chain part of the canonical lifecycle in
//! `docs/order-lifecycle.md`. The `created` status lives in the API; an order exists on-chain from the moment
//! the USDC provider locks funds.
//!
//! ```text
//! lock ──► EscrowLocked ──mark_paid──► FiatSent ──release──────────────► Released
//!              │   ├──cancel──► Cancelled      └──dispute / confirmation timeout──► Disputed
//!              │   └──expire (payment timeout)──► Expired      Disputed ──resolve_release──► Released
//!              │                                               Disputed ──resolve_refund───► Cancelled
//! ```
//!
//! Roles per order (the same program serves buys, sells and QR payments):
//! - **depositor**: provides the USDC and receives the fiat (the merchant on a buy, the end user on a sell).
//!   Only the depositor can confirm fiat receipt and release.
//! - **recipient**: receives the USDC and pays the fiat (the end user on a buy, the merchant on a sell).
//!   Marks the fiat as sent.
//! - **merchant**: whichever of the two is the liquidity provider; earns the reward.
//! - **arbiter**: resolves disputes. **admin**: configuration only, never moves order funds.
//!
//! Accounts:
//! - `Config` PDA `["config"]`: roles, the USDC mint, the reward vault and insurance fund token accounts.
//! - `Order` PDA `["order", depositor, external_ref]`: one per order. The seeds make the external reference
//!   unique per depositor, so nobody can squat another party's reference.
//! - Vault token account PDA `["vault", order]`, owned by the order PDA: holds the locked USDC. It is closed
//!   (rent back to the depositor) when the order settles, or once every deferred payout is paid.
//!
//! Amounts are fixed at lock: `recipient_amount + reward + insurance`. On release they go to the recipient, the
//! merchant reward vault and the insurance fund in one instruction. A vault or fund that cannot receive USDC does
//! not block the recipient: its part stays in the order's vault and anyone can pay it later with `retry_payout`.
//! Kalea's fee is never taken from the escrow: it is debited from the integrator's prefunded balance.
//!
//! Security properties:
//! - Every transition requires the signature of the role allowed to make it.
//! - Strict state machine; `Released`, `Cancelled` and `Expired` are terminal, so an order settles exactly once.
//! - Once fiat is marked sent, the escrow is never refunded automatically: it can only be released or disputed.
//! - State is written before token transfers.
//! - The reward vault and the insurance fund are fixed in the order at lock, so nobody can redirect its payouts.
//! - Reward and insurance are capped relative to the recipient amount, so a bad quote cannot drain a lock.
//! - Pausing only blocks new locks; every exit path keeps working, so funds are never stuck.
//! - Only the program's upgrade authority can initialize the config (no front-runnable `initialize`); single
//!   mint fixed at initialization; minimum order of 1 USDC; checked arithmetic; two-step admin transfer.
//!
//! Trust assumptions: the arbiter decides disputed orders, and the upgrade authority (meant to be a multisig)
//! can change the code. Refunds never touch the recipient's token account, so a recipient that cannot receive
//! USDC can never block a refund: the order is disputed and the arbiter refunds the depositor.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    self as token, CloseAccount, Mint, TokenAccount, TokenInterface, TransferChecked,
};

declare_id!("EENC3ZjZmVkcCFAXPAaiByTsW5bTeeq1MtTji6E85Zvu");

/// Reward cap: 3% of the recipient amount (the business model uses 1.5%).
pub const MAX_REWARD_BPS: u128 = 300;
/// Insurance cap: 0.5% of the recipient amount (the business model uses about 0.1%).
pub const MAX_INSURANCE_BPS: u128 = 50;
/// Bounds for `payment_timeout` and `confirmation_timeout`, in seconds.
pub const MIN_TIMEOUT_SECS: u64 = 60;
pub const MAX_TIMEOUT_SECS: u64 = 7 * 24 * 60 * 60;

pub const CONFIG_SEED: &[u8] = b"config";
pub const ORDER_SEED: &[u8] = b"order";
pub const VAULT_SEED: &[u8] = b"vault";

#[program]
pub mod kalea_escrow {
    use super::*;

    /// One-time setup. Only the program's upgrade authority can call it, and it becomes the admin.
    pub fn initialize(ctx: Context<Initialize>, arbiter: Pubkey) -> Result<()> {
        require_keys_neq!(
            ctx.accounts.reward_vault.key(),
            ctx.accounts.insurance_fund.key(),
            EscrowError::SameVaults
        );
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.pending_admin = None;
        c.arbiter = arbiter;
        c.mint = ctx.accounts.mint.key();
        c.reward_vault = ctx.accounts.reward_vault.key();
        c.insurance_fund = ctx.accounts.insurance_fund.key();
        c.paused = false;
        c.bump = ctx.bumps.config;
        emit_config(c);
        Ok(())
    }

    // ----- order lifecycle -----

    /// `created -> escrow_locked`: the USDC provider locks the fixed total.
    pub fn lock(ctx: Context<Lock>, p: LockParams) -> Result<()> {
        let c = &ctx.accounts.config;
        let depositor = ctx.accounts.depositor.key();
        require!(!c.paused, EscrowError::Paused);
        require_keys_neq!(depositor, p.recipient, EscrowError::SameParties);
        require!(
            p.merchant == depositor || p.merchant == p.recipient,
            EscrowError::InvalidMerchant
        );
        let min_amount = 10u64
            .checked_pow(ctx.accounts.mint.decimals as u32)
            .ok_or(EscrowError::Overflow)?;
        require!(p.recipient_amount >= min_amount, EscrowError::InvalidAmount);
        require!(
            within_cap(p.reward, p.recipient_amount, MAX_REWARD_BPS)
                && within_cap(p.insurance, p.recipient_amount, MAX_INSURANCE_BPS),
            EscrowError::InvalidAmount
        );
        check_timeout(p.payment_timeout)?;
        check_timeout(p.confirmation_timeout)?;

        let now = Clock::get()?.unix_timestamp;
        let payment_deadline = now
            .checked_add(p.payment_timeout as i64)
            .ok_or(EscrowError::Overflow)?;
        let total = p
            .recipient_amount
            .checked_add(p.reward)
            .and_then(|x| x.checked_add(p.insurance))
            .ok_or(EscrowError::Overflow)?;

        let o = &mut ctx.accounts.order;
        o.depositor = depositor;
        o.recipient = p.recipient;
        o.merchant = p.merchant;
        o.recipient_amount = p.recipient_amount;
        o.reward = p.reward;
        o.insurance = p.insurance;
        o.payment_deadline = payment_deadline;
        o.confirmation_timeout = p.confirmation_timeout as i64;
        o.confirmation_deadline = 0;
        o.evidence = [0; 32];
        o.status = Status::EscrowLocked;
        o.external_ref = p.external_ref;
        o.bump = ctx.bumps.order;
        o.vault_bump = ctx.bumps.vault;
        o.reward_vault = ctx.accounts.config.reward_vault;
        o.insurance_fund = ctx.accounts.config.insurance_fund;
        o.reward_owed = 0;
        o.insurance_owed = 0;

        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.depositor_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.depositor.to_account_info(),
                },
            ),
            total,
            ctx.accounts.mint.decimals,
        )?;

        emit!(OrderLocked {
            order: ctx.accounts.order.key(),
            depositor,
            recipient: p.recipient,
            merchant: p.merchant,
            total,
            payment_deadline,
            external_ref: p.external_ref,
        });
        Ok(())
    }

    /// `escrow_locked -> fiat_sent`: the fiat payer (the recipient) marks the local payment as sent, before the
    /// payment deadline, attaching the receipt hash. From here the escrow is never refunded automatically.
    pub fn mark_paid(ctx: Context<MarkPaid>, evidence: [u8; 32]) -> Result<()> {
        let o = &mut ctx.accounts.order;
        require_keys_eq!(ctx.accounts.recipient.key(), o.recipient, EscrowError::NotAllowed);
        require!(o.status == Status::EscrowLocked, EscrowError::InvalidState);
        let now = Clock::get()?.unix_timestamp;
        require!(now < o.payment_deadline, EscrowError::DeadlinePassed);
        o.status = Status::FiatSent;
        o.confirmation_deadline = now
            .checked_add(o.confirmation_timeout)
            .ok_or(EscrowError::Overflow)?;
        o.evidence = evidence;
        emit!(FiatMarkedSent {
            order: o.key(),
            evidence,
            confirmation_deadline: o.confirmation_deadline,
        });
        Ok(())
    }

    /// `fiat_sent -> disputed`: either party can dispute at any time; after the confirmation timeout anyone can.
    pub fn dispute(ctx: Context<Dispute>) -> Result<()> {
        let o = &mut ctx.accounts.order;
        let caller = ctx.accounts.caller.key();
        require!(o.status == Status::FiatSent, EscrowError::InvalidState);
        let party = caller == o.depositor || caller == o.recipient;
        if !party {
            let now = Clock::get()?.unix_timestamp;
            require!(now >= o.confirmation_deadline, EscrowError::NotAllowed);
        }
        o.status = Status::Disputed;
        emit!(OrderDisputed { order: o.key(), by: caller });
        Ok(())
    }

    /// `fiat_sent -> released`: the fiat recipient (the depositor) confirms receipt. Also valid while disputed
    /// (the depositor concedes).
    pub fn release(ctx: Context<Release>) -> Result<()> {
        let o = &ctx.accounts.order;
        require_keys_eq!(ctx.accounts.caller.key(), o.depositor, EscrowError::NotAllowed);
        require!(
            o.status == Status::FiatSent || o.status == Status::Disputed,
            EscrowError::InvalidState
        );
        settle_release(ctx)
    }

    /// `disputed -> released`, decided by the arbiter.
    pub fn resolve_release(ctx: Context<Release>) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.caller.key(),
            ctx.accounts.config.arbiter,
            EscrowError::NotAllowed
        );
        require!(ctx.accounts.order.status == Status::Disputed, EscrowError::InvalidState);
        settle_release(ctx)
    }

    /// `escrow_locked -> cancelled`: the counterparty (the recipient) cancels before fiat is sent.
    /// The full total goes back to the depositor.
    pub fn cancel(ctx: Context<Refund>) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.caller.key(),
            ctx.accounts.order.recipient,
            EscrowError::NotAllowed
        );
        require!(
            ctx.accounts.order.status == Status::EscrowLocked,
            EscrowError::InvalidState
        );
        settle_refund(ctx, Status::Cancelled)
    }

    /// `escrow_locked -> expired`: after the payment timeout, anyone can return the funds to the depositor (the
    /// only possible destination).
    pub fn expire(ctx: Context<Refund>) -> Result<()> {
        let o = &ctx.accounts.order;
        require!(o.status == Status::EscrowLocked, EscrowError::InvalidState);
        let now = Clock::get()?.unix_timestamp;
        require!(now >= o.payment_deadline, EscrowError::NotExpired);
        settle_refund(ctx, Status::Expired)
    }

    /// `disputed -> cancelled`, decided by the arbiter: the full total goes back to the depositor.
    pub fn resolve_refund(ctx: Context<Refund>) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.caller.key(),
            ctx.accounts.config.arbiter,
            EscrowError::NotAllowed
        );
        require!(ctx.accounts.order.status == Status::Disputed, EscrowError::InvalidState);
        settle_refund(ctx, Status::Cancelled)
    }

    /// Pays a deferred part of a release to the account fixed at lock. Anyone can call it. It fails, and the part
    /// stays owed, while that account still cannot receive. The last payment closes the vault.
    pub fn retry_payout(ctx: Context<RetryPayout>, kind: PayoutKind) -> Result<()> {
        let a = ctx.accounts;
        let (pinned, owed) = match kind {
            PayoutKind::Reward => (a.order.reward_vault, a.order.reward_owed),
            PayoutKind::Insurance => (a.order.insurance_fund, a.order.insurance_owed),
        };
        require!(owed > 0, EscrowError::NoDeferredPayout);
        require_keys_eq!(a.destination.key(), pinned, EscrowError::NotAllowed);
        match kind {
            PayoutKind::Reward => a.order.reward_owed = 0,
            PayoutKind::Insurance => a.order.insurance_owed = 0,
        }
        let is_last = a.order.reward_owed == 0 && a.order.insurance_owed == 0;
        // The last payment empties the vault, so tokens sent to it from outside cannot keep it from closing.
        let amount = if is_last { a.vault.amount } else { owed };
        let payer = VaultPayer {
            order: &a.order,
            vault: &a.vault,
            mint: &a.mint,
            token_program: &a.token_program,
        };
        payer.pay(&a.destination.to_account_info(), amount)?;
        if is_last {
            payer.close(&a.depositor.to_account_info())?;
        }
        emit!(PayoutRetried {
            order: a.order.key(),
            kind,
            destination: pinned,
            amount,
        });
        Ok(())
    }

    // ----- administration (never moves order funds) -----

    pub fn set_paused(ctx: Context<AdminOnly>, paused: bool) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.paused = paused;
        emit_config(c);
        Ok(())
    }

    pub fn set_roles(ctx: Context<AdminOnly>, arbiter: Pubkey) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.arbiter = arbiter;
        emit_config(c);
        Ok(())
    }

    pub fn set_vaults(ctx: Context<SetVaults>) -> Result<()> {
        require_keys_neq!(
            ctx.accounts.reward_vault.key(),
            ctx.accounts.insurance_fund.key(),
            EscrowError::SameVaults
        );
        let c = &mut ctx.accounts.config;
        c.reward_vault = ctx.accounts.reward_vault.key();
        c.insurance_fund = ctx.accounts.insurance_fund.key();
        emit_config(c);
        Ok(())
    }

    /// Step one of the admin transfer: the current admin names the next one.
    pub fn propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
        ctx.accounts.config.pending_admin = Some(new_admin);
        emit!(AdminProposed { new_admin });
        Ok(())
    }

    /// Step two: the proposed admin accepts, proving it controls the key.
    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        let pending = c.pending_admin.ok_or(EscrowError::NoPendingAdmin)?;
        require_keys_eq!(ctx.accounts.new_admin.key(), pending, EscrowError::NotAllowed);
        c.admin = pending;
        c.pending_admin = None;
        emit_config(c);
        Ok(())
    }
}

// ---------- settlement helpers ----------

/// Signs for the vault of an order.
struct VaultPayer<'a, 'info> {
    order: &'a Account<'info, Order>,
    vault: &'a InterfaceAccount<'info, TokenAccount>,
    mint: &'a InterfaceAccount<'info, Mint>,
    token_program: &'a Interface<'info, TokenInterface>,
}

impl<'info> VaultPayer<'_, 'info> {
    fn pay(&self, to: &AccountInfo<'info>, amount: u64) -> Result<()> {
        let o = self.order;
        token::transfer_checked(
            CpiContext::new_with_signer(
                self.token_program.key(),
                TransferChecked {
                    from: self.vault.to_account_info(),
                    mint: self.mint.to_account_info(),
                    to: to.clone(),
                    authority: o.to_account_info(),
                },
                &[&[ORDER_SEED, o.depositor.as_ref(), o.external_ref.as_ref(), &[o.bump]]],
            ),
            amount,
            self.mint.decimals,
        )
    }

    /// Closes the empty vault; its rent goes back to the depositor.
    fn close(&self, depositor: &AccountInfo<'info>) -> Result<()> {
        let o = self.order;
        token::close_account(CpiContext::new_with_signer(
            self.token_program.key(),
            CloseAccount {
                account: self.vault.to_account_info(),
                destination: depositor.clone(),
                authority: o.to_account_info(),
            },
            &[&[ORDER_SEED, o.depositor.as_ref(), o.external_ref.as_ref(), &[o.bump]]],
        ))
    }
}

/// Whether a transfer of `mint` to `account` can work. A failed transfer aborts the whole transaction on Solana, so
/// this has to be known before trying: the account may have been closed or frozen since the order was locked.
fn can_receive(account: &AccountInfo, mint: &Pubkey, token_program: &Pubkey) -> bool {
    if account.owner != token_program {
        return false;
    }
    let Ok(data) = account.try_borrow_data() else {
        return false;
    };
    TokenAccount::try_deserialize(&mut &data[..]).is_ok_and(|t| t.mint == *mint && !t.is_frozen())
}

/// Pays the recipient, then the reward vault and the insurance fund. A vault or fund that cannot receive leaves its
/// part owed in the order. Without anything owed the vault is closed.
fn settle_release(ctx: Context<Release>) -> Result<()> {
    let a = ctx.accounts;
    let (recipient_amount, reward, insurance) =
        (a.order.recipient_amount, a.order.reward, a.order.insurance);
    // Anyone can send tokens to the vault. Any excess over the locked total goes to the insurance fund, so a
    // donation can never block `close_account` (which needs a zero balance) and with it the release.
    let locked = recipient_amount
        .checked_add(reward)
        .and_then(|x| x.checked_add(insurance))
        .ok_or(EscrowError::Overflow)?;
    let excess = a
        .vault
        .amount
        .checked_sub(locked)
        .ok_or(EscrowError::Overflow)?;
    let insurance_payout = insurance.checked_add(excess).ok_or(EscrowError::Overflow)?;

    let (mint, token_program) = (a.mint.key(), a.token_program.key());
    let owed = |to: &AccountInfo, amount: u64| {
        if can_receive(to, &mint, &token_program) {
            0
        } else {
            amount
        }
    };
    a.order.status = Status::Released;
    a.order.reward_owed = owed(&a.reward_vault, reward);
    a.order.insurance_owed = owed(&a.insurance_fund, insurance_payout);

    let payer = VaultPayer {
        order: &a.order,
        vault: &a.vault,
        mint: &a.mint,
        token_program: &a.token_program,
    };
    payer.pay(&a.recipient_token.to_account_info(), recipient_amount)?;
    for (kind, to, amount, owed) in [
        (PayoutKind::Reward, &a.reward_vault, reward, a.order.reward_owed),
        (
            PayoutKind::Insurance,
            &a.insurance_fund,
            insurance_payout,
            a.order.insurance_owed,
        ),
    ] {
        if owed > 0 {
            emit!(PayoutDeferred {
                order: a.order.key(),
                kind,
                destination: to.key(),
                amount: owed,
            });
        } else if amount > 0 {
            payer.pay(to, amount)?;
        }
    }
    if a.order.reward_owed == 0 && a.order.insurance_owed == 0 {
        payer.close(&a.depositor)?;
    }

    emit!(OrderReleased {
        order: a.order.key(),
        merchant: a.order.merchant,
        recipient_amount,
        reward,
        insurance,
    });
    Ok(())
}

/// Returns the full locked amount to the depositor, then closes the vault (rent back to the depositor).
fn settle_refund(ctx: Context<Refund>, status: Status) -> Result<()> {
    let a = ctx.accounts;
    a.order.status = status;
    let total = a.vault.amount;
    let payer = VaultPayer {
        order: &a.order,
        vault: &a.vault,
        mint: &a.mint,
        token_program: &a.token_program,
    };
    payer.pay(&a.depositor_token.to_account_info(), total)?;
    payer.close(&a.depositor)?;

    emit!(OrderRefunded {
        order: a.order.key(),
        status,
        amount: total,
    });
    Ok(())
}

/// `part <= base * cap_bps / 10_000`, computed in u128 so it cannot overflow.
pub fn within_cap(part: u64, base: u64, cap_bps: u128) -> bool {
    (part as u128) * 10_000 <= (base as u128) * cap_bps
}

fn check_timeout(t: u64) -> Result<()> {
    require!(
        (MIN_TIMEOUT_SECS..=MAX_TIMEOUT_SECS).contains(&t),
        EscrowError::InvalidTimeout
    );
    Ok(())
}

fn emit_config(c: &Config) {
    emit!(ConfigChanged {
        admin: c.admin,
        arbiter: c.arbiter,
        reward_vault: c.reward_vault,
        insurance_fund: c.insurance_fund,
        paused: c.paused,
    });
}

// ---------- state ----------

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub pending_admin: Option<Pubkey>,
    pub arbiter: Pubkey,
    pub mint: Pubkey,
    /// Token account (of `mint`) that receives merchant rewards.
    pub reward_vault: Pubkey,
    /// Token account (of `mint`) that receives insurance contributions.
    pub insurance_fund: Pubkey,
    pub paused: bool,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Order {
    pub depositor: Pubkey,
    pub recipient: Pubkey,
    pub merchant: Pubkey,
    pub recipient_amount: u64,
    pub reward: u64,
    pub insurance: u64,
    pub payment_deadline: i64,
    pub confirmation_timeout: i64,
    /// Set when the fiat is marked sent; 0 before that.
    pub confirmation_deadline: i64,
    /// Hash of the payment receipt attached when marking the fiat as sent (zeros before that).
    pub evidence: [u8; 32],
    pub status: Status,
    pub external_ref: [u8; 32],
    pub bump: u8,
    pub vault_bump: u8,
    /// Token accounts of the config at lock. The payouts of this order go only to them.
    pub reward_vault: Pubkey,
    pub insurance_fund: Pubkey,
    /// Parts of the release still in the vault because their account could not receive; 0 when nothing is owed.
    pub reward_owed: u64,
    pub insurance_owed: u64,
}

/// A part of the release that can be deferred.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum PayoutKind {
    Reward,
    Insurance,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum Status {
    EscrowLocked,
    FiatSent,
    Disputed,
    Released,
    Cancelled,
    Expired,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct LockParams {
    pub recipient: Pubkey,
    pub merchant: Pubkey,
    pub recipient_amount: u64,
    pub reward: u64,
    pub insurance: u64,
    pub payment_timeout: u64,
    pub confirmation_timeout: u64,
    pub external_ref: [u8; 32],
}

// ---------- accounts ----------

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(token::mint = mint)]
    pub reward_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(token::mint = mint)]
    pub insurance_fund: InterfaceAccount<'info, TokenAccount>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, program::KaleaEscrow>,
    #[account(
        constraint = program_data.upgrade_authority_address == Some(admin.key()) @ EscrowError::NotAllowed
    )]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(p: LockParams)]
pub struct Lock<'info> {
    #[account(mut)]
    pub depositor: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = mint)]
    pub config: Box<Account<'info, Config>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init,
        payer = depositor,
        space = 8 + Order::INIT_SPACE,
        seeds = [ORDER_SEED, depositor.key().as_ref(), p.external_ref.as_ref()],
        bump
    )]
    pub order: Box<Account<'info, Order>>,
    #[account(
        init,
        payer = depositor,
        seeds = [VAULT_SEED, order.key().as_ref()],
        bump,
        token::mint = mint,
        token::authority = order,
        token::token_program = token_program
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = depositor)]
    pub depositor_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct MarkPaid<'info> {
    pub recipient: Signer<'info>,
    #[account(
        mut,
        seeds = [ORDER_SEED, order.depositor.as_ref(), order.external_ref.as_ref()],
        bump = order.bump
    )]
    pub order: Account<'info, Order>,
}

#[derive(Accounts)]
pub struct Dispute<'info> {
    pub caller: Signer<'info>,
    #[account(
        mut,
        seeds = [ORDER_SEED, order.depositor.as_ref(), order.external_ref.as_ref()],
        bump = order.bump
    )]
    pub order: Account<'info, Order>,
}

/// Accounts for every path that pays the release split (`release`, `resolve_release`).
#[derive(Accounts)]
pub struct Release<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = mint)]
    pub config: Box<Account<'info, Config>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        seeds = [ORDER_SEED, order.depositor.as_ref(), order.external_ref.as_ref()],
        bump = order.bump
    )]
    pub order: Box<Account<'info, Order>>,
    #[account(mut, seeds = [VAULT_SEED, order.key().as_ref()], bump = order.vault_bump)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: receives the vault rent; must be the order's depositor.
    #[account(mut, address = order.depositor @ EscrowError::NotAllowed)]
    pub depositor: UncheckedAccount<'info>,
    #[account(mut, token::mint = mint, token::authority = order.recipient)]
    pub recipient_token: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: fixed at lock. It may no longer be a usable token account, which `can_receive` checks.
    #[account(mut, address = order.reward_vault @ EscrowError::NotAllowed)]
    pub reward_vault: UncheckedAccount<'info>,
    /// CHECK: fixed at lock. It may no longer be a usable token account, which `can_receive` checks.
    #[account(mut, address = order.insurance_fund @ EscrowError::NotAllowed)]
    pub insurance_fund: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// No role signs: the only possible destination is the account fixed at lock.
#[derive(Accounts)]
pub struct RetryPayout<'info> {
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        seeds = [ORDER_SEED, order.depositor.as_ref(), order.external_ref.as_ref()],
        bump = order.bump
    )]
    pub order: Box<Account<'info, Order>>,
    #[account(mut, seeds = [VAULT_SEED, order.key().as_ref()], bump = order.vault_bump)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: receives the vault rent; must be the order's depositor.
    #[account(mut, address = order.depositor @ EscrowError::NotAllowed)]
    pub depositor: UncheckedAccount<'info>,
    /// CHECK: the handler requires the account fixed at lock for this kind of payout.
    #[account(mut)]
    pub destination: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// Accounts for every path that refunds the depositor (`cancel`, `expire`, `resolve_refund`).
#[derive(Accounts)]
pub struct Refund<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = mint)]
    pub config: Box<Account<'info, Config>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        seeds = [ORDER_SEED, order.depositor.as_ref(), order.external_ref.as_ref()],
        bump = order.bump
    )]
    pub order: Box<Account<'info, Order>>,
    #[account(mut, seeds = [VAULT_SEED, order.key().as_ref()], bump = order.vault_bump)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: receives the vault rent; must be the order's depositor.
    #[account(mut, address = order.depositor @ EscrowError::NotAllowed)]
    pub depositor: UncheckedAccount<'info>,
    #[account(mut, token::mint = mint, token::authority = order.depositor)]
    pub depositor_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ EscrowError::NotAllowed)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct SetVaults<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ EscrowError::NotAllowed,
        has_one = mint
    )]
    pub config: Account<'info, Config>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(token::mint = mint)]
    pub reward_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(token::mint = mint)]
    pub insurance_fund: InterfaceAccount<'info, TokenAccount>,
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub new_admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
}

// ---------- events ----------

#[event]
pub struct OrderLocked {
    pub order: Pubkey,
    pub depositor: Pubkey,
    pub recipient: Pubkey,
    pub merchant: Pubkey,
    pub total: u64,
    pub payment_deadline: i64,
    pub external_ref: [u8; 32],
}

#[event]
pub struct FiatMarkedSent {
    pub order: Pubkey,
    pub evidence: [u8; 32],
    pub confirmation_deadline: i64,
}

#[event]
pub struct OrderReleased {
    pub order: Pubkey,
    pub merchant: Pubkey,
    pub recipient_amount: u64,
    pub reward: u64,
    pub insurance: u64,
}

/// A release could not pay this part, which stays in the order's vault until `retry_payout`.
#[event]
pub struct PayoutDeferred {
    pub order: Pubkey,
    pub kind: PayoutKind,
    pub destination: Pubkey,
    pub amount: u64,
}

#[event]
pub struct PayoutRetried {
    pub order: Pubkey,
    pub kind: PayoutKind,
    pub destination: Pubkey,
    pub amount: u64,
}

#[event]
pub struct OrderRefunded {
    pub order: Pubkey,
    pub status: Status,
    pub amount: u64,
}

#[event]
pub struct OrderDisputed {
    pub order: Pubkey,
    pub by: Pubkey,
}

#[event]
pub struct ConfigChanged {
    pub admin: Pubkey,
    pub arbiter: Pubkey,
    pub reward_vault: Pubkey,
    pub insurance_fund: Pubkey,
    pub paused: bool,
}

#[event]
pub struct AdminProposed {
    pub new_admin: Pubkey,
}

// ---------- errors ----------

#[error_code]
pub enum EscrowError {
    #[msg("Amount below the minimum or above the reward/insurance caps")]
    InvalidAmount,
    #[msg("Timeout must be between 60 seconds and 7 days")]
    InvalidTimeout,
    #[msg("Depositor and recipient must be different")]
    SameParties,
    #[msg("Merchant must be the depositor or the recipient")]
    InvalidMerchant,
    #[msg("Order is not in a state that allows this action")]
    InvalidState,
    #[msg("Payment deadline has passed")]
    DeadlinePassed,
    #[msg("Payment deadline has not passed yet")]
    NotExpired,
    #[msg("New locks are paused")]
    Paused,
    #[msg("No admin transfer is pending")]
    NoPendingAdmin,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Signer is not allowed to perform this action")]
    NotAllowed,
    #[msg("Reward vault and insurance fund must be different accounts")]
    SameVaults,
    #[msg("This payout of the order is not deferred")]
    NoDeferredPayout,
}
