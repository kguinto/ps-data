//! Types for every table. Field names and value types follow Showdown's own
//! declarations (`sim/dex-*.ts`) where it has them. Every struct rejects
//! unknown fields, and the tests parse all of `data/`, so a field upstream
//! adds fails the build instead of being dropped.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::marker::PhantomData;

use serde::de::{self, MapAccess, Visitor};
use serde::ser::SerializeMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::handlers::{
    AbilityHandlers, ConditionHandlers, HitEffectHandlers, ItemHandlers, MoveHandlers,
    SecondaryEffectHandlers,
};
use crate::range::{PatchId, PatchRange};

/// One version of an entity, with the patches it covers.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Version<T> {
    pub patches: PatchRange,
    pub data: T,
}

/// A table as stored: every entity's versions, oldest first, by id.
pub type Table<T> = BTreeMap<String, Vec<Version<T>>>;

// ------------------------------------------------------------------ shared

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize, Serialize)]
pub enum TypeName {
    Bug,
    Dark,
    Dragon,
    Electric,
    Fairy,
    Fighting,
    Fire,
    Flying,
    Ghost,
    Grass,
    Ground,
    Ice,
    Normal,
    Poison,
    Psychic,
    Rock,
    Steel,
    Stellar,
    Water,
}

/// A stat other than HP.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StatIdExceptHp {
    Atk,
    Def,
    Spa,
    Spd,
    Spe,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct StatsTable {
    pub hp: u16,
    pub atk: u16,
    pub def: u16,
    pub spa: u16,
    pub spd: u16,
    pub spe: u16,
}

/// Stat stage changes; absent stats are unchanged.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BoostsTable {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub atk: Option<i8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub def: Option<i8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spa: Option<i8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spd: Option<i8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spe: Option<i8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accuracy: Option<i8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evasion: Option<i8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub enum GenderName {
    M,
    F,
    N,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StatusId {
    Brn,
    Frz,
    Par,
    Psn,
    Slp,
    Tox,
}

/// A set of flags, stored upstream as `{ flag: 1 }`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Flags<F: Ord>(pub BTreeSet<F>);

impl<F: Ord> Flags<F> {
    pub fn contains(&self, flag: &F) -> bool {
        self.0.contains(flag)
    }

    pub fn iter(&self) -> impl Iterator<Item = &F> {
        self.0.iter()
    }
}

impl<'de, F: Ord + Deserialize<'de>> Deserialize<'de> for Flags<F> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct FlagsVisitor<F>(PhantomData<F>);
        impl<'de, F: Ord + Deserialize<'de>> Visitor<'de> for FlagsVisitor<F> {
            type Value = Flags<F>;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a map of flags to 1")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut set = BTreeSet::new();
                while let Some((flag, one)) = map.next_entry::<F, u8>()? {
                    if one != 1 {
                        return Err(de::Error::custom(format!(
                            "a flag's value must be 1, got {one}"
                        )));
                    }
                    set.insert(flag);
                }
                Ok(Flags(set))
            }
        }
        deserializer.deserialize_map(FlagsVisitor(PhantomData))
    }
}

impl<F: Ord + Serialize> Serialize for Flags<F> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for flag in &self.0 {
            map.serialize_entry(flag, &1)?;
        }
        map.end()
    }
}

/// `true`, or one specific string: the shape of several Showdown fields.
macro_rules! true_or {
    ($(#[$meta:meta])* $name:ident { $($variant:ident = $text:literal),* $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum $name {
            /// `true`.
            Yes,
            $(#[doc = concat!("`\"", $text, "\"`.")] $variant,)*
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                #[derive(Deserialize)]
                #[serde(untagged)]
                enum Repr {
                    Bool(bool),
                    Str(String),
                }
                match Repr::deserialize(d)? {
                    Repr::Bool(true) => Ok(Self::Yes),
                    $(Repr::Str(s) if s == $text => Ok(Self::$variant),)*
                    Repr::Bool(false) => Err(de::Error::custom(concat!(stringify!($name), " can't be false"))),
                    Repr::Str(s) => Err(de::Error::custom(format!("unknown {} {s:?}", stringify!($name)))),
                }
            }
        }

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                match self {
                    Self::Yes => s.serialize_bool(true),
                    $(Self::$variant => s.serialize_str($text),)*
                }
            }
        }
    };
}

