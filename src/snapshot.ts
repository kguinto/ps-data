// One commit: turns Showdown's sources into tables and regulation whitelists.
// Pure: no network, no filesystem. sync.ts fetches the sources; everything
// here is tested on small fixtures.
import { transformSync } from 'esbuild';

export type Entry = Record<string, unknown>;
export type Table<T = Entry> = Record<string, T>;

/**
 * Evaluates one Showdown data module and returns its named export.
 *
 * The data files only import types, so once esbuild has stripped them a bare
 * CommonJS wrapper runs the module. `require` throws, so a file that grows a
 * runtime dependency fails loudly instead of half-evaluating. Battle-handler
 * functions survive evaluation but not JSON serialisation, which is the point:
 * only data reaches the snapshots.
 */
export function evaluate(source: string, exportName: string, file: string): Table {
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs' });
  const module: { exports: Record<string, unknown> } = { exports: {} };
  const require = (id: string): never => {
    throw new Error(`${file} unexpectedly requires "${id}"`);
  };
  new Function('module', 'exports', 'require', code)(module, module.exports, require);
  const table = module.exports[exportName];
  if (!table) throw new Error(`No \`export const ${exportName}\` in ${file}`);
  return table as Table;
}

/**
 * Overlays a mod table on its base, following Showdown's ModdedDex
 * (sim/dex.ts): `null` deletes the entry, `inherit: true` spreads the mod
 * entry over the base one (and drops `inherit`), anything else replaces it,
 * and base entries the mod doesn't mention are kept. Inside an inheriting
 * entry, a `condition` with its own `inherit: true` is likewise spread over
 * the base entry's `condition`.
 */
export function applyMod(base: Table, mod: Table<Entry | null>): Table {
  const merged: Table = { ...base };
  for (const [id, entry] of Object.entries(mod)) {
    if (entry === null) {
      delete merged[id];
    } else if (entry.inherit) {
      const { inherit: _, ...rest } = { ...base[id], ...entry };
      const condition = entry.condition as Entry | undefined;
      if (condition?.inherit) {
        const { inherit: __, ...inherited } = { ...(base[id]?.condition as Entry | undefined), ...condition };
        rest.condition = inherited;
      }
      merged[id] = rest;
    } else {
      merged[id] = entry;
    }
  }
  return merged;
}

interface TextEntry {
  desc?: string;
  shortDesc?: string;
  champions?: { desc?: string; shortDesc?: string };
}

/** Adds `desc`/`shortDesc` from a data/text table, preferring its `champions` variant. */
export function withText(table: Table, text: Table<TextEntry>): Table {
  const out: Table = {};
  for (const [id, entry] of Object.entries(table)) {
    const t = text[id] ?? {};
    const desc = t.champions?.desc ?? t.desc;
    const shortDesc = t.champions?.shortDesc ?? t.shortDesc;
    out[id] = { ...entry, ...(desc && { desc }), ...(shortDesc && { shortDesc }) };
  }
  return out;
}

