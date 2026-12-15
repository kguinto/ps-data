//! A species' full learnset, as Showdown resolves it for the Champions mods
//! (`sim/dex-species.ts`, `getFullLearnset` and `learnsetParent`). Most formes
//! have no learnset of their own: Megas, battle-only formes and some
//! cosmetic-but-listed formes use their base species'.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use crate::types::{Learnset, OneOrMany, Species};

/// Showdown's `toID`: lowercase, alphanumerics only.
pub fn to_id(text: &str) -> String {
    text.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

/// `changesFrom` as Showdown's Species constructor fills it in: the data's
/// own, or else `battleOnly`, which for a Mega or Primal defaults to its base
/// species. Floette-Mega is battle-only from Floette-Eternal, so it changes
/// from Floette-Eternal, not Floette.
pub fn changes_from(species: &Species) -> Option<&str> {
    if let Some(from) = &species.changes_from {
        return Some(from);
    }
    match &species.battle_only {
        Some(OneOrMany::One(name)) => Some(name),
        Some(OneOrMany::Many(names)) => names.first().map(String::as_str),
        None => {
            let forme = species.forme.as_deref().unwrap_or("");
            if forme.contains("Mega") || forme == "Primal" {
                species.base_species.as_deref()
            } else {
                None
            }
        }
    }
}

/// Where Showdown looks next after a species that has a learnset (the
/// `checkingMoves` case of `learnsetParent`). In Champions mods a prevo is
/// never followed: learnsets there already list everything.
fn parent_after_learnset(species: &Species, pokedex: &BTreeMap<&str, &Species>) -> Option<String> {
    if species.prevo.is_some() {
        return None;
    }
    if let Some(from) = changes_from(species) {
        if species.base_species.as_deref() != Some("Kyurem") {
            return Some(to_id(from));
        }
    }
    // Formes like Cap Pikachu, without a prevo of their own, get their base
    // evolution line's root.
    let mut base = *pokedex.get(to_id(species.base_species.as_deref()?).as_str())?;
    base.prevo.as_ref()?;
    while let Some(prevo) = base
        .prevo
        .as_deref()
        .and_then(|p| pokedex.get(to_id(p).as_str()))
    {
        base = prevo;
    }
    Some(to_id(&base.name))
}

/// Every move id `species_id` can learn: its own learnset plus those Showdown
/// chains to, sorted. `None` if the species doesn't exist or no learnset is
/// found for it.
///
/// Without a learnset of its own, a forme uses its `changesFrom` (see
/// [`changes_from`]) or else its `baseSpecies`; a base species without one
/// uses its prevo's. After a learnset is found, the chain continues only
/// through `changesFrom` (not for Kyurem) or, for a forme without a prevo
/// whose base species has one, the root of that evolution line.
pub fn full_learnset<'a>(
    species_id: &str,
    pokedex: &BTreeMap<&str, &Species>,
    learnsets: &BTreeMap<&str, &'a Learnset>,
) -> Option<Vec<&'a str>> {
    let mut moves = BTreeSet::new();
    let mut found = false;
    let mut seen = HashSet::new();
    let mut id = Some(species_id.to_owned());
    while let Some(current) = id.take() {
        if !seen.insert(current.clone()) {
            break;
        }
        let Some(species) = pokedex.get(current.as_str()) else {
            break;
        };
        if let Some(own) = learnsets.get(current.as_str()) {
            found = true;
            moves.extend(own.moves.iter().map(String::as_str));
            id = parent_after_learnset(species, pokedex);
            continue;
        }
        let parent = changes_from(species)
            .or(species.base_species.as_deref())
            .unwrap_or(&species.name);
        if parent != species.name {
            id = Some(to_id(parent));
        } else if let Some(prevo) = species
            .prevo
            .as_deref()
            .filter(|p| learnsets.contains_key(to_id(p).as_str()))
        {
            id = Some(to_id(prevo));
        }
    }
    found.then(|| moves.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{GenderName, SpeciesAbilities, StatsTable, TypeName};

    fn species(name: &str) -> Species {
        Species {
            num: 1,
            name: name.into(),
            base_species: None,
            forme: None,
            base_forme: None,
            forme_name: None,
            types: vec![TypeName::Normal],
            gender: Some(GenderName::N),
            gender_ratio: None,
            base_stats: StatsTable {
                hp: 1,
                atk: 1,
                def: 1,
                spa: 1,
                spd: 1,
                spe: 1,
            },
            abilities: SpeciesAbilities {
                first: "Run Away".into(),
                second: None,
                hidden: None,
                special: None,
            },
            heightm: 1.0,
            weightkg: 1.0,
            color: "Red".into(),
            egg_groups: vec![],
            prevo: None,
            evos: None,
            evo_type: None,
            evo_level: None,
            evo_item: None,
            evo_move: None,
            evo_condition: None,
            evo_region: None,
            other_formes: None,
            cosmetic_formes: None,
            forme_order: None,
            required_item: None,
            required_ability: None,
            battle_only: None,
            changes_from: None,
            can_gigantamax: None,
            can_hatch: None,
            r#gen: None,
            mother: None,
            tags: None,
        }
    }

    fn forme(name: &str, base: &str, f: impl FnOnce(&mut Species)) -> Species {
        let mut s = species(name);
        s.base_species = Some(base.into());
        f(&mut s);
        s
    }

    fn learn(moves: &[&str]) -> Learnset {
        Learnset {
            moves: moves.iter().map(|m| m.to_string()).collect(),
        }
    }

    fn resolve(dex: &[Species], learnsets: &[(&str, Learnset)], id: &str) -> Option<Vec<String>> {
        let ids: Vec<String> = dex.iter().map(|s| to_id(&s.name)).collect();
        let pokedex: BTreeMap<&str, &Species> = ids.iter().map(String::as_str).zip(dex).collect();
        let learnsets: BTreeMap<&str, &Learnset> = learnsets.iter().map(|(k, v)| (*k, v)).collect();
        full_learnset(id, &pokedex, &learnsets).map(|m| m.into_iter().map(String::from).collect())
    }

    #[test]
    fn own_learnset() {
        let dex = [species("Venusaur")];
        assert_eq!(
            resolve(&dex, &[("venusaur", learn(&["b", "a"]))], "venusaur").unwrap(),
            ["a", "b"]
        );
    }

    #[test]
    fn megas_and_battle_only_formes_use_their_base() {
        let dex = [
            species("Venusaur"),
            forme("Venusaur-Mega", "Venusaur", |s| {
                s.forme = Some("Mega".into())
            }),
            species("Aegislash"),
            forme("Aegislash-Blade", "Aegislash", |s| {
                s.battle_only = Some(OneOrMany::One("Aegislash".into()))
            }),
        ];
        let ls = [
            ("venusaur", learn(&["gigadrain"])),
            ("aegislash", learn(&["kingsshield"])),
        ];
        assert_eq!(resolve(&dex, &ls, "venusaurmega").unwrap(), ["gigadrain"]);
        assert_eq!(
            resolve(&dex, &ls, "aegislashblade").unwrap(),
            ["kingsshield"]
        );
    }

    #[test]
    fn battle_only_before_base_species() {
        let dex = [
            species("Floette"),
            forme("Floette-Eternal", "Floette", |s| {
                s.forme = Some("Eternal".into())
            }),
            forme("Floette-Mega", "Floette", |s| {
                s.forme = Some("Mega".into());
                s.battle_only = Some(OneOrMany::One("Floette-Eternal".into()));
            }),
        ];
        assert_eq!(
            resolve(
                &dex,
                &[("floetteeternal", learn(&["lightofruin"]))],
                "floettemega"
            )
            .unwrap(),
            ["lightofruin"]
        );
    }

    #[test]
    fn battle_only_list_uses_its_first_entry() {
        // Showdown's Necrozma-Ultra; no Champions species has a list today.
        let ultra = forme("Necrozma-Ultra", "Necrozma", |s| {
            s.forme = Some("Ultra".into());
            s.battle_only = Some(OneOrMany::Many(vec![
                "Necrozma-Dawn-Wings".into(),
                "Necrozma-Dusk-Mane".into(),
            ]));
        });
        assert_eq!(changes_from(&ultra), Some("Necrozma-Dawn-Wings"));

        let dex = [
            species("Necrozma"),
            forme("Necrozma-Dusk-Mane", "Necrozma", |s| {
                s.changes_from = Some("Necrozma".into())
            }),
            forme("Necrozma-Dawn-Wings", "Necrozma", |s| {
                s.changes_from = Some("Necrozma".into())
            }),
            ultra,
        ];
        let ls = [
            ("necrozma", learn(&["photongeyser"])),
            ("necrozmaduskmane", learn(&["sunsteelstrike"])),
            ("necrozmadawnwings", learn(&["moongeistbeam"])),
        ];
        assert_eq!(
            resolve(&dex, &ls, "necrozmaultra").unwrap(),
            ["moongeistbeam", "photongeyser"]
        );
    }

    #[test]
    fn changes_from_continues_after_a_learnset_except_kyurem() {
        let dex = [
            species("Rotom"),
            forme("Rotom-Wash", "Rotom", |s| {
                s.changes_from = Some("Rotom".into())
            }),
            species("Kyurem"),
            forme("Kyurem-White", "Kyurem", |s| {
                s.changes_from = Some("Kyurem".into())
            }),
        ];
        let ls = [
            ("rotom", learn(&["thunderbolt"])),
            ("rotomwash", learn(&["hydropump"])),
            ("kyurem", learn(&["glaciate"])),
            ("kyuremwhite", learn(&["iceburn"])),
        ];
        assert_eq!(
            resolve(&dex, &ls, "rotomwash").unwrap(),
            ["hydropump", "thunderbolt"]
        );
        assert_eq!(resolve(&dex, &ls, "kyuremwhite").unwrap(), ["iceburn"]);
    }

    #[test]
    fn prevos() {
        let mut ivysaur = species("Ivysaur");
        ivysaur.prevo = Some("Bulbasaur".into());
        let dex = [ivysaur, species("Bulbasaur")];
        let both = [
            ("ivysaur", learn(&["razorleaf"])),
            ("bulbasaur", learn(&["tackle"])),
        ];
        assert_eq!(
            resolve(&dex, &both, "ivysaur").unwrap(),
            ["razorleaf"],
            "never followed after a learnset"
        );
        assert_eq!(
            resolve(&dex, &[("bulbasaur", learn(&["tackle"]))], "ivysaur").unwrap(),
            ["tackle"]
        );
    }

    #[test]
    fn cap_pikachu_gets_its_lines_root() {
        let mut pikachu = species("Pikachu");
        pikachu.prevo = Some("Pichu".into());
        let dex = [
            species("Pichu"),
            pikachu,
            forme("Pikachu-Original", "Pikachu", |_| {}),
        ];
        let ls = [
            ("pikachuoriginal", learn(&["thunderbolt"])),
            ("pichu", learn(&["nastyplot"])),
            ("pikachu", learn(&["surf"])),
        ];
        assert_eq!(
            resolve(&dex, &ls, "pikachuoriginal").unwrap(),
            ["nastyplot", "thunderbolt"]
        );
    }

    #[test]
    fn missing_and_loops() {
        assert_eq!(resolve(&[], &[], "missingno"), None);
        assert_eq!(resolve(&[species("Floette")], &[], "floette"), None);
        let dex = [forme("A-B", "A-C", |_| {}), forme("A-C", "A-B", |_| {})];
        assert_eq!(resolve(&dex, &[], "ab"), None);
    }

    #[test]
    fn ids() {
        assert_eq!(to_id("Floette-Eternal"), "floetteeternal");
        assert_eq!(to_id("Farfetch’d"), "farfetchd");
    }
}
