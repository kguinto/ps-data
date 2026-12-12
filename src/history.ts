// Across commits: patch ids and ranges, the patch list, reverse
// reconstruction, versioning and pruning. Pure: sync.ts fetches what these
// functions read.
import {
  canonical,
  idOf,
  plain,
  toID,
  type Entry,
  type Format,
  type Table,
} from './snapshot.ts';

/** A patch id: the date as `YYYY.M.D` in UTC, no leading zeros. Valid semver. */
export function calver(date: Date): string {
  if (Number.isNaN(date.getTime())) throw new Error('Invalid date');
  return `${date.getUTCFullYear()}.${date.getUTCMonth() + 1}.${date.getUTCDate()}`;
}

/** Orders patch ids (`YYYY.M.D`) numerically. */
export function comparePatchIds(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return 0;
}

const STATED_VERSION = /\bv?(\d+\.\d+\.\d+)\b/;

/**
 * The game version a patch's commit messages state: the first
 * `x.y.z` (optionally `vx.y.z`) in each message. Null when none states one.
 * Throws if two messages state different versions.
 */
export function statedVersion(messages: readonly string[]): string | null {
  const stated = new Set<string>();
  for (const message of messages) {
    const match = STATED_VERSION.exec(message);
    if (match) stated.add(match[1]!);
  }
  if (stated.size > 1) throw new Error(`Commit messages state different versions: ${[...stated].join(', ')}`);
  return [...stated][0] ?? null;
}

/**
 * The patches in `covered` as a semver range over the ordered list `all`
 * (oldest first). Each run of consecutive patches is bounded by the id of
 * the patch after it, never by its own last id, so a patch nobody recorded
 * still falls in the right range: `*` (all), `<next`, `>=first`,
 * `>=first <next`. Several runs are joined with ` || `.
 */
export function toRange(covered: readonly string[], all: readonly string[]): string {
  const set = new Set(covered);
  for (const id of set) if (!all.includes(id)) throw new Error(`Unknown patch ${id}`);
  if (!set.size) throw new Error('A range must cover at least one patch');
  const runs: string[] = [];
  for (let i = 0; i < all.length; i++) {
    if (!set.has(all[i]!)) continue;
    let j = i;
    while (j + 1 < all.length && set.has(all[j + 1]!)) j++;
    const lower = i > 0 ? `>=${all[i]}` : '';
    const upper = j + 1 < all.length ? `<${all[j + 1]}` : '';
    runs.push([lower, upper].filter(Boolean).join(' ') || '*');
    i = j;
  }
  return runs.join(' || ');
}

/** Fields that say nothing about how an entry plays. Versions aren't split on them. */
const UNVERSIONED = ['isNonstandard', 'desc', 'shortDesc'] as const;

/**
 * Merges one table per patch (oldest first) into a single table whose entries
 * are lists of versions, each saying which patches it covers as a range (see
 * toRange): `rockslide: [{ patches: '<2026.12.2', accuracy: 90, … },
 * { patches: '>=2026.12.2', accuracy: 95, … }]`.
 *
 * Patches whose entries agree on everything except UNVERSIONED fields share a
 * version, adjacent or not. Legality (`isNonstandard`) belongs to the
 * regulation whitelists and is left out. `desc`/`shortDesc` come from the
 * newest patch in the version, so text that upstream merely reworded doesn't
 * split versions. A patch without the entry has no version covering it.
 *
 * `all` is the full ordered patch list the ranges are written against; it
 * defaults to the patches given. Ids keep the newest table's order; ones only
 * older patches have follow.
 */
export function versionTable(
  byPatch: readonly [patch: string, table: Table][],
  all: readonly string[] = byPatch.map(([patch]) => patch),
): Table<Entry[]> {
  const ids = new Set<string>();
  for (const [, table] of [...byPatch].reverse()) for (const id of Object.keys(table)) ids.add(id);

  const out: Table<Entry[]> = {};
  for (const id of ids) {
    const versions = new Map<string, { patches: string[]; data: Entry; text: Entry }>();
    for (const [patch, table] of byPatch) {
      const entry = table[id];
      if (!entry) continue;
      const data: Entry = { ...entry };
      const text: Entry = {};
      for (const key of UNVERSIONED) {
        if (key !== 'isNonstandard' && data[key] !== undefined) text[key] = data[key];
        delete data[key];
      }
      const key = canonical(data);
      const version = versions.get(key);
      if (version) {
        version.patches.push(patch);
        version.text = text;
      } else {
        versions.set(key, { patches: [patch], data, text });
      }
    }
    out[id] = [...versions.values()].map(({ patches, data, text }) => ({
      patches: toRange(patches, all),
      ...data,
      ...text,
    }));
  }
  return out;
}