// ------------------------------------------------------------------ pokedex

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EvoType {
    Trade,
    UseItem,
    LevelMove,
    LevelExtra,
    LevelFriendship,
    LevelHold,
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SpeciesAbilities {
    #[serde(rename = "0")]
    pub first: String,
    #[serde(rename = "1", default, skip_serializing_if = "Option::is_none")]
    pub second: Option<String>,
    #[serde(rename = "H", default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<String>,
    #[serde(rename = "S", default, skip_serializing_if = "Option::is_none")]
    pub special: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GenderRatio {
    #[serde(rename = "M")]
    pub m: f64,
    #[serde(rename = "F")]
    pub f: f64,
}

/// One species name, or several.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum OneOrMany {
    One(String),
    Many(Vec<String>),
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Species {
    pub num: i32,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_species: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forme: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_forme: Option<String>,
    /// From `data/text/pokedex.ts`: "Mega Venusaur".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forme_name: Option<String>,
    pub types: Vec<TypeName>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gender: Option<GenderName>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gender_ratio: Option<GenderRatio>,
    pub base_stats: StatsTable,
    pub abilities: SpeciesAbilities,
    pub heightm: f64,
    pub weightkg: f64,
    pub color: String,
    pub egg_groups: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prevo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evos: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evo_type: Option<EvoType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evo_level: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evo_item: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evo_move: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evo_condition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evo_region: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other_formes: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cosmetic_formes: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forme_order: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_item: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_ability: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battle_only: Option<OneOrMany>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changes_from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_gigantamax: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_hatch: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#gen: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mother: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
}

// -------------------------------------------------------------------- moves

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub enum MoveCategory {
    Physical,
    Special,
    Status,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MoveTarget {
    AdjacentAlly,
    AdjacentAllyOrSelf,
    AdjacentFoe,
    All,
    AllAdjacent,
    AllAdjacentFoes,
    Allies,
    AllySide,
    AllyTeam,
    Any,
    FoeSide,
    Normal,
    RandomNormal,
    Scripted,
    #[serde(rename = "self")]
    Self_,
}

/// Showdown's `MoveFlags` (`sim/dex-moves.ts`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MoveFlag {
    Allyanim,
    Bypasssub,
    Bite,
    Bullet,
    Cantusetwice,
    Charge,
    Contact,
    Dance,
    Defrost,
    Distance,
    Failcopycat,
    Failencore,
    Failinstruct,
    Failmefirst,
    Failmimic,
    Futuremove,
    Gravity,
    Heal,
    Metronome,
    Minimize,
    Mirror,
    Mustpressure,
    Noassist,
    Nonsky,
    Noparentalbond,
    Nosketch,
    Nosleeptalk,
    Pledgecombo,
    Powder,
    Protect,
    Pulse,
    Punch,
    Recharge,
    Reflectable,
    Slicing,
    Snatch,
    Sound,
    Wind,
}

/// Accuracy: a percentage, or `true` for moves that never miss.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Accuracy {
    AlwaysHits,
    Percent(u8),
}

impl<'de> Deserialize<'de> for Accuracy {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Repr {
            Bool(bool),
            Percent(u8),
        }
        match Repr::deserialize(d)? {
            Repr::Bool(true) => Ok(Accuracy::AlwaysHits),
            Repr::Bool(false) => Err(de::Error::custom("accuracy can't be false")),
            Repr::Percent(p) => Ok(Accuracy::Percent(p)),
        }
    }
}

impl Serialize for Accuracy {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            Accuracy::AlwaysHits => s.serialize_bool(true),
            Accuracy::Percent(p) => s.serialize_u8(*p),
        }
    }
}

/// Fixed damage: an amount, or the user's level.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Damage {
    Level,
    Fixed(u32),
}

