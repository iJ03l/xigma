use anchor_lang::prelude::*;
use anchor_spl::token::{self, CloseAccount, Mint, Token, TokenAccount, Transfer};

pub mod errors;
pub mod math;
pub mod pyth;
pub mod state;

use errors::XigmaError;
use math::*;
use pyth::parse_full_price_update_v2;
use state::*;

declare_id!("EYWYpUTzbyA8Ecf1i2LBnpLina8f21Vbfm1bGRSiX62H");

/// Trading closes 5 minutes (300 seconds) before expiry.
pub const TRADING_CUTOFF_SECS: i64 = 300;
/// Pyth resolution window: publish_time must be in [expiry, expiry + 60s].
pub const PYTH_RESOLVE_WINDOW_SECS: i64 = 60;
/// Maximum allowed Pyth confidence / price ratio: 2% (conf * 50 <= price).
pub const MAX_PYTH_CONF_INV_RATIO: u128 = 50;
/// LP residual fallback unlock delay: 30 days after expiry.
pub const LP_RESIDUAL_WINDOW_SECS: i64 = 30 * 24 * 60 * 60;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitMarketParams {
    pub market_id: u64,
    pub pyth_feed_id: [u8; 32],
    pub expiry: i64,
    /// Initial backing b_0 in micro-USDC (6 decimals)
    pub b0: u64,
    /// Initial curve mean mu_0 in log-space (I80F48)
    pub mu0: i128,
    /// Initial curve std dev sigma_0 in log-space (I80F48)
    pub sigma0: i128,
    /// Initial backing ratio gamma (I80F48, e.g. 0.5 * ONE)
    pub gamma: i128,
    /// Fee rate phi (I80F48, e.g. 0.002 * ONE)
    pub fee_rate: i128,
    /// Per-position max collateral cap (micro-USDC)
    pub max_position_collateral: u64,
    /// Per-market max vault cap (micro-USDC)
    pub max_market_vault: u64,
    /// Log-space (crypto) vs Linear-space (political/macro scalar)
    pub scale_mode: ScaleMode,
    /// Market category
    pub category: MarketCategory,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct TradeParams {
    pub new_mu: i128,
    pub new_sigma: i128,
    pub x_hint: i128,
    pub max_collateral: u64,
    pub expected_from_mu: i128,
    pub expected_from_sigma: i128,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct TradeSizedParams {
    pub new_mu: i128,
    pub new_sigma: i128,
    pub x_hint: i128,
    pub stake_micro: u64,
    pub expected_from_mu: i128,
    pub expected_from_sigma: i128,
}

#[program]
pub mod xigma {
    use super::*;

    pub fn init_market(ctx: Context<InitMarket>, params: InitMarketParams) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(params.expiry > now + TRADING_CUTOFF_SECS, XigmaError::InvalidParams);
        require!(params.b0 > 0, XigmaError::InvalidParams);
        require!(params.sigma0 > 0, XigmaError::InvalidParams);
        require!(params.gamma > 0 && params.gamma <= ONE, XigmaError::InvalidParams);
        require!(params.fee_rate >= 0 && params.fee_rate <= ONE / 10, XigmaError::InvalidParams);
        require!(params.max_position_collateral > 0, XigmaError::InvalidParams);
        require!(params.max_market_vault >= params.b0, XigmaError::InvalidParams);

        let b0_fp = from_u64(params.b0);
        let k0_fp = compute_initial_k_fp(b0_fp, params.sigma0, params.gamma)?;
        let sigma_min = compute_sigma_min_fp(k0_fp, b0_fp)?;
        require!(params.sigma0 >= sigma_min, XigmaError::SigmaBelowMin);

        // Transfer initial LP backing b0 into the market vault
        let cpi_accounts = Transfer {
            from: ctx.accounts.authority_usdc.to_account_info(),
            to: ctx.accounts.vault.to_account_info(),
            authority: ctx.accounts.authority.to_account_info(),
        };
        let cpi_ctx = CpiContext::new(ctx.accounts.token_program.to_account_info(), cpi_accounts);
        token::transfer(cpi_ctx, params.b0)?;

        let market = &mut ctx.accounts.market;
        market.authority = ctx.accounts.authority.key();
        market.market_id = params.market_id;
        market.usdc_mint = ctx.accounts.usdc_mint.key();
        market.vault = ctx.accounts.vault.key();
        market.pyth_feed_id = params.pyth_feed_id;
        market.t0 = now;
        market.expiry = params.expiry;
        market.resolved_at = 0;
        market.k0 = k0_fp;
        market.b0 = b0_fp;
        market.k = k0_fp;
        market.b = b0_fp;
        market.mu = params.mu0;
        market.sigma = params.sigma0;
        market.gamma = params.gamma;
        market.fee_rate = params.fee_rate;
        market.status = MarketStatus::Active;
        market.final_x = 0;
        market.final_price_e6 = 0;
        market.trade_count = 0;
        market.claimed_count = 0;
        market.paused = false;
        market.admin_resolved = false;
        market.max_position_collateral = params.max_position_collateral;
        market.max_market_vault = params.max_market_vault;
        market.crystallized_liability = 0;
        market.released_cash = 0;
        market.withdrawn_released = 0;
        market.total_collateral = 0;
        market.accrued_fees = 0;
        market.lp_residual_claimed = false;
        market.scale_mode = params.scale_mode;
        market.category = params.category;
        market.bump = ctx.bumps.market;
        market.vault_bump = ctx.bumps.vault;

        // Create LP position at index 0
        let lp_pos = &mut ctx.accounts.lp_position;
        lp_pos.market = market.key();
        lp_pos.owner = ctx.accounts.authority.key();
        lp_pos.index = 0;
        lp_pos.kind = PositionKind::Lp;
        lp_pos.from_mu = params.mu0;
        lp_pos.from_sigma = params.sigma0;
        lp_pos.to_mu = params.mu0;
        lp_pos.to_sigma = params.sigma0;
        lp_pos.k = k0_fp;
        lp_pos.collateral = params.b0;
        lp_pos.fee_paid = 0;
        lp_pos.claimed = false;
        lp_pos.bump = ctx.bumps.lp_position;

        Ok(())
    }

    pub fn trade(ctx: Context<Trade>, params: TradeParams) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;

        require!(!market.paused, XigmaError::MarketPaused);
        require!(market.status == MarketStatus::Active, XigmaError::MarketNotActive);
        require!(now < market.expiry - TRADING_CUTOFF_SECS, XigmaError::TradingClosed);

        // Slippage check against stored curve before accrual
        require!(
            market.mu == params.expected_from_mu && market.sigma == params.expected_from_sigma,
            XigmaError::SlippageExceeded
        );

        // 1. Accrue time-decay schedule k_t, b_t lazily
        accrue_market_internal(market, now)?;

        // 2. Enforce backing constraint sigma_g >= sigma_min and per-trade 3x narrowing cap
        let sigma_min = compute_sigma_min_fp(market.k, market.b)?;
        require!(params.new_sigma >= sigma_min, XigmaError::SigmaBelowMin);
        require!(params.new_sigma >= market.sigma / 3, XigmaError::SigmaNarrowingTooAggressive);

        // 3. On-chain max-loss certificate (64-96 grid points + M*h^2/8 + tail bound) + fee
        let from_mu = market.mu;
        let from_sigma = market.sigma;
        let collateral = verify_max_loss_certificate_fp(
            from_mu,
            from_sigma,
            params.new_mu,
            params.new_sigma,
            market.k,
            params.x_hint,
            64,
            96,
        )?;
        let fee = compute_fee_fp(
            from_mu,
            from_sigma,
            params.new_mu,
            params.new_sigma,
            market.k,
            market.fee_rate,
        )?;

        let total_in = collateral
            .checked_add(fee)
            .ok_or(XigmaError::MathOverflow)?;
        require!(total_in <= params.max_collateral, XigmaError::MaxCollateralExceeded);
        require!(collateral <= market.max_position_collateral, XigmaError::PositionCapExceeded);

        let new_vault_amount = ctx
            .accounts
            .vault
            .amount
            .checked_add(total_in)
            .ok_or(XigmaError::MathOverflow)?;
        require!(new_vault_amount <= market.max_market_vault, XigmaError::MarketCapExceeded);

        // 4. Transfer collateral + fee from trader to vault
        if total_in > 0 {
            let cpi_accounts = Transfer {
                from: ctx.accounts.trader_usdc.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.trader.to_account_info(),
            };
            let cpi_ctx = CpiContext::new(ctx.accounts.token_program.to_account_info(), cpi_accounts);
            token::transfer(cpi_ctx, total_in)?;
        }

        // 5. Update market & write Position PDA
        let next_index = market
            .trade_count
            .checked_add(1)
            .ok_or(XigmaError::MathOverflow)?;
        let k_at_trade = market.k;

        market.mu = params.new_mu;
        market.sigma = params.new_sigma;
        market.trade_count = next_index;
        market.total_collateral = market
            .total_collateral
            .checked_add(collateral)
            .ok_or(XigmaError::MathOverflow)?;
        market.accrued_fees = market
            .accrued_fees
            .checked_add(fee)
            .ok_or(XigmaError::MathOverflow)?;

        let pos = &mut ctx.accounts.position;
        pos.market = market.key();
        pos.owner = ctx.accounts.trader.key();
        pos.index = next_index;
        pos.kind = PositionKind::Trader;
        pos.from_mu = from_mu;
        pos.from_sigma = from_sigma;
        pos.to_mu = params.new_mu;
        pos.to_sigma = params.new_sigma;
        pos.k = k_at_trade;
        pos.collateral = collateral;
        pos.fee_paid = fee;
        pos.claimed = false;
        pos.bump = ctx.bumps.position;

        Ok(())
    }

    /// Fixed-stake curve trade: trader specifies an exact USDC stake_micro,
    /// and their position k scales proportionally while target level & spread stay independent.
    pub fn trade_sized(ctx: Context<Trade>, params: TradeSizedParams) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;

        require!(!market.paused, XigmaError::MarketPaused);
        require!(market.status == MarketStatus::Active, XigmaError::MarketNotActive);
        require!(now < market.expiry - TRADING_CUTOFF_SECS, XigmaError::TradingClosed);
        require!(params.stake_micro > 0, XigmaError::InvalidParams);

        require!(
            market.mu == params.expected_from_mu && market.sigma == params.expected_from_sigma,
            XigmaError::SlippageExceeded
        );

        accrue_market_internal(market, now)?;

        let sigma_min = compute_sigma_min_fp(market.k, market.b)?;
        require!(params.new_sigma >= sigma_min, XigmaError::SigmaBelowMin);
        require!(params.new_sigma >= market.sigma / 3, XigmaError::SigmaNarrowingTooAggressive);

        let from_mu = market.mu;
        let from_sigma = market.sigma;
        let unit_collateral = verify_max_loss_certificate_fp(
            from_mu,
            from_sigma,
            params.new_mu,
            params.new_sigma,
            market.k,
            params.x_hint,
            64,
            96,
        )?;
        let unit_fee = compute_fee_fp(
            from_mu,
            from_sigma,
            params.new_mu,
            params.new_sigma,
            market.k,
            market.fee_rate,
        )?;
        require!(unit_collateral > 0, XigmaError::InvalidParams);

        let unit_total = unit_collateral
            .checked_add(unit_fee)
            .ok_or(XigmaError::MathOverflow)?;
        let total_in = params.stake_micro;
        let collateral = ((total_in as u128)
            .checked_mul(unit_collateral as u128)
            .and_then(|v| v.checked_div(unit_total as u128))
            .ok_or(XigmaError::MathOverflow)?) as u64;
        require!(collateral > 0, XigmaError::InvalidParams);
        let fee = total_in
            .checked_sub(collateral)
            .ok_or(XigmaError::MathOverflow)?;

        require!(collateral <= market.max_position_collateral, XigmaError::PositionCapExceeded);
        let new_vault_amount = ctx
            .accounts
            .vault
            .amount
            .checked_add(total_in)
            .ok_or(XigmaError::MathOverflow)?;
        require!(new_vault_amount <= market.max_market_vault, XigmaError::MarketCapExceeded);

        // Scale position k = market.k * collateral / unit_collateral (capped at 10x pool k for solvency)
        let k_pos_u128 = (market.k as u128)
            .checked_mul(collateral as u128)
            .and_then(|v| v.checked_div(unit_collateral as u128))
            .ok_or(XigmaError::MathOverflow)?;
        let max_k_u128 = (market.k as u128)
            .checked_mul(10)
            .ok_or(XigmaError::MathOverflow)?;
        require!(k_pos_u128 > 0 && k_pos_u128 <= max_k_u128, XigmaError::PositionCapExceeded);
        let k_pos = i128::try_from(k_pos_u128).map_err(|_| error!(XigmaError::MathOverflow))?;

        if total_in > 0 {
            let cpi_accounts = Transfer {
                from: ctx.accounts.trader_usdc.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.trader.to_account_info(),
            };
            let cpi_ctx = CpiContext::new(ctx.accounts.token_program.to_account_info(), cpi_accounts);
            token::transfer(cpi_ctx, total_in)?;
        }

        // Shift market consensus proportionally to min(1, collateral / unit_collateral)
        let alpha_fp = if collateral >= unit_collateral {
            ONE
        } else {
            div_fp(from_u64(collateral), from_u64(unit_collateral))?
        };
        let d_mu = params
            .new_mu
            .checked_sub(from_mu)
            .ok_or(XigmaError::MathOverflow)?;
        let d_sig = params
            .new_sigma
            .checked_sub(from_sigma)
            .ok_or(XigmaError::MathOverflow)?;
        let next_mu = from_mu
            .checked_add(mul_fp(alpha_fp, d_mu)?)
            .ok_or(XigmaError::MathOverflow)?;
        let next_sigma = from_sigma
            .checked_add(mul_fp(alpha_fp, d_sig)?)
            .ok_or(XigmaError::MathOverflow)?;

        let next_index = market
            .trade_count
            .checked_add(1)
            .ok_or(XigmaError::MathOverflow)?;

        market.mu = next_mu;
        market.sigma = next_sigma;
        market.trade_count = next_index;
        market.total_collateral = market
            .total_collateral
            .checked_add(collateral)
            .ok_or(XigmaError::MathOverflow)?;
        market.accrued_fees = market
            .accrued_fees
            .checked_add(fee)
            .ok_or(XigmaError::MathOverflow)?;

        let pos = &mut ctx.accounts.position;
        pos.market = market.key();
        pos.owner = ctx.accounts.trader.key();
        pos.index = next_index;
        pos.kind = PositionKind::Trader;
        pos.from_mu = from_mu;
        pos.from_sigma = from_sigma;
        pos.to_mu = params.new_mu;
        pos.to_sigma = params.new_sigma;
        pos.k = k_pos;
        pos.collateral = collateral;
        pos.fee_paid = fee;
        pos.claimed = false;
        pos.bump = ctx.bumps.position;

        Ok(())
    }

    pub fn withdraw_released(ctx: Context<WithdrawReleased>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market_key = ctx.accounts.market.key();
        let market = &mut ctx.accounts.market;

        accrue_market_internal(market, now)?;

        let available = market
            .released_cash
            .checked_sub(market.withdrawn_released)
            .ok_or(XigmaError::MathOverflow)?;
        require!(available > 0, XigmaError::NothingToWithdraw);

        // Solvency guard: never allow vault to dip below total_collateral
        let vault_after = ctx
            .accounts
            .vault
            .amount
            .checked_sub(available)
            .ok_or(XigmaError::VaultInsolvent)?;
        require!(vault_after >= market.total_collateral, XigmaError::VaultInsolvent);

        let bump = market.bump;
        let authority_key = market.authority;
        let seeds: &[&[u8]] = &[b"market", authority_key.as_ref(), &market.market_id.to_le_bytes(), &[bump]];
        let _ = market_key;
        let signer_seeds = &[seeds];

        let cpi_accounts = Transfer {
            from: ctx.accounts.vault.to_account_info(),
            to: ctx.accounts.authority_usdc.to_account_info(),
            authority: market.to_account_info(),
        };
        let cpi_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            cpi_accounts,
            signer_seeds,
        );
        token::transfer(cpi_ctx, available)?;

        market.withdrawn_released = market
            .withdrawn_released
            .checked_add(available)
            .ok_or(XigmaError::MathOverflow)?;

        Ok(())
    }

    pub fn resolve(ctx: Context<Resolve>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        require!(market.status == MarketStatus::Active, XigmaError::MarketAlreadyResolved);
        require!(now >= market.expiry, XigmaError::MarketNotExpired);

        let msg = parse_full_price_update_v2(&ctx.accounts.price_update)?;
        require!(msg.feed_id == market.pyth_feed_id, XigmaError::PythFeedMismatch);
        require!(
            msg.publish_time >= market.expiry
                && msg.publish_time <= market.expiry + PYTH_RESOLVE_WINDOW_SECS,
            XigmaError::PythTimestampOutOfWindow
        );
        require!(msg.price > 0, XigmaError::PythPriceNonPositive);

        let price_u128 = msg.price as u128;
        let conf_u128 = msg.conf as u128;
        require!(
            conf_u128.saturating_mul(MAX_PYTH_CONF_INV_RATIO) <= price_u128,
            XigmaError::PythConfidenceTooWide
        );

        require!(market.scale_mode == ScaleMode::Log, XigmaError::InvalidParams);
        // Convert Pyth (price * 10^exponent) -> I80F48 ln(price) and micro-USD display price
        let (final_x, final_price_e6) = pyth_price_to_log_and_e6(msg.price, msg.exponent)?;

        let expiry = market.expiry;
        accrue_market_internal(market, expiry)?;
        market.status = MarketStatus::Resolved;
        market.resolved_at = now;
        market.final_x = final_x;
        market.final_price_e6 = final_price_e6;
        market.admin_resolved = false;

        Ok(())
    }

    /// Devnet-only fallback & scalar market resolution (supports both Log and Linear markets).
    #[cfg(feature = "devnet-admin-resolve")]
    pub fn admin_resolve(ctx: Context<AdminResolve>, final_value_e6: i64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        require!(market.status == MarketStatus::Active, XigmaError::MarketAlreadyResolved);
        require!(now >= market.expiry, XigmaError::MarketNotExpired);

        let million_fp = from_u64(1_000_000);
        let final_x = match market.scale_mode {
            ScaleMode::Log => {
                require!(final_value_e6 > 0, XigmaError::PythPriceNonPositive);
                let val_fp = from_u64(final_value_e6 as u64);
                ln_fp(val_fp)? - ln_fp(million_fp)?
            }
            ScaleMode::Linear => {
                let abs_fp = from_u64(final_value_e6.unsigned_abs());
                let scaled = div_fp(abs_fp, million_fp)?;
                if final_value_e6 < 0 { -scaled } else { scaled }
            }
        };

        let expiry = market.expiry;
        accrue_market_internal(market, expiry)?;
        market.status = MarketStatus::Resolved;
        market.resolved_at = now;
        market.final_x = final_x;
        market.final_price_e6 = final_value_e6.unsigned_abs();
        market.admin_resolved = true;

        Ok(())
    }

    pub fn claim(ctx: Context<Claim>) -> Result<()> {
        let market = &mut ctx.accounts.market;
        require!(market.status == MarketStatus::Resolved, XigmaError::MarketNotResolved);

        let pos = &mut ctx.accounts.position;
        require!(pos.kind == PositionKind::Trader, XigmaError::InvalidPosition);
        require!(!pos.claimed, XigmaError::AlreadyClaimed);

        // Payout = floor(C + g(X) - f(X)) >= 0
        let g_x = eval_curve_fp(market.final_x, pos.to_mu, pos.to_sigma, pos.k)?;
        let f_x = eval_curve_fp(market.final_x, pos.from_mu, pos.from_sigma, pos.k)?;
        let c_fp = from_u64(pos.collateral);
        let payout_fp = c_fp
            .checked_add(g_x)
            .and_then(|v| v.checked_sub(f_x))
            .ok_or(XigmaError::MathOverflow)?;

        let payout = to_u64_floor(payout_fp)?;

        // Vault solvency assert: never pay more than vault holds
        require!(ctx.accounts.vault.amount >= payout, XigmaError::VaultInsolvent);

        if payout > 0 {
            let bump = market.bump;
            let authority_key = market.authority;
            let seeds: &[&[u8]] = &[b"market", authority_key.as_ref(), &market.market_id.to_le_bytes(), &[bump]];
            let signer_seeds = &[seeds];

            let cpi_accounts = Transfer {
                from: ctx.accounts.vault.to_account_info(),
                to: ctx.accounts.owner_usdc.to_account_info(),
                authority: market.to_account_info(),
            };
            let cpi_ctx = CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                cpi_accounts,
                signer_seeds,
            );
            token::transfer(cpi_ctx, payout)?;
        }

        pos.claimed = true;
        market.claimed_count = market
            .claimed_count
            .checked_add(1)
            .ok_or(XigmaError::MathOverflow)?;

        Ok(())
    }

    pub fn lp_claim_residual(ctx: Context<LpClaimResidual>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        require!(market.status == MarketStatus::Resolved, XigmaError::MarketNotResolved);
        require!(!market.lp_residual_claimed, XigmaError::AlreadyClaimed);

        let all_claimed = market.claimed_count >= market.trade_count;
        let window_elapsed = now >= market.expiry + LP_RESIDUAL_WINDOW_SECS;
        require!(all_claimed || window_elapsed, XigmaError::LpResidualTooEarly);

        let residual = ctx.accounts.vault.amount;
        if residual > 0 {
            let bump = market.bump;
            let authority_key = market.authority;
            let seeds: &[&[u8]] = &[b"market", authority_key.as_ref(), &market.market_id.to_le_bytes(), &[bump]];
            let signer_seeds = &[seeds];

            let cpi_accounts = Transfer {
                from: ctx.accounts.vault.to_account_info(),
                to: ctx.accounts.authority_usdc.to_account_info(),
                authority: market.to_account_info(),
            };
            let cpi_ctx = CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                cpi_accounts,
                signer_seeds,
            );
            token::transfer(cpi_ctx, residual)?;
        }

        market.lp_residual_claimed = true;
        Ok(())
    }

    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        ctx.accounts.market.paused = paused;
        Ok(())
    }

    /// Reclaims vault, LP position, and market rent (~0.0075 SOL) for resolved markets with zero trader positions.
    pub fn close_settled_market(ctx: Context<CloseSettledMarket>) -> Result<()> {
        let market = &ctx.accounts.market;
        require!(market.status == MarketStatus::Resolved, XigmaError::MarketNotResolved);
        require!(market.trade_count == 0, XigmaError::LpResidualTooEarly);

        let bump = market.bump;
        let authority_key = market.authority;
        let seeds: &[&[u8]] = &[b"market", authority_key.as_ref(), &market.market_id.to_le_bytes(), &[bump]];
        let signer_seeds = &[seeds];

        let residual = ctx.accounts.vault.amount;
        if residual > 0 {
            let cpi_accounts = Transfer {
                from: ctx.accounts.vault.to_account_info(),
                to: ctx.accounts.authority_usdc.to_account_info(),
                authority: market.to_account_info(),
            };
            let cpi_ctx = CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                cpi_accounts,
                signer_seeds,
            );
            token::transfer(cpi_ctx, residual)?;
        }

        let close_vault_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            CloseAccount {
                account: ctx.accounts.vault.to_account_info(),
                destination: ctx.accounts.authority.to_account_info(),
                authority: market.to_account_info(),
            },
            signer_seeds,
        );
        token::close_account(close_vault_ctx)?;

        Ok(())
    }
}

