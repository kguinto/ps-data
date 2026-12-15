//! Bundles the repository's `data/` into one JSON file per table in OUT_DIR,
//! which `src/data.rs` embeds with `include_str!`.
//!
//! Each version `{ "patches": "…", …fields }` becomes
//! `{ "patches": "…", "data": { …fields } }`, so the typed structs can reject
//! unknown fields (serde can't combine `flatten` with `deny_unknown_fields`).
//!
//! Checks: every table directory holds exactly the number of files
//! `manifest.json` says, and every file's `id` matches its filename.
//!
//! It also generates `handlers.rs` from `handlers.json`: per kind, a struct
//! with one field per declared handler, typed with the constants it may be.
//!
//! The data directory is `../../data` from this crate, or `PS_DATA_DIR`.

use std::collections::BTreeMap;
use std::env;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};

const TABLES: [&str; 7] = [
    "pokedex",
    "abilities",
    "moves",
    "items",
    "learnsets",
    "typechart",
    "natures",
];

fn read(path: &Path) -> Value {
    let text =
        fs::read_to_string(path).unwrap_or_else(|e| panic!("reading {}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parsing {}: {e}", path.display()))
}

fn json_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("reading {}: {e}", dir.display()))
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    files.sort();
    files
}

/// `[{ patches, ...fields }]` → `[{ patches, data: { ...fields } }]`.
fn split_versions(versions: Value, what: &str) -> Value {
    let Value::Array(versions) = versions else {
        panic!("{what}: versions is not an array")
    };
    Value::Array(
        versions
            .into_iter()
            .map(|version| {
                let Value::Object(mut fields) = version else {
                    panic!("{what}: a version is not an object")
                };
                let patches = fields
                    .remove("patches")
                    .unwrap_or_else(|| panic!("{what}: a version has no patches"));
                json!({ "patches": patches, "data": Value::Object(fields) })
            })
            .collect(),
    )
}

fn main() {
    let dir = env::var_os("PS_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../data"));
    println!("cargo::rerun-if-env-changed=PS_DATA_DIR");
    println!("cargo::rerun-if-changed={}", dir.display());
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let write = |name: &str, value: &Value| {
        fs::write(
            out.join(format!("{name}.json")),
            serde_json::to_string(value).unwrap(),
        )
        .unwrap();
    };

    let mut manifest = read(&dir.join("manifest.json"));
    manifest.as_object_mut().unwrap().remove("$comment");
    let counts = manifest["tables"]
        .as_object()
        .expect("manifest.json has no tables")
        .clone();
    let mut listed: Vec<&str> = counts.keys().map(String::as_str).collect();
    listed.sort();
    let mut known = TABLES.to_vec();
    known.sort();
    assert_eq!(
        listed, known,
        "manifest.json lists different tables from the crate"
    );
    write("manifest", &manifest);
    write("patches", &read(&dir.join("patches.json")));

    for name in TABLES {
        let files = json_files(&dir.join(name));
        let count = counts[name]["count"].as_u64().unwrap();
        assert_eq!(
            files.len() as u64,
            count,
            "data/{name}/ has {} files; manifest.json says {count}",
            files.len()
        );
        let mut table = Map::new();
        for file in files {
            let Value::Object(mut entity) = read(&file) else {
                panic!("{} is not an object", file.display())
            };
            let id = entity
                .remove("id")
                .and_then(|id| id.as_str().map(String::from))
                .unwrap();
            assert_eq!(
                file.file_stem().unwrap().to_str(),
                Some(id.as_str()),
                "{} has id {id}",
                file.display()
            );
            let versions = entity.remove("versions").unwrap();
            assert!(
                entity.is_empty(),
                "{} has fields besides id and versions",
                file.display()
            );
            table.insert(
                id.clone(),
                split_versions(versions, &format!("{name}/{id}")),
            );
        }
        write(name, &Value::Object(table));
    }

    let mut regulations = Map::new();
    for file in json_files(&dir.join("regulations")) {
        let Value::Object(mut reg) = read(&file) else {
            panic!("{} is not an object", file.display())
        };
        reg.remove("$comment");
        let name = reg["regulation"].as_str().unwrap().to_owned();
        assert_eq!(
            file.file_stem().unwrap().to_str(),
            Some(name.as_str()),
            "{} is regulation {name}",
            file.display()
        );
        let versions = reg.remove("versions").unwrap();
        reg.insert(
            "versions".into(),
            split_versions(versions, &format!("regulations/{name}")),
        );
        regulations.insert(name, Value::Object(reg));
    }
    write("regulations", &Value::Object(regulations));

    fs::write(
        out.join("handlers.rs"),
        handlers_rs(&read(&dir.join("handlers.json"))),
    )
    .unwrap();
}

// ------------------------------------------------------------ handlers.rs