/** Showdown's `toID`: lowercase, alphanumerics only. */
export function toID(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** One entry of config/formats.ts, reduced to the fields the sync reads. */
export interface Format {
  name: string;
  mod: string;
  ruleset?: string[];
  banlist?: string[];
}

const REGULATION_NAME = /^\[Gen \d+ Champions\] VGC \d{4} Reg ([A-Z]+-[A-Z]+)$/;

/**
 * The VGC regulations in config/formats.ts's `Formats` export, by name
 * ("M-D"). Only the main format counts, not its "(Bo3)" twin. Several
 * regulations can share one mod (M-C and M-D both run on `champions`, told
 * apart by M-C's banlist), so the mod alone never identifies a regulation.
 *
 * Throws on anything that would change legality in a way the snapshot can't
 * express: `unbanlist`/`restricted`, or `+`/`-`/`*` rules inline in `ruleset`.
 */
export function findRegulations(formats: unknown[]): Map<string, Format> {
  const out = new Map<string, Format>();
  for (const format of formats as Partial<Format>[]) {
    const reg = typeof format?.name === 'string' ? REGULATION_NAME.exec(format.name)?.[1] : undefined;
    if (!reg) continue;
    const { name } = format as { name: string };
    if (out.has(reg)) throw new Error(`Two formats are named "${name}"`);
    if (typeof format.mod !== 'string') throw new Error(`${name} has no mod`);
    const unhandled = ['unbanlist', 'restricted'].filter((key) => key in format);
    if (unhandled.length) throw new Error(`${name} sets ${unhandled.join(', ')}, which the sync does not handle`);
    const inline = (format.ruleset ?? []).filter((rule) => /^[-+*]/.test(rule));
    if (inline.length) throw new Error(`${name} has ban rules inside its ruleset: ${inline.join(', ')}`);
    out.set(reg, {
      name,
      mod: format.mod,
      ...(format.ruleset && { ruleset: [...format.ruleset] }),
      ...(format.banlist && { banlist: [...format.banlist] }),
    });
  }
  return out;
}

export interface Bans {
  species: string[];
  abilities: string[];
  items: string[];
  moves: string[];
}

/**
 * Resolves a format's banlist to IDs, following sim/dex-formats.ts
 * `validateBanRule`: a name is looked up as a species, move, ability and item,
 * and must match exactly one. A species named by its own base ID, when it has
 * other formes, bans the whole base species (so "Heatran" also bans
 * Heatran-Mega); a forme name ("Greninja-Bond") or "<Name>-Base" bans only
 * that one. Cosmetic-forme stubs are left out of the expansion.
 *
 * Aliases, tags, types, natures and `+` combinations aren't supported and
 * throw as "Nothing matches", so a new kind of rule can't slip through.
 */
export function resolveBans(
  banlist: readonly string[],
  tables: { pokedex: Table; abilities: Table; items: Table; moves: Table },
): Bans {
  const found: Record<keyof Bans, Set<string>> = {
    species: new Set(),
    abilities: new Set(),
    items: new Set(),
    moves: new Set(),
  };
  const formesOf = (baseId: string) =>
    Object.entries(tables.pokedex)
      .filter(([, s]) => !s.isCosmeticForme && toID(String(s.baseSpecies ?? s.name)) === baseId)
      .map(([id]) => id);

  for (const rule of banlist) {
    const id = toID(rule);
    const matches: [keyof Bans, string[]][] = [];
    const species = tables.pokedex[id];
    if (species) {
      matches.push(['species', species.otherFormes || species.cosmeticFormes ? formesOf(id) : [id]]);
    } else if (id.endsWith('base') && tables.pokedex[id.slice(0, -4)]) {
      matches.push(['species', [id.slice(0, -4)]]);
    }
    for (const kind of ['abilities', 'items', 'moves'] as const) {
      if (Object.hasOwn(tables[kind], id)) matches.push([kind, [id]]);
    }
    if (matches.length > 1) {
      throw new Error(`Banlist entry "${rule}" matches more than one of: ${matches.map(([k]) => k).join(', ')}`);
    }
    const [match] = matches;
    if (!match) throw new Error(`Nothing matches banlist entry "${rule}"`);
    for (const banned of match[1]) found[match[0]].add(banned);
  }
  const sorted = (set: Set<string>) => [...set].sort();
  return {
    species: sorted(found.species),
    abilities: sorted(found.abilities),
    items: sorted(found.items),
    moves: sorted(found.moves),
  };
}

/** Drops pokedex cosmetic-forme stubs and adds `formeName` from data/text/pokedex.ts. */
export function buildPokedex(pokedex: Table, text: Table<{ forme?: string }>): Table {
  const out: Table = {};
  for (const [id, entry] of Object.entries(pokedex)) {
    if (entry.isCosmeticForme) continue;
    const formeName = text[id]?.forme;
    out[id] = { ...entry, ...(formeName && { formeName }) };
  }
  return out;
}

/** A Showdown name as an ID; anything that isn't a string gives '' (as `toID` does). */
export const idOf = (value: unknown): string => (typeof value === 'string' ? toID(value) : '');

/**
 * Each species' `{ tier, isNonstandard }` as Showdown resolves them
 * (sim/dex-species.ts), plus `banned: true` for each species the format's
 * banlist names. Covers every species in the pokedex or the formats-data.
 *
 * A forme with no `tier`, `doublesTier` or `natDexTier` of its own takes the
 * tier of: its base species for Mimikyu formes, the id without `totem` for
 * Totems, its `battleOnly` species if it has one, and otherwise its base
 * species. Only the tier is inherited; `isNonstandard` is the species' own,
 * from the formats-data or else the pokedex.
 */
export function buildLegality(formatsData: Table, pokedex: Table, bannedSpecies: readonly string[] = []): Table {
  const banned = new Set(bannedSpecies);
  const tierOf = (id: string) => formatsData[id]?.tier as string | undefined;
  const out: Table = {};
  for (const id of new Set([...Object.keys(pokedex), ...Object.keys(formatsData)])) {
    const data = formatsData[id] ?? {};
    const species = pokedex[id] ?? {};
    let tier = data.tier as string | undefined;
    const name = species.name as string | undefined;
    const baseSpecies = (species.baseSpecies as string | undefined) ?? name;
    if (!data.tier && !data.doublesTier && !data.natDexTier && name !== undefined && baseSpecies !== name) {
      if (baseSpecies === 'Mimikyu') {
        tier = tierOf(toID(baseSpecies));
      } else if (id.endsWith('totem')) {
        tier = tierOf(id.slice(0, -5));
      } else if (species.battleOnly) {
        tier = tierOf(idOf(species.battleOnly));
      } else {
        if (!formatsData[idOf(baseSpecies)]) throw new Error(`${baseSpecies} has no formats-data entry`);
        tier = tierOf(idOf(baseSpecies));
      }
      tier ||= 'Illegal';
    }
    const isNonstandard = data.isNonstandard ?? species.isNonstandard;
    out[id] = {
      ...(tier ? { tier } : {}),
      ...(isNonstandard ? { isNonstandard } : {}),
      ...(banned.has(id) && { banned: true }),
    };
  }
  return out;
}

export function isLegal(entry: Entry): boolean {
  return Boolean(entry.tier) && entry.tier !== 'Illegal' && !entry.isNonstandard && !entry.banned;
}

/** data/mods/champions/scripts.ts `init()`: every move has at most 20 PP. */
export function capPP(moves: Table): Table {
  for (const move of Object.values(moves)) {
    if (typeof move.pp === 'number' && move.pp > 20) move.pp = 20;
  }
  return moves;
}

/**
 * Keeps only the `damageTaken` keys that name a real type. Showdown also lists
 * status and effect immunities there (`brn`, `prankster`, `sandstorm`, …).
 */
export function filterTypeChart(
  typeChart: Table<{ damageTaken: Record<string, number> }>,
): Table<{ damageTaken: Record<string, number> }> {
  const typeIds = new Set(Object.keys(typeChart));
  const out: Table<{ damageTaken: Record<string, number> }> = {};
  for (const [id, { damageTaken }] of Object.entries(typeChart)) {
    out[id] = {
      damageTaken: Object.fromEntries(
        Object.entries(damageTaken).filter(([attacker]) => typeIds.has(attacker.toLowerCase())),
      ),
    };
  }
  return out;
}

/**
 * Learnsets as sorted move-ID lists. Every source is "9M" in Champions, so
 * only the IDs matter. Entries without a `learnset` (a few forme stubs are
 * `{}`) are skipped. Throws on a move that doesn't exist.
 *
 * A move that isn't standard in `moves` also throws, unless `dropped` is
 * given: then the move is left out and recorded there as [species, move].
 * Reconstructed older patches need this. A Showdown fix can teach a species a
 * move that a later patch added to the game (cc17bb7 gave Qwilfish Barb
 * Barrage, which 1.1.0 added); fixes are kept in every patch, but the move
 * didn't exist before 1.1.0, so the species couldn't learn it then.
 */
export function buildLearnsets(
  learnsets: Table,
  moves: Table,
  dropped?: [species: string, move: string][],
): Table<string[]> {
  const out: Table<string[]> = {};
  for (const [id, entry] of Object.entries(learnsets)) {
    if (!entry.learnset) continue;
    const ids: string[] = [];
    for (const move of Object.keys(entry.learnset).sort()) {
      const data = moves[move];
      if (!data) throw new Error(`${id} learns unknown move "${move}"`);
      if (data.isNonstandard) {
        if (!dropped) {
          throw new Error(`${id} learns "${move}", which is ${String(data.isNonstandard)} in Champions`);
        }
        dropped.push([id, move]);
        continue;
      }
      ids.push(move);
    }
    out[id] = ids;
  }
  return out;
}

/**
 * Learnsets as `{ move: true }` per species, so that a patch's changes can be
 * reverted move by move. Entries without a `learnset` are skipped.
 */
export function learnsetFlags(learnsets: Table): Table {
  const out: Table = {};
  for (const [id, entry] of Object.entries(learnsets)) {
    if (!entry.learnset) continue;
    out[id] = Object.fromEntries(Object.keys(entry.learnset).map((move) => [move, true]));
  }
  return out;
}

/** The inverse of learnsetFlags, in the shape buildLearnsets reads. */
export function fromLearnsetFlags(flags: Table): Table {
  return Object.fromEntries(Object.entries(flags).map(([id, moves]) => [id, { learnset: moves }]));
}

/** JSON.stringify with object keys sorted at every level, for comparing entries. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );
}

/** A deep copy that keeps only what JSON can hold (battle handlers go). */
export function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Ids of a table's entries that are standard and not in `banned`, sorted. */
export function whitelist(table: Table, banned: readonly string[] = []): string[] {
  const ban = new Set(banned);
  return Object.entries(table)
    .filter(([id, entry]) => !entry.isNonstandard && !ban.has(id))
    .map(([id]) => id)
    .sort();
}