// ============================================================================
// Internal Helpers
// ============================================================================

fn accrue_market_internal(market: &mut Market, now: i64) -> Result<()> {
    let duration = market.expiry.saturating_sub(market.t0);
    if duration <= 0 {
        return Ok(());
    }
    let remaining = (market.expiry.saturating_sub(now)).clamp(0, duration);
    let u_fp = div_fp(from_u64(remaining as u64), from_u64(duration as u64))?;
    let s_fp = time_decay_scale_fp(u_fp)?;

    let k_new = mul_fp(market.k0, s_fp)?;
    let b_new = mul_fp(market.b0, s_fp)?;

    if b_new >= market.b || market.b <= 0 {
        return Ok(());
    }

    let b_shrink = market.b - b_new;
    let released_delta_fp = if market.trade_count == 0 {
        b_shrink
    } else {
        let r_fp = div_fp(b_new, market.b)?;
        let peak_cur = compute_peak_fp(market.k, market.sigma)?.min(market.b);
        let crystallized_delta = mul_fp(ONE - r_fp, peak_cur)?;
        market.crystallized_liability = market
            .crystallized_liability
            .checked_add(crystallized_delta)
            .ok_or(XigmaError::MathOverflow)?;
        (b_shrink - crystallized_delta).max(0)
    };

    let released_delta_u64 = to_u64_floor(released_delta_fp)?;
    market.released_cash = market
        .released_cash
        .checked_add(released_delta_u64)
        .ok_or(XigmaError::MathOverflow)?;
    market.k = k_new;
    market.b = b_new;

    Ok(())
}

