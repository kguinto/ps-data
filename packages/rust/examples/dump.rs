//! Prints, as JSON, what the API answers for every recorded patch and a few
//! unrecorded ones: every resolved entity, every species' full learnset and
//! every regulation view. `packages/parity.ts` compares it with the JS
//! package's answers.

use serde_json::{Map, Value, json};

fn table<T: serde::Serialize>(
    entries: &std::collections::BTreeMap<&'static str, &'static T>,
) -> Value {
    Value::Object(
        entries
            .iter()
            .map(|(id, e)| (id.to_string(), serde_json::to_value(e).unwrap()))
            .collect(),
    )
}

fn main() {
    let mut ids: Vec<String> = ps_data::data()
        .patches
        .iter()
        .map(|p| p.id.to_string())
        .collect();
    ids.extend(["2026.5.1", "2026.10.1", "2027.1.1"].map(String::from));
    let mut out = Map::new();
    for id in ids {
        let p = ps_data::patch(id.parse().unwrap()).unwrap();
        let learnsets: Map<String, Value> = p
            .pokedex
            .keys()
            .map(|s| (s.to_string(), json!(p.learnset(s))))
            .collect();
        let regulations: Map<String, Value> = p
            .regulations
            .iter()
            .map(|name| {
                let reg = p.regulation(name).unwrap();
                let learnsets: Map<String, Value> = p
                    .pokedex
                    .keys()
                    .map(|s| (s.to_string(), json!(reg.learnset(s))))
                    .collect();
                let value = json!({
                    "patch": reg.patch().to_string(),
                    "patches": reg.patches.as_str(),
                    "whitelist": reg.whitelist,
                    "learnsets": learnsets,
                });
                (name.to_string(), value)
            })
            .collect();
        out.insert(
            id,
            json!({
                "info": p.info.id.to_string(),
                "regulations": p.regulations,
                "tables": {
                    "pokedex": table(&p.pokedex),
                    "abilities": table(&p.abilities),
                    "moves": table(&p.moves),
                    "items": table(&p.items),
                    "learnsets": table(&p.learnsets),
                    "typechart": table(&p.typechart),
                    "natures": table(&p.natures),
                },
                "learnsets": learnsets,
                "regulationViews": regulations,
            }),
        );
    }
    println!("{}", Value::Object(out));
}