/// `onModifySpA` → `on_modify_sp_a`, `onModifySTAB` → `on_modify_stab`.
fn snake(name: &str) -> String {
    let chars: Vec<char> = name.chars().collect();
    let mut out = String::new();
    for (i, &c) in chars.iter().enumerate() {
        if c.is_ascii_uppercase() {
            let prev = i.checked_sub(1).map(|j| chars[j]);
            let next = chars.get(i + 1);
            let boundary = prev.is_some_and(|p| p.is_ascii_lowercase() || p.is_ascii_digit())
                || (prev.is_some_and(|p| p.is_ascii_uppercase())
                    && next.is_some_and(|n| n.is_ascii_lowercase()));
            if boundary {
                out.push('_');
            }
            out.push(c.to_ascii_lowercase());
        } else {
            out.push(c);
        }
    }
    out
}

/// `onFractionalPriority` → `OnFractionalPriority`; `secondaryEffect` → `SecondaryEffect`.
fn pascal(name: &str) -> String {
    let mut chars = name.chars();
    chars
        .next()
        .map(|c| c.to_ascii_uppercase().to_string() + chars.as_str())
        .unwrap_or_default()
}

/// A literal's enum variant: `false` → `False`, `-0.1` → `Minus0_1`, `"x"` → `StrX`.
fn variant(value: &Value) -> String {
    match value {
        Value::Bool(b) => if *b { "True" } else { "False" }.to_owned(),
        Value::Number(n) => {
            let text = n.to_string();
            let (sign, abs) = text
                .strip_prefix('-')
                .map_or(("N", text.as_str()), |abs| ("Minus", abs));
            format!("{sign}{}", abs.replace('.', "_"))
        }
        Value::String(s) => format!(
            "Str{}",
            pascal(
                &s.chars()
                    .filter(char::is_ascii_alphanumeric)
                    .collect::<String>()
            )
        ),
        other => panic!("handlers.json: unsupported constant {other}"),
    }
}

/// The Rust type of a handler's value, and the enum to generate for it, if any.
fn value_type(handler: &str, constants: &[Value], enums: &mut BTreeMap<String, String>) -> String {
    let types: Vec<&str> = constants
        .iter()
        .filter_map(|c| c.get("type").and_then(Value::as_str))
        .collect();
    let literals: Vec<&Value> = constants.iter().filter_map(|c| c.get("const")).collect();
    assert_eq!(
        types.len() + literals.len(),
        constants.len(),
        "handlers.json: {handler} has an unreadable constant"
    );
    match (types.as_slice(), literals.is_empty()) {
        ([], true) => return "NoValue".into(),
        (["boolean"], true) => return "bool".into(),
        (["string"], true) => return "String".into(),
        (["number"], true) => return "f64".into(),
        _ => {}
    }
    let name = format!("{}Value", pascal(handler));
    let mut code = String::new();
    let doc: Vec<String> = constants.iter().map(Value::to_string).collect();
    writeln!(
        code,
        "/// The constants `{handler}` may be: {}.",
        doc.join(", ")
    )
    .unwrap();
    writeln!(
        code,
        "#[derive(Clone, Debug, PartialEq)]\npub enum {name} {{"
    )
    .unwrap();
    for t in &types {
        let (v, ty) = match *t {
            "boolean" => ("Bool", "bool"),
            "number" => ("Number", "f64"),
            "string" => ("Str", "String"),
            other => panic!("handlers.json: unknown type {other}"),
        };
        writeln!(code, "    {v}({ty}),").unwrap();
    }
    for l in &literals {
        writeln!(code, "    /// `{l}`\n    {},", variant(l)).unwrap();
    }
    writeln!(code, "}}\n").unwrap();

    // Deserialize: from any matching JSON value.
    writeln!(code, "// The guards compare against the declared literals exactly.\n#[allow(clippy::redundant_guards)]").unwrap();
    writeln!(code, "impl<'de> Deserialize<'de> for {name} {{").unwrap();
    writeln!(
        code,
        "    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {{"
    )
    .unwrap();
    writeln!(code, "        match ConstRepr::deserialize(d)? {{").unwrap();
    for l in &literals {
        let pattern = match l {
            Value::Bool(b) => format!("ConstRepr::Bool({b})"),
            Value::Number(n) => format!("ConstRepr::Number(n) if n == {}f64", n),
            Value::String(s) => format!("ConstRepr::Str(s) if s == {s:?}"),
            _ => unreachable!(),
        };
        writeln!(code, "            {pattern} => Ok(Self::{}),", variant(l)).unwrap();
    }
    for t in &types {
        let arm = match *t {
            "boolean" => "ConstRepr::Bool(b) => Ok(Self::Bool(b)),",
            "number" => "ConstRepr::Number(n) => Ok(Self::Number(n)),",
            _ => "ConstRepr::Str(s) => Ok(Self::Str(s)),",
        };
        writeln!(code, "            {arm}").unwrap();
    }
    writeln!(code, "            other => Err(serde::de::Error::custom(format!(\"{{other:?}} isn't a constant {handler} may be\"))),").unwrap();
    writeln!(code, "        }}\n    }}\n}}\n").unwrap();

    // to_const, and Serialize through it.
    writeln!(
        code,
        "impl HandlerValue for {name} {{\n    fn to_const(&self) -> Const {{\n        match self {{"
    )
    .unwrap();
    for t in &types {
        let arm = match *t {
            "boolean" => "Self::Bool(b) => Const::Bool(*b),",
            "number" => "Self::Number(n) => Const::Number(*n),",
            _ => "Self::Str(s) => Const::Str(s.clone()),",
        };
        writeln!(code, "            {arm}").unwrap();
    }
    for l in &literals {
        let value = match l {
            Value::Bool(b) => format!("Const::Bool({b})"),
            Value::Number(n) => format!("Const::Number({n}f64)"),
            Value::String(s) => format!("Const::Str({s:?}.to_owned())"),
            _ => unreachable!(),
        };
        writeln!(code, "            Self::{} => {value},", variant(l)).unwrap();
    }
    writeln!(code, "        }}\n    }}\n}}\n").unwrap();
    writeln!(code, "impl Serialize for {name} {{").unwrap();
    writeln!(
        code,
        "    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {{"
    )
    .unwrap();
    writeln!(code, "        match self.to_const() {{").unwrap();
    writeln!(code, "            Const::Bool(b) => s.serialize_bool(b),").unwrap();
    writeln!(code, "            Const::Number(n) => s.serialize_f64(n),").unwrap();
    writeln!(code, "            Const::Str(v) => s.serialize_str(&v),").unwrap();
    writeln!(code, "        }}\n    }}\n}}").unwrap();

    if let Some(existing) = enums.get(&name) {
        assert_eq!(
            existing, &code,
            "handlers.json: {handler} may be different constants in different kinds"
        );
    }
    enums.insert(name.clone(), code);
    name
}