/**
 * Undoes, field by field, what a patch changed: `before` and `after` are the
 * table just before and just after the patch's own commits, `table` is the
 * table of the newer patch. An entry the patch added is removed, one it
 * deleted is restored from `before`, and every other field that differs is
 * set back to its `before` value (or deleted if `before` didn't have it).
 * Everything else, including fixes made by other commits, is kept. Returns the
 * reverted table (a copy) and the ids the patch changed.
 */
export function revertChanges(table: Table, before: Table, after: Table): { table: Table; changed: string[] } {
  const out = plain(table);
  const changed: string[] = [];
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const b = before[id];
    const a = after[id];
    if (canonical(b) === canonical(a)) continue;
    changed.push(id);
    if (!b) {
      delete out[id];
    } else if (!a || !out[id]) {
      out[id] = plain(b);
    } else {
      const entry = out[id];
      for (const field of new Set([...Object.keys(b), ...Object.keys(a)])) {
        if (canonical(b[field]) === canonical(a[field])) continue;
        if (field in b) entry[field] = plain(b[field]);
        else delete entry[field];
      }
    }
  }
  return { table: out, changed };
}

/** Ids of the entries that differ between two tables (added, removed or changed). */
export function changedIds(a: Table, b: Table): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((id) => canonical(a[id]) !== canonical(b[id]));
}

// ------------------------------------------------------------------ pruning

/** The tables of one patch that pruning looks at. Learnsets as move-ID lists. */
export interface PruneTables {
  pokedex: Table;
  abilities: Table;
  items: Table;
  moves: Table;
  learnsets: Table<string[]>;
}

/** What a regulation allows in one patch. */
export interface Whitelist {
  species: readonly string[];
  abilities: readonly string[];
  items: readonly string[];
}

export interface Kept {
  species: Set<string>;
  abilities: Set<string>;
  items: Set<string>;
  moves: Set<string>;
}

/** Moves kept whatever their status: the move a Pokémon uses when it has no other. */
const ALWAYS_KEPT_MOVES = ['struggle'];

/**
 * What the tables keep: everything a legal team can bring or reach in battle.
 *
 * Roots are every species, ability and item in any whitelist, in any patch.
 * From there, until nothing new is added: a species brings its abilities, its
 * learnset's moves and its form family (base species and `otherFormes`), an
 * item brings the species in its `megaStone`. Other formes are kept only if
 * `legality` (per patch, as buildLegality gives it) doesn't mark them
 * `isNonstandard` in at least one patch, which drops Totems, Pikachu caps and
 * the like. The base species is always kept, so that `baseSpecies` resolves
 * (Floette is nonstandard in Champions; Floette-Eternal and Floette-Mega aren't). Moves are kept by game existence instead (standard in at least one
 * patch, plus Struggle), since Metronome can call any of them.
 *
 * Every reference from a kept entry must resolve to a kept entry, or this
 * throws: abilities, base species, `battleOnly`/`changesFrom`, `megaStone` and
 * learnset moves.
 */
