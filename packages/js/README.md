# ps-data (JS/TS)

Pokémon Showdown's Champions data, versioned by game patch, with VGC
regulation whitelists. ESM with TypeScript types and no runtime
dependencies. The data is bundled from the repository's `data/` at build
time. Not published to npm yet.

```ts
import { patch, latest, tables, versionFor } from 'ps-data';

const p = patch('2026.9.9');
p.moves.rockslide?.accuracy;                  // 90
latest().moves.rockslide?.accuracy;           // 95
p.items.flameorb?.handlers?.onResidual;       // { order: 28, subOrder: 3 }

const mc = latest().regulation('M-C');
mc?.allowsSpecies('venusaurmega');            // true
mc?.learnset('venusaurmega');                 // Venusaur's moves, limited to M-C's

versionFor(tables.moves.rockslide!, '2026.12.2')?.patches;   // '>=2026.12.2'
```

## API

- `patch(id)`: the game as of patch `id` (`YYYY.M.D`, from the first patch
  on). Cached. A `Patch` has:
  - `id`, and `info`: the newest recorded patch at or before `id`
  - `pokedex`, `abilities`, `moves`, `items`, `learnsets`, `typechart`,
    `natures`: every entity that exists in the patch, by id
  - `regulations`: names of the regulations played in the patch
  - `regulation(name)`: that regulation's whitelist for the patch, with
    `allowsSpecies`, `allowsAbility`, `allowsItem`, `allowsMove` and
    `learnset(species)`
  - `learnset(species)`: the species' full learnset, resolved as Showdown
    does (Megas and battle-only formes use their base species')
- `latest()`: the newest patch.
- `tables`, `regulations`, `patches`, `manifest`: the raw data, as in `data/`.
- `versionFor(versions, id)`, `satisfies(id, range)`, `comparePatchIds`,
  `isPatchId`, `toID`.

All data is frozen. Resolved entities keep their version's `patches` range.

## Types

Every table is fully typed (`Species`, `Move`, `Ability`, `Item`…). Handler
types (`MoveHandlers`, `ConditionHandlers`…) are generated per kind from
`data/handlers.json`: each declared handler is a property, and its `value` is
typed with the constants the engine allows (`never` for functions only).

## Development

```sh
pnpm build       # bundle data/ into ./data, compile to ./dist
pnpm test
pnpm typecheck   # also checks every file in data/ against src/types.ts
```

`scripts/check-data-types.ts` compiles all of `data/` as typed object
literals, so a field the types don't declare fails the typecheck.