fn handlers_rs(file: &Value) -> String {
    let kinds = file["kinds"]
        .as_object()
        .expect("handlers.json has no kinds");
    let mut enums = BTreeMap::new();
    let mut structs = String::new();
    for (kind, spec) in kinds {
        let name = format!("{}Handlers", pascal(kind));
        let types: Vec<&str> = spec["types"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t.as_str().unwrap())
            .collect();
        let handlers = spec["handlers"].as_object().unwrap();
        let mut fields = Vec::new();
        let mut seen = BTreeMap::new();
        for (handler, constants) in handlers {
            let field = snake(handler);
            if let Some(other) = seen.insert(field.clone(), handler.clone()) {
                panic!("handlers.json: {other} and {handler} both become field {field}");
            }
            fields.push((
                handler.clone(),
                field,
                value_type(handler, constants.as_array().unwrap(), &mut enums),
            ));
        }

        writeln!(structs, "/// Handlers declared for {}: one field per handler, `None` when the entity has no data for it.", types.join(" and ")).unwrap();
        writeln!(
            structs,
            "#[derive(Clone, Default, PartialEq, Deserialize, Serialize)]"
        )
        .unwrap();
        writeln!(
            structs,
            "#[serde(deny_unknown_fields)]\npub struct {name} {{"
        )
        .unwrap();
        for (handler, field, ty) in &fields {
            writeln!(structs, "    #[serde(rename = {handler:?}, default, skip_serializing_if = \"Option::is_none\")]").unwrap();
            writeln!(structs, "    pub {field}: Option<Handler<{ty}>>,").unwrap();
        }
        writeln!(structs, "}}\n").unwrap();
        writeln!(structs, "impl {name} {{").unwrap();
        writeln!(
            structs,
            "    /// Every handler the entity has data for, by upstream name, in name order."
        )
        .unwrap();
        writeln!(
            structs,
            "    pub fn iter(&self) -> impl Iterator<Item = (&'static str, HandlerView)> + '_ {{"
        )
        .unwrap();
        writeln!(structs, "        [").unwrap();
        for (handler, field, _) in &fields {
            writeln!(
                structs,
                "            ({handler:?}, self.{field}.as_ref().map(Handler::view)),"
            )
            .unwrap();
        }
        writeln!(structs, "        ]\n        .into_iter()\n        .filter_map(|(name, h)| h.map(|h| (name, h)))\n    }}\n}}\n").unwrap();
        writeln!(structs, "impl fmt::Debug for {name} {{").unwrap();
        writeln!(
            structs,
            "    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {{"
        )
        .unwrap();
        writeln!(
            structs,
            "        f.debug_map().entries(self.iter()).finish()\n    }}\n}}\n"
        )
        .unwrap();
    }
    let mut out =
        String::from("// Generated from data/handlers.json by build.rs; do not edit.\n\n");
    for code in enums.values() {
        out.push_str(code);
        out.push('\n');
    }
    out.push_str(&structs);
    out
}
