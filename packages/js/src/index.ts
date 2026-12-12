// ps-data: Pokémon Showdown's Champions data, versioned by game patch.
//
//   import { patch, latest } from 'ps-data';
//   patch('2026.9.9').moves.rockslide?.accuracy;   // 90
//   latest().regulation('M-C')?.learnset('venusaur');
//
// The raw versioned tables are exported too, for anything that needs the
// history itself. All data is frozen.
import abilitiesData from '../data/abilities.js';
import itemsData from '../data/items.js';
import learnsetsData from '../data/learnsets.js';
import manifestData from '../data/manifest.js';
import movesData from '../data/moves.js';
import naturesData from '../data/natures.js';
import patchesData from '../data/patches.js';
import pokedexData from '../data/pokedex.js';
import regulationsData from '../data/regulations.js';
import typechartData from '../data/typechart.js';
import { fullLearnset } from './learnset.ts';
import { comparePatchIds, isPatchId, satisfies } from './range.ts';
import type {
  Ability,
  Format,
  Item,
  Learnset,
  Manifest,
  Move,
  Nature,
  PatchId,
  PatchInfo,
  PatchRange,
  Regulation,
  Species,
  TypeChartEntry,
  Versioned,
  VersionedTable,
  Whitelist,
} from './types.ts';

export type * from './types.ts';
export { comparePatchIds, isPatchId, satisfies } from './range.ts';
export { toID } from './learnset.ts';

