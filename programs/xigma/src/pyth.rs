use anchor_lang::prelude::*;
use crate::errors::XigmaError;

/// Official Pyth Solana Receiver program ID (devnet & mainnet).
pub const PYTH_RECEIVER_PROGRAM_ID: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");

/// Anchor 8-byte account discriminator for `PriceUpdateV2`: sha256("account:PriceUpdateV2")[0..8].
pub const PRICE_UPDATE_V2_DISCRIMINATOR: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];

#[derive(Clone, Copy, Debug)]
pub struct VerifiedPythPrice {
    pub feed_id: [u8; 32],
    pub price: i64,
    pub conf: u64,
    pub exponent: i32,
    pub publish_time: i64,
}

/// Verifies account owner, Anchor discriminator, and `VerificationLevel::Full` on a
/// Pyth `PriceUpdateV2` account, then parses `PriceFeedMessage`.
pub fn parse_full_price_update_v2(account: &AccountInfo) -> Result<VerifiedPythPrice> {
    require!(
        account.owner == &PYTH_RECEIVER_PROGRAM_ID,
        XigmaError::PythVerificationNotFull
    );

    let data = account.try_borrow_data()?;
    // 8 (disc) + 32 (write_authority) + 1 (Full tag) + 84 (PriceFeedMessage) + 8 (posted_slot) = 133
    require!(data.len() >= 133, XigmaError::PythVerificationNotFull);
    require!(
        data[0..8] == PRICE_UPDATE_V2_DISCRIMINATOR,
        XigmaError::PythVerificationNotFull
    );

    // VerificationLevel enum: 0 => Partial { num_signatures: u8 }, 1 => Full
    require!(data[40] == 1, XigmaError::PythVerificationNotFull);

    let mut feed_id = [0u8; 32];
    feed_id.copy_from_slice(&data[41..73]);

    let price = i64::from_le_bytes(data[73..81].try_into().unwrap());
    let conf = u64::from_le_bytes(data[81..89].try_into().unwrap());
    let exponent = i32::from_le_bytes(data[89..93].try_into().unwrap());
    let publish_time = i64::from_le_bytes(data[93..101].try_into().unwrap());

    Ok(VerifiedPythPrice {
        feed_id,
        price,
        conf,
        exponent,
        publish_time,
    })
}
