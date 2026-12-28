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
//! - **operator**: Kalea's API key, acting for integrators (it can cancel before fiat is sent).
//! - **arbiter**: resolves disputes. **admin**: configuration only, never moves order funds.
//!
//! Accounts:
//! - `Config` PDA `["config"]`: roles, the USDC mint, the reward vault and insurance fund token accounts.
//! - `Order` PDA `["order", depositor, external_ref]`: one per order. The seeds make the external reference
//!   unique per depositor, so nobody can squat another party's reference.
//! - Vault token account PDA `["vault", order]`, owned by the order PDA: holds the locked USDC. It is closed
//!   (rent back to the depositor) when the order settles.
//!
//! Amounts are fixed at lock: `recipient_amount + reward + insurance`. On release they go to the recipient, the
//! merchant reward vault and the insurance fund in one instruction. Kalea's fee is never taken from the escrow:
//! it is debited from the integrator's prefunded balance.
//!
//! Security properties:
//! - Every transition requires the signature of the role allowed to make it.
//! - Strict state machine; `Released`, `Cancelled` and `Expired` are terminal, so an order settles exactly once.
//! - Once fiat is marked sent, the escrow is never refunded automatically: it can only be released or disputed.
//! - State is written before token transfers.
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
    pub fn initialize(ctx: Context<Initialize>, arbiter: Pubkey, operator: Pubkey) -> Result<()> {
        require_keys_neq!(
            ctx.accounts.reward_vault.key(),
            ctx.accounts.insurance_fund.key(),
            EscrowError::SameVaults
        );
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.pending_admin = None;
        c.arbiter = arbiter;
        c.operator = operator;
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

    /// `escrow_locked -> cancelled`: the counterparty (the recipient) or the operator acting for the integrator
    /// cancels before fiat is sent. The full total goes back to the depositor.
    pub fn cancel(ctx: Context<Refund>) -> Result<()> {
        let caller = ctx.accounts.caller.key();
        let o = &ctx.accounts.order;
        require!(
            caller == o.recipient || caller == ctx.accounts.config.operator,
            EscrowError::NotAllowed
        );
        require!(o.status == Status::EscrowLocked, EscrowError::InvalidState);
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

    // ----- administration (never moves order funds) -----

    pub fn set_paused(ctx: Context<AdminOnly>, paused: bool) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.paused = paused;
        emit_config(c);
        Ok(())
    }

    pub fn set_roles(ctx: Context<AdminOnly>, arbiter: Pubkey, operator: Pubkey) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.arbiter = arbiter;
        c.operator = operator;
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

/// Pays the release split from the vault, then closes the vault (rent back to the depositor).
fn settle_release(ctx: Context<Release>) -> Result<()> {
    let a = ctx.accounts;
    a.order.status = Status::Released;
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

    let depositor = a.order.depositor;
    let external_ref = a.order.external_ref;
    let bump = [a.order.bump];
    let seeds: &[&[u8]] = &[ORDER_SEED, depositor.as_ref(), external_ref.as_ref(), &bump];
    let signer = &[seeds];

    for (to, amount) in [
        (a.recipient_token.to_account_info(), recipient_amount),
        (a.reward_vault.to_account_info(), reward),
        (a.insurance_fund.to_account_info(), insurance_payout),
    ] {
        if amount == 0 {
            continue;
        }
        token::transfer_checked(
            CpiContext::new_with_signer(
                a.token_program.key(),
                TransferChecked {
                    from: a.vault.to_account_info(),
                    mint: a.mint.to_account_info(),
                    to,
                    authority: a.order.to_account_info(),
                },
                signer,
            ),
            amount,
            a.mint.decimals,
        )?;
    }

    token::close_account(CpiContext::new_with_signer(
        a.token_program.key(),
        CloseAccount {
            account: a.vault.to_account_info(),
            destination: a.depositor.to_account_info(),
            authority: a.order.to_account_info(),
        },
        signer,
    ))?;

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

    let depositor = a.order.depositor;
    let external_ref = a.order.external_ref;
    let bump = [a.order.bump];
    let seeds: &[&[u8]] = &[ORDER_SEED, depositor.as_ref(), external_ref.as_ref(), &bump];
    let signer = &[seeds];

    token::transfer_checked(
        CpiContext::new_with_signer(
            a.token_program.key(),
            TransferChecked {
                from: a.vault.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.depositor_token.to_account_info(),
                authority: a.order.to_account_info(),
            },
            signer,
        ),
        total,
        a.mint.decimals,
    )?;

    token::close_account(CpiContext::new_with_signer(
        a.token_program.key(),
        CloseAccount {
            account: a.vault.to_account_info(),
            destination: a.depositor.to_account_info(),
            authority: a.order.to_account_info(),
        },
        signer,
    ))?;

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
        operator: c.operator,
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
    pub operator: Pubkey,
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
    #[account(mut, address = config.reward_vault @ EscrowError::NotAllowed)]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = config.insurance_fund @ EscrowError::NotAllowed)]
    pub insurance_fund: Box<InterfaceAccount<'info, TokenAccount>>,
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
    pub operator: Pubkey,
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
}
