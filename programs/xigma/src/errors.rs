use anchor_lang::prelude::*;

#[error_code]
pub enum XigmaError {
    #[msg("Market is paused")]
    MarketPaused,
    #[msg("Market is not active")]
    MarketNotActive,
    #[msg("Market is not resolved")]
    MarketNotResolved,
    #[msg("Market has already resolved")]
    MarketAlreadyResolved,
    #[msg("Trading window has closed (within 5 minutes of expiry)")]
    TradingClosed,
    #[msg("Market has not expired yet")]
    MarketNotExpired,
    #[msg("Invalid market parameters")]
    InvalidParams,
    #[msg("Standard deviation below minimum backing bound")]
    SigmaBelowMin,
    #[msg("Standard deviation change exceeds per-trade 3x narrowing limit")]
    SigmaNarrowingTooAggressive,
    #[msg("Slippage check failed: market curve moved before execution")]
    SlippageExceeded,
    #[msg("Required collateral + fee exceeds max_collateral")]
    MaxCollateralExceeded,
    #[msg("Collateral exceeds per-position cap")]
    PositionCapExceeded,
    #[msg("Trade would exceed per-market vault cap")]
    MarketCapExceeded,
    #[msg("Position has already been claimed")]
    AlreadyClaimed,
    #[msg("Invalid position owner or market")]
    InvalidPosition,
    #[msg("Nothing available to withdraw")]
    NothingToWithdraw,
    #[msg("Vault solvency invariant violated")]
    VaultInsolvent,
    #[msg("Pyth price update verification level must be Full")]
    PythVerificationNotFull,
    #[msg("Pyth price update feed ID does not match market")]
    PythFeedMismatch,
    #[msg("Pyth price publish_time outside [expiry, expiry + 60s] resolution window")]
    PythTimestampOutOfWindow,
    #[msg("Pyth confidence interval exceeds maximum allowed ratio")]
    PythConfidenceTooWide,
    #[msg("Pyth price must be strictly positive")]
    PythPriceNonPositive,
    #[msg("LP residual claim requires all trader claims settled or 30 days elapsed")]
    LpResidualTooEarly,
    #[msg("Math overflow or domain error")]
    MathOverflow,
}
