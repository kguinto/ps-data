//! Against the embedded data. Expected values are from the README and the
//! sync's preview (Rock Slide 90/30 → 95/20 in 2026.12.2, and so on); they
//! match packages/js/test/index.test.ts.

use ps_data::handlers::{Const, OnFractionalPriorityValue};
use ps_data::{Accuracy, DamageTaken, Error, PatchId, TypeName, data, latest, patch, version_for};
use serde_json::Value;

fn id(s: &str) -> PatchId {
    s.parse().unwrap()
}

/// Numbers compared as f64, so `4` and `4.0` match.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same(a, b))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

macro_rules! round_trip {
    ($($name:ident),*) => {$(
        let original: Value = serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/", stringify!($name), ".json"))).unwrap();
        let typed = serde_json::to_value(&data().$name).unwrap();
        assert!(same(&original, &typed), "{} doesn't survive a round trip through the types", stringify!($name));
    )*};
}

#[test]
fn every_table_parses_and_round_trips_through_the_types() {
    round_trip!(
        manifest,
        patches,
        pokedex,
        abilities,
        moves,
        items,
        learnsets,
        typechart,
        natures,
        regulations
    );
}

#[test]
fn has_every_table_with_the_manifest_counts() {
    let d = data();
    let counts = [
        ("pokedex", d.pokedex.len()),
        ("abilities", d.abilities.len()),
        ("moves", d.moves.len()),
        ("items", d.items.len()),
        ("learnsets", d.learnsets.len()),
        ("typechart", d.typechart.len()),
        ("natures", d.natures.len()),
    ];
    for (name, count) in counts {
        assert_eq!(d.manifest.tables[name].count, count, "{name}");
    }
    let ids: Vec<String> = d.patches.iter().map(|p| p.id.to_string()).collect();
    assert_eq!(ids, ["2026.4.11", "2026.6.17", "2026.9.9", "2026.12.2"]);
    assert_eq!(
        d.regulations.keys().collect::<Vec<_>>(),
        ["M-A", "M-B", "M-C", "M-D"]
    );
}

#[test]
fn version_for_picks_the_version_covering_a_patch() {
    let rockslide = &data().moves["rockslide"];
    let accuracy = |p: &str| version_for(rockslide, id(p)).map(|v| v.data.accuracy);
    assert_eq!(accuracy("2026.9.9"), Some(Accuracy::Percent(90)));
    assert_eq!(accuracy("2026.12.1"), Some(Accuracy::Percent(90)));
    assert_eq!(accuracy("2026.12.2"), Some(Accuracy::Percent(95)));
    assert_eq!(accuracy("2027.6.1"), Some(Accuracy::Percent(95)));
}

#[test]
fn patch_resolves_every_table() {
    let p = patch(id("2026.9.9")).unwrap();
    assert_eq!(p.moves["rockslide"].accuracy, Accuracy::Percent(90));
    assert_eq!(
        p.moves["rockslide"].secondary.as_ref().unwrap().chance,
        Some(30)
    );
    assert_eq!(latest().moves["rockslide"].accuracy, Accuracy::Percent(95));
    assert_eq!(
        latest().typechart["fire"].damage_taken[&TypeName::Water],
        DamageTaken::Weak
    );
    // Tables hold everything in the game data; legality is the regulation's.
    let first = patch(id("2026.4.11")).unwrap();
    assert!(first.moves.contains_key("makeitrain"));
    assert!(
        !first.regulation("M-A").unwrap().allows_move("makeitrain"),
        "Make It Rain arrived in 1.1.0"
    );
    assert!(
        patch(id("2026.6.17"))
            .unwrap()
            .regulation("M-B")
            .unwrap()
            .allows_move("makeitrain")
    );
}

#[test]
fn handlers_are_typed_per_kind() {
    let p = latest();
    let flame_orb = p.items["flameorb"].handlers.as_ref().unwrap();
    let residual = flame_orb.on_residual.as_ref().unwrap();
    assert_eq!((residual.order, residual.sub_order), (Some(28), Some(3)));
    assert_eq!(residual.value, None);

    let armor = p.abilities["battlearmor"].handlers.as_ref().unwrap();
    assert_eq!(armor.on_critical_hit.as_ref().unwrap().value, Some(false));

    let stall = p.abilities["stall"].handlers.as_ref().unwrap();
    assert_eq!(
        stall.on_fractional_priority.as_ref().unwrap().value,
        Some(OnFractionalPriorityValue::Minus0_1)
    );

    let condition = p.moves["aquaring"]
        .condition
        .as_ref()
        .unwrap()
        .handlers
        .as_ref()
        .unwrap();
    assert_eq!(condition.on_residual.as_ref().unwrap().order, Some(6));

    let uproar = p.moves["uproar"]
        .condition
        .as_ref()
        .unwrap()
        .handlers
        .as_ref()
        .unwrap();
    let all: Vec<_> = uproar.iter().collect();
    assert!(
        all.iter()
            .any(|(name, h)| *name == "onLockMove" && h.value == Some(Const::Str("uproar".into())))
    );
    assert!(
        all.windows(2).all(|w| w[0].0 < w[1].0),
        "iter is in name order"
    );
}

