use anchor_lang::prelude::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum MarketStatus {
    Active,
    Resolved,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum PositionKind {
    Lp,
    Trader,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum ScaleMode {
    Log,
    Linear,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum MarketCategory {
    Crypto,
    Political,
    Macro,
    Other,
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    /// Market authority (can pause/unpause, withdraw released LP cash, and devnet admin_resolve)
    pub authority: Pubkey,
    /// Deterministic market ID used in PDA seeds
    pub market_id: u64,
    /// Mock-USDC SPL mint
    pub usdc_mint: Pubkey,
    /// Program-owned token vault PDA
    pub vault: Pubkey,
    /// Pyth price feed ID (32 bytes, no 0x prefix)
    pub pyth_feed_id: [u8; 32],
    /// Market creation timestamp (unix seconds)
    pub t0: i64,
    /// Market expiry timestamp (unix seconds); trading stops at expiry - 300s
    pub expiry: i64,
    /// Resolution timestamp (unix seconds) once settled
    pub resolved_at: i64,
    /// Initial L2 norm k_0 (I80F48, in micro-USDC units)
    pub k0: i128,
    /// Initial backing b_0 (I80F48, in micro-USDC units)
    pub b0: i128,
    /// Current accrued L2 norm k_t (I80F48)
    pub k: i128,
    /// Current accrued backing b_t (I80F48)
    pub b: i128,
    /// Current curve mean mu in log-space (I80F48, x = ln(price))
    pub mu: i128,
    /// Current curve std dev sigma in log-space (I80F48)
    pub sigma: i128,
    /// Initial backing ratio gamma (I80F48, default 0.5)
    pub gamma: i128,
    /// Fee rate phi applied to ||g - f||_2 (I80F48, e.g. 0.002)
    pub fee_rate: i128,
    /// Current market status
    pub status: MarketStatus,
    /// Realized log-price X = ln(final_price) once resolved (I80F48)
    pub final_x: i128,
    /// Realized price in micro-USD (1e6) for display
    pub final_price_e6: u64,
    /// Number of trader positions created
    pub trade_count: u64,
    /// Number of trader positions claimed so far
    pub claimed_count: u64,
    /// Emergency pause flag (blocks new trades; resolve & claim remain open)
    pub paused: bool,
    /// Devnet-only flag recording whether admin_resolve was used instead of Pyth
    pub admin_resolved: bool,
    /// Per-position max collateral cap (micro-USDC)
    pub max_position_collateral: u64,
    /// Per-market max total vault cap (micro-USDC)
    pub max_market_vault: u64,
    /// Upper bound on crystallized past-trader liability from time-decay accrual (I80F48)
    pub crystallized_liability: i128,
    /// Cumulative cash safely released by time-decay schedule for LP withdrawal (micro-USDC)
    pub released_cash: u64,
    /// Cash already withdrawn by LP via withdraw_released (micro-USDC)
    pub withdrawn_released: u64,
    /// Total trader collateral currently locked in vault (micro-USDC)
    pub total_collateral: u64,
    /// Total fees accrued to LP (micro-USDC)
    pub accrued_fees: u64,
    /// Whether LP residual has been claimed
    pub lp_residual_claimed: bool,
    /// Log-space (crypto prices) vs Linear-space (political seats, %, macro scalars)
    pub scale_mode: ScaleMode,
    /// Market category tag
    pub category: MarketCategory,
    /// Market PDA bump
    pub bump: u8,
    /// Vault PDA bump
    pub vault_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Position {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub index: u64,
    pub kind: PositionKind,
    pub from_mu: i128,
    pub from_sigma: i128,
    pub to_mu: i128,
    pub to_sigma: i128,
    /// Pool k at the time of the trade (I80F48)
    pub k: i128,
    /// Collateral posted by trader (micro-USDC)
    pub collateral: u64,
    /// Fee paid by trader (micro-USDC)
    pub fee_paid: u64,
    pub claimed: bool,
    pub bump: u8,
}