export function prune(
  byPatch: readonly PruneTables[],
  whitelists: readonly Whitelist[],
  legality: readonly Table[],
): Kept {
  const kept: Kept = { species: new Set(), abilities: new Set(), items: new Set(), moves: new Set() };
  const exists = (kind: keyof PruneTables, id: string) => byPatch.some((t) => Object.hasOwn(t[kind], id));

  for (const t of byPatch) {
    for (const [id, move] of Object.entries(t.moves)) if (!move.isNonstandard) kept.moves.add(id);
  }
  for (const id of ALWAYS_KEPT_MOVES) if (exists('moves', id)) kept.moves.add(id);

  const familyOk = (id: string) => legality.some((l) => l[id] !== undefined && !l[id]!.isNonstandard);
  const queue: string[] = [];
  const addSpecies = (id: string) => {
    if (kept.species.has(id)) return;
    if (!exists('pokedex', id)) throw new Error(`Species "${id}" is referenced but not in any patch's pokedex`);
    kept.species.add(id);
    queue.push(id);
  };
  const addItem = (id: string) => {
    if (kept.items.has(id)) return;
    kept.items.add(id);
    for (const t of byPatch) {
      const megaStone = t.items[id]?.megaStone as Record<string, string> | string | undefined;
      const megas = typeof megaStone === 'string' ? [megaStone] : Object.values(megaStone ?? {});
      for (const mega of megas) addSpecies(toID(mega));
    }
  };

  for (const w of whitelists) {
    for (const id of w.abilities) kept.abilities.add(id);
    for (const id of w.items) addItem(id);
    for (const id of w.species) addSpecies(id);
  }
  while (queue.length) {
    const id = queue.shift()!;
    for (const t of byPatch) {
      const species = t.pokedex[id];
      if (!species) continue;
      for (const ability of Object.values((species.abilities as Record<string, string>) ?? {})) {
        kept.abilities.add(toID(ability));
      }
      for (const move of t.learnsets[id] ?? []) kept.moves.add(move);
      const baseId = idOf(species.baseSpecies ?? species.name);
      if (baseId !== id) addSpecies(baseId);
      const base = byPatch.map((p) => p.pokedex[baseId]).find(Boolean);
      for (const forme of ((base?.otherFormes as string[] | undefined) ?? []).map(toID)) {
        if (forme !== id && exists('pokedex', forme) && familyOk(forme)) addSpecies(forme);
      }
    }
  }

  // Closure check.
  const missing: string[] = [];
  const need = (kind: keyof Kept, id: string, from: string) => {
    if (!kept[kind].has(id)) missing.push(`${from} → ${kind} "${id}"`);
  };
  for (const t of byPatch) {
    for (const id of kept.species) {
      const species = t.pokedex[id];
      if (!species) continue;
      for (const ability of Object.values((species.abilities as Record<string, string>) ?? {})) {
        need('abilities', toID(ability), id);
      }
      if (species.baseSpecies) need('species', idOf(species.baseSpecies), id);
      for (const key of ['battleOnly', 'changesFrom']) {
        const refs = ([] as unknown[]).concat(species[key] ?? []);
        for (const ref of refs) need('species', idOf(ref), id);
      }
      for (const move of t.learnsets[id] ?? []) need('moves', move, `${id}'s learnset`);
    }
    for (const id of kept.items) {
      const megaStone = t.items[id]?.megaStone as Record<string, string> | string | undefined;
      const megas = typeof megaStone === 'string' ? [megaStone] : Object.values(megaStone ?? {});
      for (const mega of megas) need('species', toID(mega), id);
    }
  }
  if (missing.length) {
    throw new Error(`Pruning left dangling references:\n  ${[...new Set(missing)].join('\n  ')}`);
  }
  for (const kind of ['abilities', 'items'] as const) {
    for (const id of kept[kind]) {
      if (!exists(kind, id)) throw new Error(`${kind} "${id}" is referenced but not in any patch's table`);
    }
  }
  return kept;
}

/** Keeps only the ids in `keep`. */
export function pick<T>(table: Table<T>, keep: ReadonlySet<string>): Table<T> {
  return Object.fromEntries(Object.entries(table).filter(([id]) => keep.has(id)));
}

// -------------------------------------------------------- patch bookkeeping
// The decisions sync.ts makes about patches, on values it has already fetched.

/** What the sync needs to know about one upstream commit. */
export interface CommitMeta {
  sha: string;
  message: string;
  /** Committer date, ISO 8601. */
  date: string;
  /** First parent; undefined for a root commit. */
  parent: string | undefined;
  files: readonly string[];
}

export interface Patch {
  id: string;
  version: string | null;
  commits: string[];
  title: string;
  files: string[];
  /** Parent of the first commit. */
  before: string;
  /** The patch's own last commit. */
  after: string;
  /** Last commit of the patch's lifetime: the next patch's `before`, or the synced commit. */
  end: string;
  regulations: string[];
}

/** First line of a commit message. */
export const commitTitle = (message: string): string => message.split('\n', 1)[0]!.trim();

const shortSha = (sha: string) => sha.slice(0, 7);

/**
 * The patch list, oldest first, from PATCHES (commit SHAs per patch) and each
 * commit's metadata. The id is the first commit's committer date (calver),
 * the version the one the messages state, the title the first commit's,
 * `files` every file the patch's commits touched. A patch's `end` is the next
 * patch's `before`, or `synced` for the newest. `regulations` is left empty.
 *
 * Throws on a missing commit, a root commit, two patches starting on the same
 * UTC day, or patches listed out of order.
 */
export function buildPatches(
  commits: readonly (readonly string[])[],
  meta: ReadonlyMap<string, CommitMeta>,
  synced: string,
): Patch[] {
  const get = (sha: string) => {
    const m = meta.get(sha);
    if (!m) throw new Error(`No metadata for commit ${sha}`);
    return m;
  };
  const patches = commits.map((shas): Patch => {
    if (!shas.length) throw new Error('A patch needs at least one commit');
    const first = get(shas[0]!);
    if (!first.parent) throw new Error(`${shortSha(first.sha)} has no parent`);
    return {
      id: calver(new Date(first.date)),
      version: statedVersion(shas.map((c) => get(c).message)),
      commits: shas.map((c) => get(c).sha),
      title: commitTitle(first.message),
      files: [...new Set(shas.flatMap((c) => get(c).files))].sort(),
      before: first.parent,
      after: get(shas.at(-1)!).sha,
      end: synced,
      regulations: [],
    };
  });
  for (const [i, patch] of patches.entries()) {
    const next = patches[i + 1];
    if (!next) continue;
    patch.end = next.before;
    if (comparePatchIds(patch.id, next.id) >= 0) {
      throw new Error(
        next.id === patch.id
          ? `Two patches start on ${patch.id} (UTC). List their commits as one patch.`
          : `Patches are out of order: ${patch.id} is listed before ${next.id}`,
      );
    }
  }
  return patches;
}