#[test]
fn handler_types_reject_what_the_declarations_dont_allow() {
    use ps_data::handlers::{AbilityHandlers, MoveHandlers};
    assert!(
        serde_json::from_str::<AbilityHandlers>(r#"{"onCriticalHit":{"value":"no"}}"#).is_err()
    );
    assert!(
        serde_json::from_str::<AbilityHandlers>(r#"{"onFractionalPriority":{"value":-0.3}}"#)
            .is_err()
    );
    assert!(serde_json::from_str::<AbilityHandlers>(r#"{"onResidual":{"value":1}}"#).is_err());
    assert!(serde_json::from_str::<MoveHandlers>(r#"{"onRestart":{"priority":1}}"#).is_err());
    assert!(serde_json::from_str::<MoveHandlers>(r#"{"onTryHitSide":{"value":true}}"#).is_err());
    assert!(serde_json::from_str::<MoveHandlers>(r#"{"onHit":{"value":true,"extra":1}}"#).is_err());
    assert!(serde_json::from_str::<MoveHandlers>(r#"{"onHit":{"value":true}}"#).is_ok());
}

#[test]
fn unrecorded_patch_ids_read_as_the_recorded_patch_in_effect() {
    let p = patch(id("2026.10.1")).unwrap();
    assert_eq!(p.info.id, id("2026.9.9"));
    assert_eq!(p.moves["rockslide"].accuracy, Accuracy::Percent(90));
    assert_eq!(patch(id("2027.1.1")).unwrap().info.id, id("2026.12.2"));
}

#[test]
fn bad_ids_and_patches_before_the_first() {
    assert!(matches!(
        "2026.04.11".parse::<PatchId>(),
        Err(Error::InvalidPatchId(_))
    ));
    assert_eq!(
        patch(id("2026.1.1")).unwrap_err(),
        Error::BeforeFirstPatch {
            id: id("2026.1.1"),
            first: id("2026.4.11")
        }
    );
}

#[test]
fn lists_the_regulations_played_in_each_patch() {
    let regs = |p: &str| patch(id(p)).unwrap().regulations;
    assert_eq!(regs("2026.4.11"), ["M-A"]);
    assert_eq!(regs("2026.6.17"), ["M-B"]);
    assert_eq!(regs("2026.9.9"), ["M-C"]);
    assert_eq!(regs("2026.12.2"), ["M-C", "M-D"]);
}

#[test]
fn formes_without_a_learnset_use_their_base_species() {
    let p = latest();
    assert!(!p.learnsets.contains_key("venusaurmega"));
    assert_eq!(p.learnset("venusaurmega"), p.learnset("venusaur"));
    assert_eq!(p.learnset("aegislashblade"), p.learnset("aegislash"));
    assert_eq!(p.learnset("floettemega"), p.learnset("floetteeternal"));
    let own: Vec<&str> = p.learnsets["venusaur"]
        .moves
        .iter()
        .map(String::as_str)
        .collect();
    assert_eq!(p.learnset("venusaur").unwrap(), own);
}

#[test]
fn learnsets_follow_the_patch() {
    // 2026.12.2 taught Beedrill Roost.
    assert!(
        !patch(id("2026.9.9"))
            .unwrap()
            .learnset("beedrill")
            .unwrap()
            .contains(&"roost")
    );
    assert!(latest().learnset("beedrill").unwrap().contains(&"roost"));
}

#[test]
fn every_allowed_species_has_a_learnset_of_moves_in_the_patch() {
    for info in &data().patches {
        let p = patch(info.id).unwrap();
        for name in &p.regulations {
            let reg = p.regulation(name).unwrap();
            for species in &reg.whitelist.species {
                let moves = p
                    .learnset(species)
                    .unwrap_or_else(|| panic!("{} {name}: {species} has no learnset", info.id));
                assert!(!moves.is_empty());
                for m in moves {
                    assert!(
                        p.moves.contains_key(m),
                        "{}: {species} learns unknown {m}",
                        info.id
                    );
                }
                let allowed = reg.learnset(species).unwrap();
                assert!(allowed.iter().all(|m| reg.allows_move(m)));
            }
        }
    }
}

#[test]
fn regulations_by_patch() {
    assert!(latest().regulation("M-A").is_none());
    assert!(latest().regulation("M-Z").is_none());
    let first = patch(id("2026.4.11")).unwrap();
    let ma = first.regulation("M-A").unwrap();
    assert_eq!(ma.name, "M-A");
    let banned = first
        .pokedex
        .keys()
        .find(|s| !ma.allows_species(s))
        .unwrap();
    assert_eq!(ma.learnset(banned), None);

    let p = latest();
    let mc = p.regulation("M-C").unwrap();
    assert_eq!(mc.patch(), id("2026.12.2"));
    assert_eq!(mc.format().name, "[Gen 9 Champions] VGC 2026 Reg M-C");
    assert!(mc.allows_species("venusaur"));
    let before = patch(id("2026.9.9")).unwrap();
    assert_ne!(before.regulation("M-C").unwrap().patches, mc.patches);
}