/** The same entries in an object without a prototype, so ids like "constructor" look up nothing. */
function bare<T extends object>(value: T): T {
  return Object.assign(Object.create(null), value) as T;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/** Where the data comes from: the upstream repository and commit, and each table's source files. */
export const manifest = deepFreeze(manifestData as Manifest);

/** The game patches, oldest first. */
export const patches = deepFreeze(patchesData as readonly PatchInfo[]);

/** Every table as stored: each entity's versions, oldest first. */
export const tables = deepFreeze({
  pokedex: bare(pokedexData as VersionedTable<Species>),
  abilities: bare(abilitiesData as VersionedTable<Ability>),
  moves: bare(movesData as VersionedTable<Move>),
  items: bare(itemsData as VersionedTable<Item>),
  learnsets: bare(learnsetsData as VersionedTable<Learnset>),
  typechart: bare(typechartData as VersionedTable<TypeChartEntry>),
  natures: bare(naturesData as VersionedTable<Nature>),
});

/** Every regulation's whitelists, by name ("M-C"). */
export const regulations = deepFreeze(bare(regulationsData as Readonly<Record<string, Regulation>>));

/** The version of an entity that covers patch `id`, or undefined if it doesn't exist in that patch. */
export function versionFor<T>(versions: readonly Versioned<T>[], id: PatchId): Versioned<T> | undefined {
  return versions.find((v) => satisfies(id, v.patches));
}

/** A regulation's whitelist in one patch. */
export interface RegulationView extends Whitelist {
  /** "M-C". */
  readonly name: string;
  /** The patch this view is for. */
  readonly patch: PatchId;
  /** The patches this whitelist version covers. */
  readonly patches: PatchRange;
  readonly format: Format;
  allowsSpecies(id: string): boolean;
  allowsAbility(id: string): boolean;
  allowsItem(id: string): boolean;
  allowsMove(id: string): boolean;
  /**
   * The moves `speciesId` can use in this regulation: its full learnset in
   * the patch (see Patch.learnset), limited to the regulation's moves.
   * Undefined if the regulation doesn't allow the species or it has no
   * learnset.
   */
  learnset(speciesId: string): readonly string[] | undefined;
}

/** The game as of one patch: each table holds the version of every entity that exists in it. */
export interface Patch {
  readonly id: PatchId;
  /** The newest recorded patch at or before `id`. */
  readonly info: PatchInfo;
  readonly pokedex: Readonly<Record<string, Versioned<Species>>>;
  readonly abilities: Readonly<Record<string, Versioned<Ability>>>;
  readonly moves: Readonly<Record<string, Versioned<Move>>>;
  readonly items: Readonly<Record<string, Versioned<Item>>>;
  /** Each species' own learnset. Most formes have none; use `learnset()` for the full list. */
  readonly learnsets: Readonly<Record<string, Versioned<Learnset>>>;
  readonly typechart: Readonly<Record<string, Versioned<TypeChartEntry>>>;
  readonly natures: Readonly<Record<string, Versioned<Nature>>>;
  /** Names of the regulations played in this patch. */
  readonly regulations: readonly string[];
  /** A regulation's whitelist in this patch, or undefined if it isn't played in this patch. */
  regulation(name: string): RegulationView | undefined;
  /**
   * Every move `speciesId` can learn in this patch, sorted. A forme without
   * a learnset of its own uses its base species' (Megas, battle-only
   * formes), as Showdown does. Undefined if the species doesn't exist in this
   * patch or has no learnset.
   */
  learnset(speciesId: string): readonly string[] | undefined;
}

function resolve<T>(table: VersionedTable<T>, id: PatchId): Readonly<Record<string, Versioned<T>>> {
  // No prototype, so ids like "constructor" look up nothing.
  const out: Record<string, Versioned<T>> = Object.create(null);
  for (const [key, versions] of Object.entries(table)) {
    const version = versionFor(versions, id);
    if (version) out[key] = version;
  }
  return Object.freeze(out);
}

function makeRegulationView(reg: Regulation, version: Versioned<Whitelist>, p: Patch): RegulationView {
  const sets = {
    species: new Set(version.species),
    abilities: new Set(version.abilities),
    items: new Set(version.items),
    moves: new Set(version.moves),
  };
  return Object.freeze({
    name: reg.regulation,
    patch: p.id,
    patches: version.patches,
    format: version.format,
    species: version.species,
    abilities: version.abilities,
    items: version.items,
    moves: version.moves,
    allowsSpecies: (id: string) => sets.species.has(id),
    allowsAbility: (id: string) => sets.abilities.has(id),
    allowsItem: (id: string) => sets.items.has(id),
    allowsMove: (id: string) => sets.moves.has(id),
    learnset(speciesId: string) {
      if (!sets.species.has(speciesId)) return undefined;
      const all = p.learnset(speciesId);
      return all && Object.freeze(all.filter((move) => sets.moves.has(move)));
    },
  });
}

/** A Patch. Each table is resolved on first use and kept. */
class PatchView implements Patch {
  readonly id: PatchId;
  readonly info: PatchInfo;
  readonly regulations: readonly string[];
  readonly #tables = new Map<string, unknown>();
  readonly #learnsets = new Map<string, readonly string[] | undefined>();
  readonly #views = new Map<string, RegulationView | undefined>();

  constructor(id: PatchId) {
    const info = patches.findLast((p) => comparePatchIds(p.id, id) <= 0);
    if (!info) throw new Error(`Patch ${id} is older than the first patch, ${patches[0]?.id}`);
    this.id = id;
    this.info = info;
    this.regulations = Object.freeze(
      Object.values(regulations)
        .filter((reg) => satisfies(id, reg.patches))
        .map((reg) => reg.regulation),
    );
  }

  #table<T>(name: keyof typeof tables): Readonly<Record<string, Versioned<T>>> {
    let table = this.#tables.get(name);
    if (!table) {
      table = resolve(tables[name] as unknown as VersionedTable<T>, this.id);
      this.#tables.set(name, table);
    }
    return table as Readonly<Record<string, Versioned<T>>>;
  }

  get pokedex() { return this.#table<Species>('pokedex'); }
  get abilities() { return this.#table<Ability>('abilities'); }
  get moves() { return this.#table<Move>('moves'); }
  get items() { return this.#table<Item>('items'); }
  get learnsets() { return this.#table<Learnset>('learnsets'); }
  get typechart() { return this.#table<TypeChartEntry>('typechart'); }
  get natures() { return this.#table<Nature>('natures'); }

  learnset(speciesId: string): readonly string[] | undefined {
    if (!this.#learnsets.has(speciesId)) {
      const moves = fullLearnset(speciesId, this.pokedex, this.learnsets);
      this.#learnsets.set(speciesId, moves && Object.freeze(moves));
    }
    return this.#learnsets.get(speciesId);
  }

  regulation(name: string): RegulationView | undefined {
    if (!this.#views.has(name)) {
      const reg = regulations[name];
      const version = reg && satisfies(this.id, reg.patches) ? versionFor(reg.versions, this.id) : undefined;
      this.#views.set(name, reg && version ? makeRegulationView(reg, version, this) : undefined);
    }
    return this.#views.get(name);
  }
}

const patchCache = new Map<PatchId, Patch>();

/**
 * The game as of patch `id`. Any `YYYY.M.D` from the first patch on works, so
 * a patch released after the data was synced reads as the newest one. Throws
 * on an id that isn't `YYYY.M.D` or predates the first patch.
 */
export function patch(id: PatchId): Patch {
  if (!isPatchId(id)) throw new Error(`Not a patch id (YYYY.M.D): "${id}"`);
  let p = patchCache.get(id);
  if (!p) {
    p = new PatchView(id);
    patchCache.set(id, p);
  }
  return p;
}

/** The game as of the newest patch. */
export function latest(): Patch {
  return patch(patches.at(-1)!.id);
}
