// Prints, as JSON, what the API answers for every recorded patch and a few
// unrecorded ones: every resolved entity, every species' full learnset and
// every regulation view. `packages/parity.ts` compares it with the Rust
// crate's answers (packages/rust/examples/dump.rs).
import { patch, patches } from '../src/index.ts';

/** An entity as the tables store its data: without the version's `patches` range. */
const data = (versioned: Readonly<Record<string, object>>) =>
  Object.fromEntries(
    Object.entries(versioned).map(([id, { patches: _, ...rest } ]: [string, { patches?: string }]) => [id, rest]),
  );

const out: Record<string, unknown> = {};
for (const id of [...patches.map((p) => p.id), '2026.5.1', '2026.10.1', '2027.1.1']) {
  const p = patch(id);
  const species = Object.keys(p.pokedex);
  out[id] = {
    info: p.info.id,
    regulations: p.regulations,
    tables: {
      pokedex: data(p.pokedex),
      abilities: data(p.abilities),
      moves: data(p.moves),
      items: data(p.items),
      learnsets: data(p.learnsets),
      typechart: data(p.typechart),
      natures: data(p.natures),
    },
    learnsets: Object.fromEntries(species.map((s) => [s, p.learnset(s) ?? null])),
    regulationViews: Object.fromEntries(
      p.regulations.map((name) => {
        const reg = p.regulation(name)!;
        const { format, species: sp, abilities, items, moves } = reg;
        return [
          name,
          {
            patch: reg.patch,
            patches: reg.patches,
            whitelist: { format, species: sp, abilities, items, moves },
            learnsets: Object.fromEntries(species.map((s) => [s, reg.learnset(s) ?? null])),
          },
        ];
      }),
    ),
  };
}
process.stdout.write(`${JSON.stringify(out)}\n`);
