//! Patch ids and the ranges the sync writes, without a semver dependency.
//!
//! The grammar is exactly what the sync emits: `*`, or comparators `<id`,
//! `<=id`, `>id`, `>=id`, `=id` (or a bare id) separated by spaces, with sets
//! joined by ` || `. Anything else is an error, so a new kind of range can't
//! be misread.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::Error;

/// A patch id: the UTC date of the patch's first commit, written `YYYY.M.D`
/// with no leading zeros (valid semver). Ordered by date.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PatchId {
    pub year: u16,
    pub month: u8,
    pub day: u8,
}

impl PatchId {
    /// A patch id from its date. Errors unless it's a plausible calendar date.
    pub fn new(year: u16, month: u8, day: u8) -> Result<Self, Error> {
        if (1000..=9999).contains(&year) && (1..=12).contains(&month) && (1..=31).contains(&day) {
            Ok(Self { year, month, day })
        } else {
            Err(Error::InvalidPatchId(format!("{year}.{month}.{day}")))
        }
    }
}

impl FromStr for PatchId {
    type Err = Error;

    fn from_str(s: &str) -> Result<Self, Error> {
        let invalid = || Error::InvalidPatchId(s.to_owned());
        let mut parts = s.split('.');
        let (Some(y), Some(m), Some(d), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(invalid());
        };
        let number = |part: &str, max_len: usize| -> Result<u16, Error> {
            let ok = !part.is_empty()
                && part.len() <= max_len
                && part.bytes().all(|b| b.is_ascii_digit())
                && !(part.len() > 1 && part.starts_with('0'));
            if ok {
                part.parse().map_err(|_| invalid())
            } else {
                Err(invalid())
            }
        };
        let (year, month, day) = (number(y, 4)?, number(m, 2)?, number(d, 2)?);
        if y.len() != 4 {
            return Err(invalid());
        }
        Self::new(year, month as u8, day as u8).map_err(|_| invalid())
    }
}

impl fmt::Display for PatchId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.year, self.month, self.day)
    }
}

impl Serialize for PatchId {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for PatchId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let s = String::deserialize(deserializer)?;
        s.parse().map_err(serde::de::Error::custom)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Op {
    Lt,
    Le,
    Gt,
    Ge,
    Eq,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Comparator {
    op: Op,
    id: PatchId,
}

impl Comparator {
    fn matches(&self, id: PatchId) -> bool {
        match self.op {
            Op::Lt => id < self.id,
            Op::Le => id <= self.id,
            Op::Gt => id > self.id,
            Op::Ge => id >= self.id,
            Op::Eq => id == self.id,
        }
    }
}

/// A semver range over patch ids, as the sync writes them: `*`,
/// `<2026.12.2`, `>=2026.6.17 <2026.9.9`, sets joined with ` || `.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PatchRange {
    source: String,
    /// Sets of comparators; the range matches if every comparator of any set
    /// does. An empty set is `*`.
    sets: Vec<Vec<Comparator>>,
}

impl PatchRange {
    /// Whether patch `id` falls in this range.
    pub fn contains(&self, id: PatchId) -> bool {
        self.sets
            .iter()
            .any(|set| set.iter().all(|c| c.matches(id)))
    }

    /// The range as written: `>=2026.6.17 <2026.9.9`.
    pub fn as_str(&self) -> &str {
        &self.source
    }
}

impl FromStr for PatchRange {
    type Err = Error;

    fn from_str(s: &str) -> Result<Self, Error> {
        let invalid = || Error::InvalidRange(s.to_owned());
        let mut sets = Vec::new();
        for set in s.split(" || ") {
            let words: Vec<&str> = set.split_whitespace().collect();
            if words.is_empty() {
                return Err(invalid());
            }
            if words == ["*"] {
                sets.push(Vec::new());
                continue;
            }
            let mut comparators = Vec::new();
            for word in words {
                let (op, rest) = [
                    ("<=", Op::Le),
                    (">=", Op::Ge),
                    ("<", Op::Lt),
                    (">", Op::Gt),
                    ("=", Op::Eq),
                ]
                .into_iter()
                .find_map(|(prefix, op)| word.strip_prefix(prefix).map(|rest| (op, rest)))
                .unwrap_or((Op::Eq, word));
                comparators.push(Comparator {
                    op,
                    id: rest.parse().map_err(|_| invalid())?,
                });
            }
            sets.push(comparators);
        }
        Ok(Self {
            source: s.to_owned(),
            sets,
        })
    }
}

impl fmt::Display for PatchRange {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.source)
    }
}

impl Serialize for PatchRange {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.source)
    }
}

impl<'de> Deserialize<'de> for PatchRange {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let s = String::deserialize(deserializer)?;
        s.parse().map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(s: &str) -> PatchId {
        s.parse().unwrap()
    }

    fn contains(range: &str, patch: &str) -> bool {
        range.parse::<PatchRange>().unwrap().contains(id(patch))
    }

    #[test]
    fn patch_ids_parse_and_order() {
        assert_eq!(
            id("2026.4.11"),
            PatchId {
                year: 2026,
                month: 4,
                day: 11
            }
        );
        assert_eq!(id("2026.12.2").to_string(), "2026.12.2");
        assert!(id("2026.9.9") < id("2026.12.2"));
        assert!(id("2027.1.1") > id("2026.12.31"));
        for bad in [
            "2026.04.11",
            "2026.13.1",
            "2026.1.32",
            "2026.1",
            "v2026.1.1",
            "2026.1.1.1",
            "026.1.1",
            "2026.0.1",
            "",
        ] {
            assert!(bad.parse::<PatchId>().is_err(), "{bad}");
        }
    }

    #[test]
    fn reads_every_range_shape_the_sync_writes() {
        assert!(contains("*", "2026.4.11"));
        assert!(contains("<2026.12.2", "2026.9.9"));
        assert!(!contains("<2026.12.2", "2026.12.2"));
        assert!(contains(">=2026.12.2", "2026.12.2"));
        assert!(
            contains(">=2026.12.2", "2027.3.1"),
            "open upper bound covers later patches"
        );
        assert!(contains(">=2026.6.17 <2026.9.9", "2026.6.17"));
        assert!(!contains(">=2026.6.17 <2026.9.9", "2026.9.9"));
        assert!(
            contains(">=2026.6.17 <2026.9.9", "2026.7.1"),
            "an unrecorded patch inside the range"
        );
        assert!(contains("<2026.6.17 || >=2026.12.2", "2026.12.2"));
        assert!(!contains("<2026.6.17 || >=2026.12.2", "2026.9.9"));
    }

    #[test]
    fn reads_the_other_comparators() {
        assert!(contains("<=2026.9.9", "2026.9.9"));
        assert!(!contains(">2026.9.9", "2026.9.9"));
        assert!(contains("=2026.9.9", "2026.9.9"));
        assert!(contains("2026.9.9", "2026.9.9"));
    }

    #[test]
    fn rejects_anything_else() {
        for bad in ["^2026.9.9", ">=2026.9", "latest", "~1.2.3", "", " || *"] {
            assert!(bad.parse::<PatchRange>().is_err(), "{bad:?}");
        }
    }
}
