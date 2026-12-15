//! Pokémon Showdown's Champions data, versioned by game patch, with VGC
//! regulation whitelists.
//!
//! ```
//! let p = ps_data::patch("2026.9.9".parse()?)?;
//! assert_eq!(p.moves["rockslide"].accuracy, ps_data::Accuracy::Percent(90));
//! assert_eq!(ps_data::latest().moves["rockslide"].accuracy, ps_data::Accuracy::Percent(95));
//!
//! // A regulation view borrows its patch.
//! let now = ps_data::latest();
//! let mc = now.regulation("M-C").unwrap();
//! assert!(mc.learnset("venusaur").unwrap().contains(&"gigadrain"));
//! # Ok::<(), ps_data::Error>(())
//! ```
//!
//! [`data`] holds the raw versioned tables, for anything that needs the
//! history itself. The data is embedded at compile time from the repository's
//! `data/` and parsed on first use.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::sync::OnceLock;

pub mod handlers;
mod learnset;
mod range;
mod types;

pub use learnset::{changes_from, to_id};
pub use range::{PatchId, PatchRange};
pub use types::*;

/// Errors from reading patch ids and ranges, or asking for a patch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    /// Not `YYYY.M.D`.
    InvalidPatchId(String),
    /// Not a range the sync writes.
    InvalidRange(String),
    /// Older than the first patch.
    BeforeFirstPatch { id: PatchId, first: PatchId },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::InvalidPatchId(s) => write!(f, "not a patch id (YYYY.M.D): {s:?}"),
            Error::InvalidRange(s) => write!(f, "can't read patch range {s:?}"),
            Error::BeforeFirstPatch { id, first } => {
                write!(f, "patch {id} is older than the first patch, {first}")
            }
        }
    }
}

impl std::error::Error for Error {}

/// Everything in `data/`.
#[derive(Debug)]
pub struct Data {
    /// Where the data comes from: the upstream repository and commit, and each table's source files.
    pub manifest: Manifest,
    /// The game patches, oldest first.
    pub patches: Vec<PatchInfo>,
    pub pokedex: Table<Species>,
    pub abilities: Table<Ability>,
    pub moves: Table<Move>,
    pub items: Table<Item>,
    pub learnsets: Table<Learnset>,
    pub typechart: Table<TypeChartEntry>,
    pub natures: Table<Nature>,
    /// Every regulation's whitelists, by name ("M-C").
    pub regulations: BTreeMap<String, Regulation>,
}

macro_rules! embedded {
    ($name:literal) => {{
        let json = include_str!(concat!(env!("OUT_DIR"), "/", $name, ".json"));
        serde_json::from_str(json)
            .unwrap_or_else(|e| panic!("data/{} doesn't fit the types: {e}", $name))
    }};
}

/// All the data, parsed on first use.
pub fn data() -> &'static Data {
    static DATA: OnceLock<Data> = OnceLock::new();
    DATA.get_or_init(|| Data {
        manifest: embedded!("manifest"),
        patches: embedded!("patches"),
        pokedex: embedded!("pokedex"),
        abilities: embedded!("abilities"),
        moves: embedded!("moves"),
        items: embedded!("items"),
        learnsets: embedded!("learnsets"),
        typechart: embedded!("typechart"),
        natures: embedded!("natures"),
        regulations: embedded!("regulations"),
    })
}

/// The version of an entity that covers patch `id`, or `None` if it doesn't exist in that patch.
pub fn version_for<T>(versions: &[Version<T>], id: PatchId) -> Option<&Version<T>> {
    versions.iter().find(|v| v.patches.contains(id))
}

fn resolve<T>(table: &'static Table<T>, id: PatchId) -> BTreeMap<&'static str, &'static T> {
    table
        .iter()
        .filter_map(|(key, versions)| version_for(versions, id).map(|v| (key.as_str(), &v.data)))
        .collect()
}

/// The game as of one patch: each table holds the version of every entity that exists in it.
#[derive(Clone, Debug)]
pub struct Patch {
    pub id: PatchId,
    /// The newest recorded patch at or before `id`.
    pub info: &'static PatchInfo,
    pub pokedex: BTreeMap<&'static str, &'static Species>,
    pub abilities: BTreeMap<&'static str, &'static Ability>,
    pub moves: BTreeMap<&'static str, &'static Move>,
    pub items: BTreeMap<&'static str, &'static Item>,
    /// Each species' own learnset. Most formes have none; use [`Patch::learnset`] for the full list.
    pub learnsets: BTreeMap<&'static str, &'static Learnset>,
    pub typechart: BTreeMap<&'static str, &'static TypeChartEntry>,
    pub natures: BTreeMap<&'static str, &'static Nature>,
    /// Names of the regulations played in this patch.
    pub regulations: Vec<&'static str>,
}