/**
 * How one patch's last commit relates to the synced commit: GitHub's compare
 * status for `synced...last`, and the commits of that range (the ones the
 * synced commit doesn't have).
 */
export interface Containment {
  status: 'ahead' | 'behind' | 'identical' | 'diverged';
  notInSynced: readonly string[];
}

/**
 * How many patches, counted from the oldest, the synced commit contains. A
 * patch is in when its last commit is an ancestor of (or is) the synced
 * commit. Throws if the synced commit predates the first patch, has only part
 * of a patch's commits, or contains a patch without the one before it.
 */
export function includedPatches(
  patches: readonly (readonly string[])[],
  containment: readonly Containment[],
): number {
  if (containment.length !== patches.length) throw new Error('One containment result is needed per patch');
  let included = 0;
  for (const [i, shas] of patches.entries()) {
    const { status, notInSynced } = containment[i]!;
    if (status === 'behind' || status === 'identical') {
      if (included !== i) throw new Error(`Patch ${i + 1} is in the synced commit but patch ${included + 1} isn't`);
      included++;
      continue;
    }
    const missing = new Set(notInSynced);
    const contained = shas.filter((c) => !missing.has(c));
    if (contained.length) {
      throw new Error(
        `The synced commit has only part of a patch: ${contained.map(shortSha).join(', ')} but not ` +
          shas.filter((c) => missing.has(c)).map(shortSha).join(', '),
      );
    }
  }
  if (!included) throw new Error('The synced commit predates the first patch');
  return included;
}

/**
 * Which regulations belong to each patch: those whose format runs on
 * `rootMod` at the patch's end (`formatsAtEnd[i]`). Returns them per patch,
 * keyed and sorted by regulation, and all of them sorted. Throws if a
 * regulation already on disk (`onDisk`) belongs to no patch, so it can't
 * silently disappear from the output.
 */
export function regulationsByPatch(
  formatsAtEnd: readonly ReadonlyMap<string, Format>[],
  rootMod: string,
  onDisk: readonly string[] = [],
): { formats: Map<string, Format>[]; regulations: string[] } {
  const formats = formatsAtEnd.map(
    (all) => new Map([...all].filter(([, f]) => f.mod === rootMod).sort(([a], [b]) => (a < b ? -1 : 1))),
  );
  const regulations = [...new Set(formats.flatMap((f) => [...f.keys()]))].sort();
  const missing = onDisk.filter((reg) => !regulations.includes(reg));
  if (missing.length) {
    throw new Error(
      `${missing.map((r) => `data/regulations/${r}.json`).join(', ')}: no patch up to the synced commit runs ` +
        `${missing.length > 1 ? 'them' : 'it'} on ${rootMod}. Check PATCHES in src/sync.ts.`,
    );
  }
  return { formats, regulations };
}

/**
 * Reverse reconstruction: every patch's tables, oldest first, from the newest
 * patch's tables and, for each patch but the oldest, its tables just before
 * and just after its own commits (`ranges[i]`; `ranges[0]` is ignored). Each
 * older patch is the next one with that patch's changes reverted (see
 * revertChanges). Also returns the ids each patch changed, per table; the
 * oldest patch has none.
 */
export function reconstruct<K extends string>(
  newest: Readonly<Record<K, Table>>,
  ranges: readonly ({ before: Readonly<Record<K, Table>>; after: Readonly<Record<K, Table>> } | undefined)[],
): { perPatch: Record<K, Table>[]; changedBy: Record<K, string[]>[] } {
  const names = Object.keys(newest) as K[];
  const empty = () => Object.fromEntries(names.map((n) => [n, []])) as unknown as Record<K, string[]>;
  const n = ranges.length;
  if (!n) throw new Error('No patches to reconstruct');
  const perPatch: Record<K, Table>[] = new Array(n);
  const changedBy: Record<K, string[]>[] = ranges.map(empty);
  perPatch[n - 1] = { ...newest };
  for (let i = n - 1; i > 0; i--) {
    const range = ranges[i];
    if (!range) throw new Error(`Patch ${i + 1} has no before/after tables`);
    const older = {} as Record<K, Table>;
    for (const name of names) {
      const { table, changed } = revertChanges(perPatch[i]![name], range.before[name], range.after[name]);
      older[name] = table;
      changedBy[i]![name] = changed;
    }
    perPatch[i - 1] = older;
  }
  return { perPatch, changedBy };
}
