# ps-data

JSON snapshots of the Pokémon Showdown data tables for the Champions format.
Game data is versioned by **game patch**. Legality is versioned per **VGC
regulation**, and within a regulation by patch too.

`data/` is laid out for the sync and for reviewing its output, not for
consumers. Use the packages built from it instead (see [Packages](#packages)):
a JS/TS package in `packages/js` and a Rust crate in `packages/rust`, both
named `ps-data` and neither published to a registry yet.

## Output

```
data/
  manifest.json                                 # repository, synced commit, per-table sources
  patches.json                                  # the patch list
  handlers.json                                 # declared handlers per kind (see Handlers)
  pokedex/      bulbasaur.json  …               # one file per entity, versioned by patch
  abilities/    adaptability.json  …
  moves/        rockslide.json  …
  items/        abomasite.json  …
  learnsets/    venusaur.json  …
  typechart/    fire.json  …
  natures/      adamant.json  …
  regulations/
    M-A.json  M-B.json  M-C.json  M-D.json      # whitelists, one file each
```

One file per entity means a patch PR lists exactly the entities the patch
changed, and `git log data/moves/rockslide.json` is that move's patch history.

### Entity files

`data/<table>/<id>.json`:

```json
{
  "id": "rockslide",
  "versions": [
    { "patches": "<2026.12.2", "accuracy": 90, "secondary": { "chance": 30, "volatileStatus": "flinch" }, "…": "…" },
    { "patches": ">=2026.12.2", "accuracy": 95, "secondary": { "chance": 20, "volatileStatus": "flinch" }, "…": "…" }
  ]
}
```

- `versions` is always an array, oldest first. Each version says which patches
  it covers as a semver range (see [Patches](#patches)).
- Learnset versions hold `moves`, a sorted list of move IDs.
- `id` is the Showdown ID and the filename. The sync checks that every ID is
  `[a-z0-9]+` and not a reserved Windows name (`con`, `aux`, `nul`, `com1`…).
- There is no per-file provenance. That lives in `manifest.json` and
  `patches.json`.

To find an entity's data in a patch:

```ts
entry.versions.find((v) => semver.satisfies(patchId, v.patches));
```

No version means the entity doesn't exist in that patch.

### `manifest.json`

`repository`, the synced `commit`, and per table the source `paths` read at the synced commit and the `count` of entity files. The count
lets anything that reads a table directory check that it found every file.
`handlers` lists the `sim/` files `handlers.json` is read from and the
commits whose declarations it merges.

### Tables

| Table | Base | Mod file (every mod in the chain, if present) | Text | Transform |
|---|---|---|---|---|
| `pokedex` | `data/pokedex.ts` | `pokedex.ts` | `data/text/pokedex.ts` | cosmetic-forme stubs dropped, `formeName` added |
| `abilities` | `data/abilities.ts` | `abilities.ts` | `data/text/abilities.ts` | |
| `moves` | `data/moves.ts` | `moves.ts` | `data/text/moves.ts` | PP capped at 20, as `champions/scripts.ts` does |
| `items` | `data/items.ts` | `items.ts` | `data/text/items.ts` | |
| `learnsets` | none | `learnsets.ts` | | sorted move-ID lists |
| `typechart` | `data/typechart.ts` | `typechart.ts` | | `damageTaken` limited to real types (0 neutral, 1 weak, 2 resist, 3 immune) |
| `natures` | `data/natures.ts` | `natures.ts` | | |

The tables are read for the `champions` mod. A mod file that doesn't exist
today (the champions mod has no `pokedex.ts`) is picked up as soon as one
appears.

Handler functions are dropped when serialising, so changes that live only in
code (the stat formula in `scripts.ts`, status handlers in `conditions.ts`, an
ability's handler) leave no trace in the tables. `patches.json` lists every
file a patch touched, and the sync prints the ones the tables can't see.

### Handlers

Showdown attaches behaviour to an entity through event handlers named
`on<Event>`. The functions are dropped, but two kinds of handler data survive,
and the sync groups them into `handlers` on the object that held them (an
entry, or a move's `condition`):

```json
"handlers": {
  "onResidual": { "order": 28, "subOrder": 3 },
  "onCriticalHit": { "value": false }
}
```

- `order`, `priority` and `subOrder` are the handler's scheduling fields,
  upstream `onResidualOrder`, `onResidualPriority` and `onResidualSubOrder`.
  The engine reads them as `${handler}Order` and so on (`resolvePriority` in
  `sim/battle.ts`) to decide which effect runs first.
- `value` is a handler upstream writes as a constant instead of a function:
  `onCriticalHit: false` (Battle Armor), `onFractionalPriority: -0.1` (Stall),
  `onLockMove: "uproar"`.
- Keys are the handler names exactly as upstream spells them, sorted. An
  object without handler data has no `handlers`.

Everything about handlers comes from the engine's own type declarations,
never from the spelling of a key. At each commit it reads, the sync parses
`sim/dex-*.ts` and `sim/global-types.ts` with the TypeScript parser and
resolves names as TypeScript does (a file's own declarations, then its
imports, then the globals).

**Kinds.** Which handlers an object may have depends on what it is. There are
six kinds, each named after the upstream data types it covers:

| Kind | Upstream types | Where |
|---|---|---|
| `move` | `MoveData`, `ModdedMoveData` | a move |
| `ability` | `AbilityData`, `ModdedAbilityData` | an ability |
| `item` | `ItemData`, `ModdedItemData` | an item |
| `condition` | `ConditionData`, `ModdedConditionData` | a `condition` |
| `secondaryEffect` | `SecondaryEffect` | a move's `secondary`, `secondaries` and `self` |
| `hitEffect` | `HitEffect` | a secondary effect's `self` |

That list of type names is the only hand-kept input. Where each kind applies
is read from upstream: a table's kind from the annotation on its export
(`export const Moves: import('../sim/dex-moves').MoveDataTable`, whose entries
are `MoveData`), and a nested object's from the declared type of the field
holding it (`MoveData.condition: ConditionData`). Every file a table is built
from must agree. An object of any other type (`flags`, a Pokédex entry) may
have no handlers.

**Handlers of a kind.** The `on*` members of its types, following `extends`,
`Partial`, `Omit`, unions and intersections (a class's `implements` clauses
add nothing). By declared type:

- `number`: a scheduling field. The engine builds these names from the
  handler names, and upstream calls its own list incomplete, so the sync
  accepts any handler of the kind plus `Order`, `SubOrder` or `Priority`.
- `string`: plain data that happens to be named `on…` (`onPlate`, `onDrive`,
  `onMemory`). It stays where it is.
- anything else: a handler.

That is why `onFractionalPriority` and `onModifyPriority` are handlers with a
`value`, not the `priority` of handlers called `onFractional` and `onModify`.

**Constants.** The values a handler may hold are the non-function parts of
its declared type: `onCriticalHit?: fn | boolean` may be a boolean,
`onFractionalPriority?: fn | -0.1 | -0.2` only those two numbers, and a
function-only handler no constant at all. Indexed accesses like
`CommonHandlers['ExtResultMove']` are followed. The same name can differ by
kind: `onTryHitSide` may be a boolean on a condition but only a function on a
move.

The sync throws on an `on<Capital>` key that isn't a handler of the object's
kind or one of its scheduling fields, on a constant its declared type doesn't
allow, and on any declaration it can't read.

### `handlers.json`

`data/handlers.json` lists, per kind, everything above: its upstream `types`,
the `children` fields that hold another kind, the data `fields` named `on…`,
and every declared handler with the constants it may be, as JSON Schema
fragments (`[]` for functions only):

```json
"condition": {
  "types": ["ConditionData", "ModdedConditionData"],
  "children": {},
  "fields": [],
  "handlers": {
    "onInvulnerability": [{ "type": "boolean" }],
    "onLockMove": [{ "type": "string" }],
    "onResidual": [],
    "…": []
  }
}
```

It merges the declarations of every commit the tables were built from (the
synced commit and both ends of each patch; `manifest.json` lists them under
`handlers`), so it covers every version in `data/`. The packages generate
their handler types from it.

## Patches

A patch's id is the UTC date of its first commit, as `YYYY.M.D` with no
leading zeros: `2026.4.11`, `2026.6.17`, `2026.9.9`, `2026.12.2`. That's valid
semver, so ids sort and compare with any semver library.

`patches.json` lists them oldest first:

```json
{ "id": "2026.12.2", "version": "1.3.0",
  "commits": ["273d6e767…", "d5a4a8f1e…"],
  "title": "Implement Champions v1.3.0 data",
  "regulations": ["M-C", "M-D"],
  "files": ["…"] }
```

- `version` is the game version when a commit message states one (`v1.3.0`,
  `1.1.0`), otherwise null.
- `title` is the first line of the first commit.
- `regulations` are those whose format runs on the `champions` mod at the
  patch's last commit (the parent of the next patch's first commit, or the
  synced commit).
- `files` is every file the patch's commits touched.

### Ranges

| Covers | Range |
|---|---|
| every patch | `*` |
| the first patch through patch *k* | `<` id of patch *k+1* |
| patch *k* through the newest | `>=k` |
| patch *j* through patch *k* | `>=j <` id of patch *k+1* |
| more than one run (shouldn't happen; the sync warns) | runs joined with ` \|\| ` |

Upper bounds use the next patch's id, never the last covered one, so a patch
nobody recorded still falls in the right range. The newest patch's range stays
open, so adding a patch rewrites only the entities it changes. A patch released
after the last sync is covered by `>=newest` until the next sync.

Versions are split on everything except `isNonstandard`, `desc` and
`shortDesc`. Legality lives in the regulation whitelists, and text comes from
the newest patch a version covers.

### How the versions are built

Everything is read from upstream, including which commits implement each
patch (see [Finding patches](#finding-patches)).

1. Build every table at the synced commit. That's the newest patch.
2. For each patch from newest to second-oldest, build the tables just before
   its first commit and at its last commit. Every field that differs was
   changed by the patch.
3. Revert those fields on the newer patch's tables to get the previous
   patch's. An entry the patch added is removed, and one it deleted is
   restored.

Every other commit counts as a Showdown fix, and its changes stay in every
patch.
Text counts too: a description a patch's own commits changed is reverted for
older patches. A description fixed in a later commit is not, because that
commit counts as a fix.

When a later fix teaches a species a move that only a later patch added to the
game (Qwilfish learned Barb Barrage in `cc17bb7`, after 1.1.0 added it), the
older patch's learnset leaves the move out. The sync prints each one. In the
newest patch, a nonstandard or unknown learnset move makes the sync throw.

### Finding patches

Upstream doesn't mark patches, so the sync finds them by rule
(`src/patches.ts`), in every commit since Champions was added. A commit
belongs to a patch if it either

- adds a VGC regulation to `config/formats.ts` that no earlier commit had, or
- states a game version (`v1.3.0`) or says "balance changes" in its title,
  touches a table file in `data/mods/champions/`, and changes a table.

A commit joins the patch before it if it comes at most three days after that
patch's first commit, unless the two state different game versions. Two
patches that start on the same UTC day make the sync throw.

**What the rules can miss.** A patch that adds no regulation and whose title
says neither counts as a fix, so its changes are applied to older patches too.
Nothing fails when that happens. The sync prints every commit that changed a
table since the last sync, marked as a patch or a fix, and the
[report](#the-sync-report) lists them. To correct one, add its full SHA to
`PATCH_OVERRIDES` in `src/sync.ts` as `'patch'` or `'fix'` and rerun. An
override beats every rule, and the sync prints each one it applies. It throws
on a shortened SHA, and warns about one that isn't in the history.

### Syncing an older commit

`pnpm sync <commit>` sees only the history up to that commit, so the output is
what it would have been on that day. If that would drop a patch `data/` has,
in whole or in part, the sync prints it and proceeds with `--truncate`, asks
on a terminal, and otherwise throws. The same goes for a patch whose id would
disappear because a correction merged it into the one before. A commit before
the first patch makes the sync throw.

## Regulations

`data/regulations/<reg>.json`:

```json
{
  "regulation": "M-C",
  "patches": ">=2026.9.9",
  "versions": [
    { "patches": ">=2026.9.9 <2026.12.2",
      "format": { "name": "…", "mod": "champions", "ruleset": ["…"] },
      "species": ["…"], "abilities": ["…"], "items": ["…"], "moves": ["…"] },
    { "patches": ">=2026.12.2", "format": { "…": "…", "banlist": ["…"] }, "…": "…" }
  ]
}
```

- `patches` is every patch the regulation belongs to.
- Each version is the whitelist at the last commit of the patches it covers,
  built from the regulation's own format there. Consecutive patches with equal
  legality share a version. A ban added partway through a patch applies to the
  whole patch here. Exact ban dates are out of scope.
- `species` are the species that are legal and not banned, with tiers resolved
  as Showdown does (below). `abilities`, `items` and `moves` are entries that
  aren't `isNonstandard` and aren't banned.
- There are no learnsets here. What a Pokémon can use in a regulation is its
  learnset for the patch, filtered to the regulation's `moves`.

The regulations are the `[Gen 9 Champions] VGC <year> Reg <X>` entries in
`config/formats.ts` (not their `(Bo3)` twins). A new one upstream is picked up
on the next sync. A file in `data/regulations/` that no patch runs on
`champions` any more makes the sync throw instead of silently dropping it.

### Species legality

The formats-data is base `data/formats-data.ts` with the mod's copy overlaid.
Many formes have no tier of their own, and Showdown fills one in
(`sim/dex-species.ts`). The sync does the same: a forme without `tier`,
`doublesTier` or `natDexTier` takes the tier of its base species for Mimikyu
formes, of the id without `totem` for Totems, of its `battleOnly` species if
it has one, and otherwise of its base species. Only the tier is inherited, not
`isNonstandard`. This makes Meowstic-F, Toxtricity-Low-Key, Squawkabilly and
Tatsugiri formes, Aegislash-Blade, Palafin-Hero and others legal, as in
Showdown.

Showdown also allows Vivillon-Fancy and Vivillon-Pokeball: they have no tier
of their own, so they inherit Vivillon's. They are event-only and likely
unobtainable in Champions, but the output keeps Showdown's behaviour.

### Banlists

Several regulations can share a mod, and M-C and M-D both run on `champions`.
What sets M-C apart is its format's `banlist`. The sync resolves each banlist
name the way `validateBanRule` in `sim/dex-formats.ts` does:

- A species named by its base ID, when it has other formes, bans the whole
  base species. `Heatran` also bans `heatranmega`.
- A forme name (`Greninja-Bond`) or `<Name>-Base` bans only that one forme.
- Abilities, items and moves are matched by ID.

A name that matches nothing, or matches more than one thing, makes the sync
throw. That covers aliases, tags and `+` combinations, which the sync doesn't
support. The sync also throws on an `unbanlist`, a `restricted` list, or a
`+`/`-`/`*` rule inside `ruleset`.

## Pruning

The tables keep only what a legal team can bring or reach in battle:

1. Every species, ability and item in any regulation's whitelist, in any
   patch. Anything that was ever legal stays.
2. From there: a species brings its abilities, its learnset and its form
   family, and a Mega Stone brings its Mega. The base species is always kept,
   so `baseSpecies` always resolves (Floette is nonstandard in Champions, but
   Floette-Eternal and Floette-Mega aren't). Other formes are kept only if
   they're standard in the `champions` formats-data at some patch, which drops
   Totems, Pikachu caps and the like.
3. Moves are kept if they're standard in at least one patch, plus Struggle.
   Metronome can call any move in the game.
4. The type chart and natures aren't pruned.

Every reference from a kept entry (abilities, base species, `battleOnly`,
`changesFrom`, `megaStone`, learnset moves) must resolve to a kept entry, or
the sync throws.

## Syncing the Showdown data

```sh
pnpm sync                       # from the current upstream master
pnpm sync <commit>              # from a specific commit (or branch/tag)
pnpm sync <commit> --truncate   # drop patches it doesn't contain without asking
pnpm sync --report=<dir>        # also write a report there (see below)
```

Needs Node 22.18 or later, which runs the TypeScript sources directly. Set
`GITHUB_TOKEN` to raise the GitHub API limit. Unauthenticated, it's 60 calls an
hour, and a sync makes about 20, growing slowly with upstream's history.

The script reads [smogon/pokemon-showdown](https://github.com/smogon/pokemon-showdown)
from GitHub, never from the `pokemon-showdown` npm package, which lags master
by months. It resolves the ref to a full commit SHA, reads commit metadata
through the API, and fetches every file from raw.githubusercontent.com at a
SHA. Each TypeScript table, `config/formats.ts` included, is evaluated with
esbuild. A download that fails with a server error or a dropped connection is
tried up to three times.

`src/sources.ts` lists every upstream file the sync may read, and the sync
throws if it needs another one. So a commit that touches none of them can't
change `data/`.

The sync builds everything in memory, writes the whole tree to `data.new/`,
then swaps it in for `data/`. An entity that is no longer built leaves no file
behind, and a failure leaves `data/` as it was.

### The sync report

`--report=<dir>` writes `report.json` and the same thing as Markdown,
`report.md`, for CI to act on:

```json
{ "repository": "smogon/pokemon-showdown",
  "previousCommit": "24c80eefd…", "commit": "…",
  "changedFiles": ["moves/tackle.json"],
  "upstream": {
    "commits": [{ "sha": "…", "title": "…", "patch": null, "counts": { "moves": 1 } }],
    "unattributed": {},
    "complete": true } }
```

- `changedFiles` compares the new `data/` with the one it replaces, ignoring
  the synced commit, which is written in `manifest.json` (`commit` and
  `handlers.commits`) and in each regulation's `source`. Empty means there is
  nothing worth committing.
- `upstream.commits` are the commits between the two syncs that changed a
  table: `patch` is the id of the patch each belongs to, or null for a fix.
- `upstream.unattributed` are changed entries that none of those commits
  account for, by table. `complete` is false if GitHub listed only part of
  the changes, in which case commits may be missing.

### Daily sync

`.github/workflows/sync.yml` runs the sync every day, or by hand from the
Actions tab. If `data/` changed, it opens or updates one pull request from the
`sync/upstream` branch, with the report as its description. It closes the pull
request when nothing is left to sync.

If only the synced commit moved, it does nothing, unless `main` has had no
commit for 30 days. GitHub turns off scheduled workflows in public
repositories after 60 days without activity, so then it opens the pull request
anyway, to bring the synced commit up to date.

The pull request comes from a GitHub App, because CI doesn't run on ones opened
with the workflow's default token. The App needs read and write access to this
repository's contents and pull requests, and its credentials in the
`SYNC_APP_CLIENT_ID` and `SYNC_APP_PRIVATE_KEY` secrets.

### Overlay rules

Where a mod overlays a table, the snapshot holds the merged result. This
follows Showdown's ModdedDex, applied once per mod in the chain:

- a `null` mod entry deletes the inherited entry;
- a mod entry with `inherit: true` is spread over the inherited entry, and
  `inherit` is dropped. Inside it, a `condition` with its own `inherit: true`
  is spread over the inherited `condition` the same way;
- any other mod entry replaces the inherited entry;
- inherited entries the mod doesn't mention are kept.

`desc`/`shortDesc` come from `data/text/*`, and the `champions` variant wins
when there is one.

### Checks at sync time

Warnings, printed but not fatal:

- **Archive cross-check.** Showdown keeps some older regulations in archive
  mods (`championsregmb`, and `championsregma` at the commit pinned in
  `PINNED`). The entries an archive overrides should match the reconstructed
  patch of its regulation, ignoring text and legality. Known benign
  mismatches: entries the archive marks `Future` (not in the game then; the
  archive inherits current data), such as Slash and Milk Drink for M-B.
- **Changes the tables can't see.** Files under `data/` (other mods,
  formats-data, translations and random battles aside) or `sim/` that a patch
  touched, and table files a patch touched without changing the merged table
  (a handler-only edit).
- **Other commits inside a multi-commit patch's range** that touch a table
  source file.
- **Non-adjacent versions** (`||` in a range).
- **Table changes since the last sync** that no commit accounts for.

### Never hand-edit the JSON

The files in `data/` are generated. To change them, rerun `pnpm sync`. If the
output is wrong, fix the transform in `src/snapshot.ts` or `src/history.ts`.

## Packages

Both packages embed `data/` and expose the same API: the raw versioned
tables, and a view of the game as of one patch.

```ts
import { patch, latest } from 'ps-data';                 // packages/js
patch('2026.9.9').moves.rockslide?.accuracy;             // 90
latest().regulation('M-C')?.learnset('venusaurmega');    // Venusaur's moves, limited to M-C
```

```rust
let p = ps_data::patch("2026.9.9".parse()?)?;            // packages/rust
assert_eq!(p.moves["rockslide"].accuracy, ps_data::Accuracy::Percent(90));
```

- `patch(id)` accepts any `YYYY.M.D` from the first patch on, so a patch
  nobody recorded reads as the recorded patch in effect. `latest()` is the
  newest.
- A patch's tables hold the version of every entity that exists in it. Its
  `regulations` are those played in it, and `regulation(name)` gives that
  regulation's whitelist for the patch.
- `learnset(species)` is a species' full learnset, as Showdown resolves it:
  a forme without a learnset of its own (Megas, battle-only formes) uses its
  `changesFrom`, which Showdown fills in from `battleOnly`, or else its base
  species. A regulation's `learnset` limits that to the regulation's moves.
- Types are complete: every field in `data/` is typed, and handlers are typed
  per kind from `handlers.json`, down to the constants each may be.

Building:

```sh
pnpm build:packages   # packages/js/dist and the Rust crate
pnpm test:packages    # both packages' tests, then a parity check between them
```

Each package checks every file in `data/` against its types: the JS package
compiles the data as typed literals (no unknown fields), and the Rust crate
parses it with `deny_unknown_fields` and checks that it round-trips. The
parity check (`packages/parity.ts`) runs the same queries through both, for
every recorded patch and some unrecorded ones, and fails on any difference.

A field upstream adds therefore fails the package tests until the types are
updated, in both packages.

## Tests

```sh
pnpm test        # unit tests for the pure transforms, no network
pnpm typecheck
```