/// The game as of patch `id`. Any date from the first patch on works, so a
/// patch released after the data was synced reads as the newest one.
pub fn patch(id: PatchId) -> Result<Patch, Error> {
    let data = data();
    let info = data
        .patches
        .iter()
        .rev()
        .find(|p| p.id <= id)
        .ok_or(Error::BeforeFirstPatch {
            id,
            first: data.patches[0].id,
        })?;
    Ok(Patch {
        id,
        info,
        pokedex: resolve(&data.pokedex, id),
        abilities: resolve(&data.abilities, id),
        moves: resolve(&data.moves, id),
        items: resolve(&data.items, id),
        learnsets: resolve(&data.learnsets, id),
        typechart: resolve(&data.typechart, id),
        natures: resolve(&data.natures, id),
        regulations: data
            .regulations
            .values()
            .filter(|r| r.patches.contains(id))
            .map(|r| r.regulation.as_str())
            .collect(),
    })
}

/// The game as of the newest patch.
pub fn latest() -> Patch {
    patch(data().patches.last().expect("data has no patches").id).expect("the newest patch exists")
}

impl Patch {
    /// Every move `species_id` can learn in this patch, sorted. A forme
    /// without a learnset of its own uses its base species' (Megas,
    /// battle-only formes), as Showdown does. `None` if the species doesn't
    /// exist in this patch or has no learnset.
    pub fn learnset(&self, species_id: &str) -> Option<Vec<&'static str>> {
        learnset::full_learnset(species_id, &self.pokedex, &self.learnsets)
    }

    /// A regulation's whitelist in this patch, or `None` if it isn't played in this patch.
    pub fn regulation(&self, name: &str) -> Option<RegulationView<'_>> {
        let reg = data().regulations.get(name)?;
        if !reg.patches.contains(self.id) {
            return None;
        }
        let version = version_for(&reg.versions, self.id)?;
        let set = |ids: &'static [String]| ids.iter().map(String::as_str).collect();
        Some(RegulationView {
            name: &reg.regulation,
            patches: &version.patches,
            whitelist: &version.data,
            species: set(&version.data.species),
            abilities: set(&version.data.abilities),
            items: set(&version.data.items),
            moves: set(&version.data.moves),
            patch: self,
        })
    }
}

/// A regulation's whitelist in one patch.
#[derive(Clone, Debug)]
pub struct RegulationView<'p> {
    /// "M-C".
    pub name: &'static str,
    /// The patches this whitelist version covers.
    pub patches: &'static PatchRange,
    pub whitelist: &'static Whitelist,
    species: BTreeSet<&'static str>,
    abilities: BTreeSet<&'static str>,
    items: BTreeSet<&'static str>,
    moves: BTreeSet<&'static str>,
    patch: &'p Patch,
}

impl RegulationView<'_> {
    /// The patch this view is for.
    pub fn patch(&self) -> PatchId {
        self.patch.id
    }

    pub fn format(&self) -> &'static Format {
        &self.whitelist.format
    }

    pub fn allows_species(&self, id: &str) -> bool {
        self.species.contains(id)
    }

    pub fn allows_ability(&self, id: &str) -> bool {
        self.abilities.contains(id)
    }

    pub fn allows_item(&self, id: &str) -> bool {
        self.items.contains(id)
    }

    pub fn allows_move(&self, id: &str) -> bool {
        self.moves.contains(id)
    }

    /// The moves `species_id` can use in this regulation: its full learnset
    /// in the patch (see [`Patch::learnset`]), limited to the regulation's
    /// moves. `None` if the regulation doesn't allow the species or it has no
    /// learnset.
    pub fn learnset(&self, species_id: &str) -> Option<Vec<&'static str>> {
        if !self.allows_species(species_id) {
            return None;
        }
        let all = self.patch.learnset(species_id)?;
        Some(all.into_iter().filter(|m| self.moves.contains(m)).collect())
    }
}

#[cfg(test)]
mod tests {
    // The embedded data never hits these cases (every allowed species has a
    // learnset, and every learnset move is in its regulations' whitelists),
    // so they start from the real data and change one thing.
    use super::*;

    #[test]
    fn regulation_learnset_is_none_for_an_allowed_species_without_one() {
        let p = latest();
        let mut bare = p.clone();
        bare.learnsets.clear();
        let reg = RegulationView {
            patch: &bare,
            ..p.regulation("M-C").unwrap()
        };
        assert!(reg.allows_species("venusaur"));
        assert_eq!(bare.learnset("venusaur"), None);
        assert_eq!(reg.learnset("venusaur"), None);
    }

    #[test]
    fn regulation_learnset_drops_moves_the_regulation_doesnt_allow() {
        let p = latest();
        let mut reg = p.regulation("M-C").unwrap();
        let full = p.learnset("venusaur").unwrap();
        assert_eq!(reg.learnset("venusaur").as_ref(), Some(&full));

        let dropped = [full[0], full[full.len() - 1]];
        for m in dropped {
            reg.moves.remove(m);
        }
        let allowed = reg.learnset("venusaur").unwrap();
        let expected: Vec<_> = full.into_iter().filter(|m| !dropped.contains(m)).collect();
        assert_eq!(allowed, expected);
        assert!(
            dropped
                .iter()
                .all(|m| !reg.allows_move(m) && !allowed.contains(m))
        );
    }
}