impl<'de> Deserialize<'de> for Damage {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Repr {
            Fixed(u32),
            Str(String),
        }
        match Repr::deserialize(d)? {
            Repr::Fixed(n) => Ok(Damage::Fixed(n)),
            Repr::Str(s) if s == "level" => Ok(Damage::Level),
            Repr::Str(s) => Err(de::Error::custom(format!("unknown damage {s:?}"))),
        }
    }
}

impl Serialize for Damage {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            Damage::Level => s.serialize_str("level"),
            Damage::Fixed(n) => s.serialize_u32(*n),
        }
    }
}

true_or! {
    /// A one-hit KO move: `true`, or `"Ice"` for Sheer Cold.
    Ohko { Ice = "Ice" }
}

true_or! {
    /// A move that switches the user out: `true`, or a special kind.
    SelfSwitch { CopyVolatile = "copyvolatile", ShedTail = "shedtail" }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SelfDestruct {
    Always,
    IfHit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OverrideOffensivePokemon {
    Target,
    Source,
}

/// A fixed number of hits, or a range.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum MultiHit {
    Fixed(u8),
    Range(u8, u8),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub enum EffectType {
    Condition,
    Weather,
    Status,
    Terrain,
}

/// An effect a move, item or ability leaves behind (a volatile, side or field condition).
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Condition {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counter_max: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect_type: Option<EffectType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_copy: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handlers: Option<Box<ConditionHandlers>>,
}

/// What a secondary effect does to its user (upstream `HitEffect`).
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HitEffect {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub boosts: Option<BoostsTable>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<StatusId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volatile_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_condition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_condition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pseudo_weather: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terrain: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weather: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handlers: Option<Box<HitEffectHandlers>>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SecondaryEffect {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chance: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub boosts: Option<BoostsTable>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<StatusId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volatile_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_condition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_condition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pseudo_weather: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terrain: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weather: Option<String>,
    #[serde(rename = "self", default, skip_serializing_if = "Option::is_none")]
    pub self_: Option<HitEffect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handlers: Option<Box<SecondaryEffectHandlers>>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ZMove {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_power: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub boost: Option<BoostsTable>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MaxMove {
    pub base_power: u32,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SelfBoost {
    pub boosts: BoostsTable,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Move {
    pub num: i32,
    pub name: String,
    pub r#type: TypeName,
    pub category: MoveCategory,
    pub base_power: u32,
    pub accuracy: Accuracy,
    pub pp: u8,
    pub priority: i8,
    pub target: MoveTarget,
    pub flags: Flags<MoveFlag>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contest_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desc: Option<String>,
    pub short_desc: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub boosts: Option<BoostsTable>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<StatusId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volatile_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_condition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_condition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pseudo_weather: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terrain: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weather: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary: Option<SecondaryEffect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondaries: Option<Vec<SecondaryEffect>>,
    /// What the move does to its user (upstream, a SecondaryEffect).
    #[serde(rename = "self", default, skip_serializing_if = "Option::is_none")]
    pub self_: Option<SecondaryEffect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub self_boost: Option<SelfBoost>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<Condition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crit_ratio: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub will_crit: Option<bool>,
    /// Fraction of damage dealt: `(1, 2)` is half.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drain: Option<(u32, u32)>,
    /// Fraction of the user's max HP.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heal: Option<(u32, u32)>,
    /// Fraction of damage dealt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recoil: Option<(u32, u32)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multihit: Option<MultiHit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multiaccuracy: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub damage: Option<Damage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ohko: Option<Ohko>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selfdestruct: Option<SelfDestruct>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub self_switch: Option<SelfSwitch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub force_switch: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub breaks_protect: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stalling_move: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calls_move: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_crash_damage: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mind_blown_recoil: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub struggle_recoil: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_sheer_force_boost: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ignore_defensive: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ignore_evasion: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ignore_immunity: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub override_offensive_pokemon: Option<OverrideOffensivePokemon>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub override_offensive_stat: Option<StatIdExceptHp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub override_defensive_stat: Option<StatIdExceptHp>,
    #[serde(
        rename = "noPPBoosts",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub no_pp_boosts: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sleep_usable: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smart_target: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thaws_target: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tracks_target: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub z_move: Option<ZMove>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_move: Option<MaxMove>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handlers: Option<Box<MoveHandlers>>,
}

// ---------------------------------------------------------------- abilities

/// Showdown's `AbilityFlags` (`sim/dex-abilities.ts`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AbilityFlag {
    Breakable,
    Cantsuppress,
    Failroleplay,
    Failskillswap,
    Noentrain,
    Noreceiver,
    Notrace,
    Notransform,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Ability {
    pub num: i32,
    pub name: String,
    pub rating: f64,
    pub flags: Flags<AbilityFlag>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desc: Option<String>,
    pub short_desc: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suppress_weather: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<Condition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handlers: Option<Box<AbilityHandlers>>,
}

// -------------------------------------------------------------------- items

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Fling {
    pub base_power: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<StatusId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volatile_status: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct NaturalGift {
    pub base_power: u32,
    pub r#type: TypeName,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Item {
    pub num: i32,
    pub name: String,
    pub r#gen: u8,
    pub spritenum: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desc: Option<String>,
    pub short_desc: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fling: Option<Fling>,
    /// Base species name → Mega name: `{ "Abomasnow": "Abomasnow-Mega" }`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mega_stone: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_user: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_berry: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub natural_gift: Option<NaturalGift>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_choice: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_gem: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub boosts: Option<BoostsTable>,
    /// Judgment's type with this Plate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_plate: Option<TypeName>,
    /// Techno Blast's type with this Drive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_drive: Option<TypeName>,
    /// Multi-Attack's type with this Memory.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_memory: Option<TypeName>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<Condition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handlers: Option<Box<ItemHandlers>>,
}

// ------------------------------------------------------------- other tables

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Learnset {
    /// Sorted move ids.
    pub moves: Vec<String>,
}

/// How much damage a type takes from an attacking type.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(try_from = "u8", into = "u8")]
pub enum DamageTaken {
    Neutral,
    /// 2×.
    Weak,
    /// ½×.
    Resists,
    Immune,
}

impl TryFrom<u8> for DamageTaken {
    type Error = String;
    fn try_from(n: u8) -> Result<Self, String> {
        match n {
            0 => Ok(Self::Neutral),
            1 => Ok(Self::Weak),
            2 => Ok(Self::Resists),
            3 => Ok(Self::Immune),
            _ => Err(format!("unknown damageTaken {n}")),
        }
    }
}

impl From<DamageTaken> for u8 {
    fn from(d: DamageTaken) -> u8 {
        d as u8
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TypeChartEntry {
    /// How much damage this type takes from each attacking type.
    pub damage_taken: BTreeMap<TypeName, DamageTaken>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Nature {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plus: Option<StatIdExceptHp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minus: Option<StatIdExceptHp>,
}

// -------------------------------------------------- patches, regulations

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PatchInfo {
    pub id: PatchId,
    /// The game version a commit message states (`1.3.0`), if any.
    pub version: Option<String>,
    pub commits: Vec<String>,
    pub title: String,
    /// Regulations running on the `champions` mod at the patch's last commit.
    pub regulations: Vec<String>,
    /// Every file the patch's commits touched upstream.
    pub files: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ManifestTable {
    pub paths: Vec<String>,
    pub count: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ManifestHandlers {
    /// The sim files `handlers.json` is read from.
    pub paths: Vec<String>,
    /// The commits whose declarations it merges.
    pub commits: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Manifest {
    pub repository: String,
    pub commit: String,
    pub reviewed_through: String,
    pub tables: BTreeMap<String, ManifestTable>,
    pub handlers: ManifestHandlers,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Format {
    pub name: String,
    pub r#mod: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ruleset: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub banlist: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Whitelist {
    pub format: Format,
    /// Sorted ids of the species, abilities, items and moves the regulation allows.
    pub species: Vec<String>,
    pub abilities: Vec<String>,
    pub items: Vec<String>,
    pub moves: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub repository: String,
    pub commit: String,
    pub paths: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Regulation {
    /// "M-C".
    pub regulation: String,
    /// Every patch the regulation belongs to.
    pub patches: PatchRange,
    pub source: Source,
    pub versions: Vec<Version<Whitelist>>,
}
