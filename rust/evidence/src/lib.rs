//! RUST.1: lossless typed evidence boundary; no decoder, inference or trading.
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum EvidenceError {
    #[error("invalid base58 identifier or decoded length")]
    Identifier,
    #[error("noncanonical or out-of-range integer")]
    Integer,
}

macro_rules! identifier {
    ($name:ident, $len:expr, $max:expr) => {
        #[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[serde(try_from = "String", into = "String")]
        pub struct $name(String);
        impl TryFrom<String> for $name {
            type Error = EvidenceError;
            fn try_from(value: String) -> Result<Self, Self::Error> {
                if value.len() > $max || value.len() < $len {
                    return Err(EvidenceError::Identifier);
                }
                let mut bytes = [0_u8; $len];
                if bs58::decode(&value).onto(&mut bytes[..]).ok() != Some($len) {
                    return Err(EvidenceError::Identifier);
                }
                Ok(Self(value))
            }
        }
        impl From<$name> for String {
            fn from(value: $name) -> Self { value.0 }
        }
        impl $name {
            pub fn as_str(&self) -> &str { &self.0 }
        }
    };
}
identifier!(Pubkey, 32, 44);
identifier!(Signature, 64, 88);

macro_rules! decimal {
    ($name:ident, $ty:ty) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
        #[serde(try_from = "String", into = "String")]
        pub struct $name(pub $ty);
        impl TryFrom<String> for $name {
            type Error = EvidenceError;
            fn try_from(value: String) -> Result<Self, Self::Error> {
                let n: $ty = value.parse().map_err(|_| EvidenceError::Integer)?;
                if n.to_string() != value { return Err(EvidenceError::Integer); }
                Ok(Self(n))
            }
        }
        impl From<$name> for String {
            fn from(value: $name) -> Self { value.0.to_string() }
        }
    };
}
decimal!(UnsignedAtoms, u64);
decimal!(SignedAtoms, i128);
decimal!(Slot, u64);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    HeliusProgramLogs,
    HeliusFullTransaction,
    HeliusRpc,
    LocalJournalReplay,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Commitment {
    Processed,
    Confirmed,
    Finalized,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Coverage {
    CompleteForReceipt,
    Partial,
    Unknown,
}

/// Receipt-level coverage does not imply complete coverage of the blockchain.
/// Provider block time is optional and must not be replaced by receipt time.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReceiptContext {
    pub signature: Signature,
    pub slot: Slot,
    pub source: Source,
    pub commitment: Commitment,
    pub received_at_ms: u64,
    pub provider_block_time_s: Option<i64>,
    pub coverage: Coverage,
}

/// An unknown amount or delta is None, never zero by inference.
/// Decimal precision is a separately verified property of the mint.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BalanceEvidence {
    pub mint: Pubkey,
    pub owner: Option<Pubkey>,
    pub before: Option<UnsignedAtoms>,
    pub after: Option<UnsignedAtoms>,
    pub decimals: Option<u8>,
}
impl BalanceEvidence {
    pub fn delta(&self) -> Option<SignedAtoms> {
        Some(SignedAtoms(i128::from(self.after?.0) - i128::from(self.before?.0)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identifier_lengths_and_invalid_characters() {
        assert!(Pubkey::try_from("1".repeat(32)).is_ok());
        assert!(Signature::try_from("1".repeat(64)).is_ok());
        assert!(Pubkey::try_from("1".repeat(31)).is_err());
        assert!(Pubkey::try_from("1".repeat(33)).is_err());
        assert!(Signature::try_from("0".repeat(64)).is_err());
        assert!(Signature::try_from("1".repeat(89)).is_err());
        let key = bs58::encode([255_u8; 32]).into_string();
        assert!(Pubkey::try_from(key).is_ok());
    }
    #[test]
    fn integer_boundaries_are_lossless_and_strings_only() {
        let n = UnsignedAtoms(u64::MAX);
        let json = serde_json::to_string(&n).unwrap();
        assert_eq!(json, "\"18446744073709551615\"");
        assert_eq!(serde_json::from_str::<UnsignedAtoms>(&json).unwrap(), n);
        assert!(serde_json::from_str::<UnsignedAtoms>("9007199254740993").is_err());
        for bad in ["01", "+1", "-1", "18446744073709551616", " 1"] {
            assert!(UnsignedAtoms::try_from(bad.to_owned()).is_err());
        }
        let signed = SignedAtoms(i128::MIN);
        assert_eq!(serde_json::from_str::<SignedAtoms>(&serde_json::to_string(&signed).unwrap()).unwrap(), signed);
        assert!(SignedAtoms::try_from(String::from("-0")).is_err());
    }
    #[test]
    fn unknown_cost_inputs_stay_unknown_and_deltas_are_exact() {
        let mut b = BalanceEvidence {
            mint: Pubkey::try_from("1".repeat(32)).unwrap(),
            owner: None, before: None, after: Some(UnsignedAtoms(u64::MAX)), decimals: None,
        };
        assert_eq!(b.delta(), None);
        b.before = Some(UnsignedAtoms(0));
        assert_eq!(b.delta(), Some(SignedAtoms(i128::from(u64::MAX))));
        b.after = Some(UnsignedAtoms(0));
        b.before = Some(UnsignedAtoms(u64::MAX));
        assert_eq!(b.delta(), Some(SignedAtoms(-i128::from(u64::MAX))));
    }
    #[test]
    fn receipt_unknown_time_round_trips() {
        let ctx = ReceiptContext {
            signature: Signature::try_from("1".repeat(64)).unwrap(),
            slot: Slot(u64::MAX), source: Source::HeliusProgramLogs,
            commitment: Commitment::Confirmed, received_at_ms: 1796069563042,
            provider_block_time_s: None, coverage: Coverage::Partial,
        };
        let json = serde_json::to_value(&ctx).unwrap();
        assert!(json["providerBlockTimeS"].is_null());
        assert_eq!(json["slot"], "18446744073709551615");
        assert_eq!(serde_json::from_value::<ReceiptContext>(json).unwrap(), ctx);
    }
}