fn pyth_price_to_log_and_e6(price: i64, exponent: i32) -> Result<(i128, u64)> {
    require!(price > 0, XigmaError::PythPriceNonPositive);
    let ln_p = ln_fp(from_u64(price as u64))?;
    // ln(10) in I80F48 = 648_120_085_424_803
    const LN_10: i128 = 648_120_085_424_803;
    let final_x = ln_p
        .checked_add((exponent as i128) * LN_10)
        .ok_or(XigmaError::MathOverflow)?;

    let shift_e6 = exponent + 6;
    let mut price_e6 = price as u128;
    if shift_e6 > 0 {
        for _ in 0..shift_e6 {
            price_e6 = price_e6.saturating_mul(10);
        }
    } else if shift_e6 < 0 {
        for _ in 0..(-shift_e6) {
            price_e6 /= 10;
        }
    }
    let price_e6_u64 = u64::try_from(price_e6).map_err(|_| error!(XigmaError::MathOverflow))?;
    Ok((final_x, price_e6_u64))
}

// ============================================================================
// Account Contexts
// ============================================================================

#[derive(Accounts)]
#[instruction(params: InitMarketParams)]
pub struct InitMarket<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub usdc_mint: Account<'info, Mint>,
    #[account(
        mut,
        token::mint = usdc_mint,
        token::authority = authority,
    )]
    pub authority_usdc: Account<'info, TokenAccount>,
    #[account(
        init,
        payer = authority,
        space = 8 + Market::INIT_SPACE,
        seeds = [b"market", authority.key().as_ref(), &params.market_id.to_le_bytes()],
        bump
    )]
    pub market: Account<'info, Market>,
    #[account(
        init,
        payer = authority,
        token::mint = usdc_mint,
        token::authority = market,
        seeds = [b"vault", market.key().as_ref()],
        bump
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        init,
        payer = authority,
        space = 8 + Position::INIT_SPACE,
        seeds = [b"position", market.key().as_ref(), &0u64.to_le_bytes()],
        bump
    )]
    pub lp_position: Account<'info, Position>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct Trade<'info> {
    #[account(mut)]
    pub trader: Signer<'info>,
    #[account(mut)]
    pub market: Account<'info, Market>,
    #[account(
        mut,
        seeds = [b"vault", market.key().as_ref()],
        bump = market.vault_bump,
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        token::mint = market.usdc_mint,
        token::authority = trader,
    )]
    pub trader_usdc: Account<'info, TokenAccount>,
    #[account(
        init,
        payer = trader,
        space = 8 + Position::INIT_SPACE,
        seeds = [b"position", market.key().as_ref(), &(market.trade_count + 1).to_le_bytes()],
        bump
    )]
    pub position: Account<'info, Position>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct WithdrawReleased<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, has_one = authority)]
    pub market: Account<'info, Market>,
    #[account(
        mut,
        seeds = [b"vault", market.key().as_ref()],
        bump = market.vault_bump,
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        token::mint = market.usdc_mint,
        token::authority = authority,
    )]
    pub authority_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Resolve<'info> {
    #[account(mut)]
    pub market: Account<'info, Market>,
    /// CHECK: Verified in `parse_full_price_update_v2` (Pyth Receiver owner, PriceUpdateV2 discriminator, Full verification level)
    pub price_update: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct AdminResolve<'info> {
    pub authority: Signer<'info>,
    #[account(mut, has_one = authority)]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut)]
    pub market: Account<'info, Market>,
    #[account(
        mut,
        seeds = [b"vault", market.key().as_ref()],
        bump = market.vault_bump,
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        has_one = market,
        has_one = owner,
    )]
    pub position: Account<'info, Position>,
    #[account(
        mut,
        token::mint = market.usdc_mint,
        token::authority = owner,
    )]
    pub owner_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct LpClaimResidual<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, has_one = authority)]
    pub market: Account<'info, Market>,
    #[account(
        mut,
        seeds = [b"vault", market.key().as_ref()],
        bump = market.vault_bump,
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        token::mint = market.usdc_mint,
        token::authority = authority,
    )]
    pub authority_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct SetPaused<'info> {
    pub authority: Signer<'info>,
    #[account(mut, has_one = authority)]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
pub struct CloseSettledMarket<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, has_one = authority, close = authority)]
    pub market: Account<'info, Market>,
    #[account(
        mut,
        seeds = [b"vault", market.key().as_ref()],
        bump = market.vault_bump,
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        seeds = [b"position", market.key().as_ref(), &0u64.to_le_bytes()],
        bump = lp_position.bump,
        close = authority,
    )]
    pub lp_position: Account<'info, Position>,
    #[account(
        mut,
        token::mint = market.usdc_mint,
        token::authority = authority,
    )]
    pub authority_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}
