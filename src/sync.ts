// Snapshots the Pokémon Showdown data tables for Champions into data/: one
// file per entity, versioned by game patch, plus one whitelist per VGC
// regulation, versioned the same way.
//
//   pnpm sync                       # from the current upstream master
//   pnpm sync <commit>              # from a specific commit, branch or tag
//   pnpm sync <commit> --truncate   # drop patches <commit> doesn't contain without asking
//   pnpm sync --report=<dir>        # also write report.json and report.md there, for CI
//
// Sources come from github.com/smogon/pokemon-showdown, never the npm
// package, which lags master by months. The ref is resolved to a full SHA
// first and every file is fetched at a SHA. Set GITHUB_TOKEN to raise the API
// rate limit. See README.md for the layout and the patch rules; the
// transforms themselves are in snapshot.ts and history.ts.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import {
  buildPatches,
  changedIds,
  commitTitle,
  pick,
  prune,
  reconstruct,
  regulationsByPatch,
  toRange,
  versionTable,
  type CommitMeta,
  type PruneTables,
  type Whitelist,
} from './history.ts';
import {
  exportAnnotation,
  groupTableHandlers,
  HANDLER_SOURCES,
  handlersFile,
  readHandlerSpec,
  type HandlerSpec,
  type Kind,
} from './handlers.ts';
import { entityFiles, json, readTree, writeTree, type OutputFile } from './output.ts';
import { allPages } from './pages.ts';
import {
  droppedPatches,
  groupPatches,
  regulationCommits,
  titleSuggestsPatch,
  touchesChampionsTable,
  unmatchedOverrides,
} from './patches.ts';
import {
  changedFiles,
  describeUpstream,
  formatCounts,
  reportMarkdown,
  type Changes,
  type CommitChanges,
  type Report,
  type Upstream,
} from './report.ts';
import { HttpError, withRetry } from './retry.ts';
import {
  applyMod,
  buildLearnsets,
  buildLegality,
  canonical,
  evaluate,
  findRegulations,
  fromLearnsetFlags,
  isLegal,
  plain,
  resolveBans,
  whitelist,
  type Entry,
  type Format,
  type Table,
} from './snapshot.ts';
import { FORMATS, FORMATS_DATA, isSyncInput, ROOT_MOD, TABLES, tableSourceFiles, type TableName } from './sources.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'data');
const REPO = 'smogon/pokemon-showdown';

/**
 * When to start looking for patches: just before Champions, and with it the
 * first regulation, was added to Showdown (b555f4d). Compared with committer
 * dates, which are set when a commit lands, so later commits can't predate it.
 */
const HISTORY_START = '2026-04-11T00:00:00Z';

/**
 * Corrections to the patch rules (src/patches.ts), by full commit SHA. Not
 * needed unless the rules got a commit wrong.
 */
const PATCH_OVERRIDES: Record<string, 'patch' | 'fix'> = {};

/**
 * Archive mods deleted upstream: the last commit that has them. Only used to
 * cross-check the reconstructed patches against Showdown's own archives.
 */
const PINNED: Record<string, string> = {
  // championsregma was deleted in 812501e ("Add Champions Regulation M-C").
  // This is its parent.
  'M-A': '81c39fb3facd0c82bc6753295b2b079190fa3e6f',
};

type Tables = Record<TableName, Table>;

const short = (sha: string) => sha.slice(0, 7);
const count = (t: object) => Object.keys(t).length;
const warn = (message: string) => console.warn(`warning: ${message}`);

// ---------------------------------------------------------------- fetching

const TOKEN = process.env.GITHUB_TOKEN;
let apiCalls = 0;

async function api<T>(route: string, accept = 'application/vnd.github+json'): Promise<T> {
  const url = `https://api.github.com/repos/${REPO}/${route}`;
  apiCalls++;
  return withRetry(async () => {
    const res = await fetch(url, {
      headers: { accept, 'x-github-api-version': '2022-11-28', ...(TOKEN && { authorization: `Bearer ${TOKEN}` }) },
    });
    if (!res.ok) {
      const hint = res.status === 403 || res.status === 429 ? ' (rate limited? set GITHUB_TOKEN)' : '';
      throw new HttpError(res.status, `${res.status} ${res.statusText} for ${url}${hint}`);
    }
    return (accept === 'application/vnd.github.sha' ? (await res.text()).trim() : await res.json()) as T;
  });
}

const fileCache = new Map<string, Promise<string | undefined>>();

/** A file at a commit, or undefined if it doesn't exist there. Cached. */
function fetchFile(commit: string, file: string): Promise<string | undefined> {
  if (!isSyncInput(file)) throw new Error(`${file} is not listed as a sync input; add it in src/sources.ts`);
  const key = `${commit}/${file}`;
  let text = fileCache.get(key);
  if (!text) {
    const url = `https://raw.githubusercontent.com/${REPO}/${key}`;
    text = withRetry(async () => {
      const res = await fetch(url);
      if (res.status === 404) return undefined;
      if (!res.ok) throw new HttpError(res.status, `${res.status} ${res.statusText} for ${url}`);
      return await res.text();
    });
    fileCache.set(key, text);
  }
  return text;
}

const evalCache = new Map<string, Promise<Table | undefined>>();

/** A file's export at a commit, or undefined if the file doesn't exist. Cached; treat as read-only. */
function optionalTable(commit: string, file: string, exportName: string): Promise<Table | undefined> {
  const key = `${commit}/${file}#${exportName}`;
  let t = evalCache.get(key);
  if (!t) {
    t = fetchFile(commit, file).then((source) =>
      source === undefined ? undefined : evaluate(source, exportName, file),
    );
    evalCache.set(key, t);
  }
  return t;
}

async function table(commit: string, file: string, exportName: string): Promise<Table> {
  const t = await optionalTable(commit, file, exportName);
  if (!t) throw new Error(`${file} not found at ${commit}`);
  return t;
}

async function regulationsAt(commit: string): Promise<Map<string, Format>> {
  return findRegulations((await table(commit, FORMATS, 'Formats')) as unknown as unknown[]);
}

/**
 * A mod and the mods it inherits from, root first: `championsregmb` gives
 * ['champions', 'championsregmb']. Follows `inherit` in each scripts.ts until
 * a mod has none, which means it sits directly on the gen 9 base data.
 */
async function modChain(commit: string, mod: string): Promise<string[]> {
  const chain: string[] = [];
  for (let m: unknown = mod; m && m !== 'gen9'; ) {
    if (typeof m !== 'string') throw new Error(`Bad inherit ${String(m)} in ${chain[0]}'s scripts.ts`);
    if (chain.includes(m)) throw new Error(`Mods inherit in a loop: ${[m, ...chain].join(' → ')}`);
    chain.unshift(m);
    m = (await table(commit, `data/mods/${m}/scripts.ts`, 'Scripts')).inherit;
  }
  return chain;
}

/**
 * Overlays each mod's copy of `file` in chain order on `base`. A mod without
 * the file inherits its parent's table unchanged, as in Showdown. Returns the
 * merged table and the paths that took part.
 */
async function overlay(
  commit: string,
  chain: readonly string[],
  file: string,
  exportName: string,
  base: { table: Table; paths: string[] } = { table: {}, paths: [] },
): Promise<{ table: Table; paths: string[] }> {
  let merged = base.table;
  const paths = [...base.paths];
  for (const mod of chain) {
    const modPath = `data/mods/${mod}/${file}`;
    const modTable = await optionalTable(commit, modPath, exportName);
    if (!modTable) continue;
    merged = applyMod(merged, modTable);
    paths.push(modPath);
  }
  if (!paths.length) throw new Error(`No ${file} in any of ${chain.join(', ')} at ${commit}`);
  return { table: merged, paths };
}

const handlerCache = new Map<string, Promise<HandlerSpec>>();

/** What the engine declares about handlers at a commit (see handlers.ts). Cached. */
function handlersAt(commit: string): Promise<HandlerSpec> {
  let names = handlerCache.get(commit);
  if (!names) {
    names = (async () => {
      const sources: Record<string, string> = {};
      for (const file of HANDLER_SOURCES) {
        const source = await fetchFile(commit, file);
        if (source === undefined) throw new Error(`${file} not found at ${commit}`);
        sources[file] = source;
      }
      return readHandlerSpec(sources);
    })();
    handlerCache.set(commit, names);
  }
  return names;
}

/**
 * The handler kind of a table's entries, from the type annotation on the
 * export of every file it was built from. They must agree.
 */
async function tableKind(
  commit: string,
  files: readonly string[],
  exportName: string,
  handlers: HandlerSpec,
): Promise<Kind | undefined> {
  const kinds = new Set<Kind | undefined>();
  for (const file of files) {
    const source = await fetchFile(commit, file);
    if (source === undefined) throw new Error(`${file} not found at ${commit}`);
    kinds.add(handlers.tableKind(exportAnnotation(source, exportName, file), file));
  }
  if (kinds.size !== 1) throw new Error(`${files.join(', ')} declare ${exportName} as different kinds at ${short(commit)}`);
  return [...kinds][0];
}

interface Built {
  tables: Tables;
  paths: Record<TableName, string[]>;
}

const builtCache = new Map<string, Promise<Built>>();

/** Every table in TABLES for a mod chain at a commit, as plain JSON. Cached; treat as read-only. */
function tablesAt(commit: string, chain: readonly string[] = [ROOT_MOD]): Promise<Built> {
  const key = `${commit}:${chain.join(',')}`;
  let built = builtCache.get(key);
  if (!built) {
    built = (async () => {
      const tables = {} as Tables;
      const paths = {} as Record<TableName, string[]>;
      const handlers = await handlersAt(commit);
      for (const spec of TABLES) {
        const base = 'base' in spec ? { table: await table(commit, spec.base, spec.exportName), paths: [spec.base] } : undefined;
        const merged = await overlay(commit, chain, spec.mod, spec.exportName, base);
        const text = 'text' in spec ? await table(commit, spec.text, `${spec.exportName}Text`) : undefined;
        const kind = await tableKind(commit, merged.paths, spec.exportName, handlers);
        tables[spec.name] = plain(groupTableHandlers(spec.transform(merged.table, text), handlers, kind));
        paths[spec.name] = 'text' in spec ? [...merged.paths, spec.text] : merged.paths;
      }
      return { tables, paths };
    })();
    builtCache.set(key, built);
  }
  return built;
}

// ----------------------------------------------------------------- patches

interface CommitInfo {
  sha: string;
  commit: { message: string; committer: { date: string } };
  parents: { sha: string }[];
  files?: { filename: string }[];
}

interface Compare {
  status: 'ahead' | 'behind' | 'identical' | 'diverged';
  total_commits: number;
  commits: { sha: string; commit: { message: string }; parents: { sha: string }[] }[];
  files?: { filename: string }[];
}

const title = commitTitle;

/** A commit with every file it touched. GitHub lists 300 to a page and 3000 in all; past that, throws. */
async function commitMeta(sha: string): Promise<CommitMeta> {
  const info = await api<CommitInfo>(`commits/${sha}`);
  const files = await allPages(
    async (page) => (page === 1 ? info : await api<CommitInfo>(`commits/${sha}?page=${page}`)).files ?? [],
    300,
    3000,
  );
  return {
    sha: info.sha,
    message: info.commit.message,
    date: info.commit.committer.date,
    parent: info.parents[0]?.sha,
    files: files.map((f) => f.filename),
  };
}

/** Every commit up to `synced` since HISTORY_START that touches `file`, or all of them. Oldest first. */
async function commitsSince(synced: string, file?: string): Promise<CommitInfo[]> {
  const commits = await allPages((page) => {
    const query = new URLSearchParams({ sha: synced, since: HISTORY_START, per_page: '100', page: String(page) });
    if (file) query.set('path', file);
    return api<CommitInfo[]>(`commits?${query}`);
  }, 100);
  return commits.reverse();
}

/**
 * The commits that make up the game patches `synced` contains, oldest first:
 * those that add a regulation, and those whose title reads like a patch and
 * that change a Champions table. See "Finding patches" in the README.
 */
async function findPatchCommits(synced: string): Promise<CommitMeta[]> {
  const formats: { sha: string; source: string }[] = [];
  const formatsCommits = await commitsSince(synced, FORMATS);
  for (let i = 0; i < formatsCommits.length; i += 20) {
    const batch = formatsCommits.slice(i, i + 20);
    const sources = await Promise.all(batch.map((c) => fetchFile(c.sha, FORMATS)));
    for (const [j, c] of batch.entries()) formats.push({ sha: c.sha, source: sources[j] ?? '' });
  }
  const addsRegulation = regulationCommits(formats);

  const history = await commitsSince(synced);
  for (const sha of unmatchedOverrides(PATCH_OVERRIDES, new Set(history.map((c) => c.sha)))) {
    warn(`PATCH_OVERRIDES lists ${short(sha)}, which isn't in the history up to ${short(synced)}`);
  }
  const out: CommitMeta[] = [];
  for (const { sha, commit } of history) {
    // A correction beats every rule, the regulation one included.
    const override = PATCH_OVERRIDES[sha];
    if (override) {
      const regulation = override === 'fix' && addsRegulation.has(sha) ? ', though it adds a regulation' : '';
      console.log(`Override: ${short(sha)} (${title(commit.message)}) treated as a ${override}${regulation}`);
    }
    if (override === 'fix') continue;
    const certain = override === 'patch' || addsRegulation.has(sha);
    if (!certain && !titleSuggestsPatch(commit.message)) continue;
    const meta = await commitMeta(sha);
    if (!certain) {
      // The first parent is the only one: upstream squash-merges. For a merge
      // commit it would still be right, giving what the merge brought in.
      if (!meta.parent || !touchesChampionsTable(meta.files)) continue;
      const changes = tableChanges((await tablesAt(meta.parent)).tables, (await tablesAt(sha)).tables);
      if (!Object.keys(changes).length) continue;
    }
    out.push(meta);
  }
  return out;
}

async function confirmTruncation(dropped: readonly { id: string }[]): Promise<void> {
  const list = dropped.map((p) => p.id).join(', ');
  console.warn(`This sync would drop ${dropped.length} patch(es) that data/ has: ${list}.`);
  if (process.argv.includes('--truncate')) return;
  if (!process.stdin.isTTY) throw new Error('Pass --truncate to drop patches from data/.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Continue? [y/N] ');
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) throw new Error('Aborted.');
}

/** The ids that differ between two sets of tables. */
function tableChanges(before: Tables, after: Tables): Changes {
  const changes: Changes = {};
  for (const { name } of TABLES) {
    const ids = changedIds(before[name], after[name]);
    if (ids.length) changes[name] = ids;
  }
  return changes;
}

/**
 * The upstream commits that changed a table between the previous synced
 * commit and `synced`. Printed, and part of the report.
 */
async function upstreamChanges(
  previous: string,
  synced: string,
  current: Tables,
  patchOf: ReadonlyMap<string, string>,
): Promise<Upstream> {
  if (previous === synced) return { commits: [], unattributed: {}, complete: true };
  const cmp = await api<Compare>(`compare/${previous}...${synced}`);
  if (cmp.status !== 'ahead') {
    warn(`${short(synced)} doesn't come after ${short(previous)}, the commit data/ was synced at; not listing the commits between them`);
    return { commits: [], unattributed: {}, complete: false };
  }
  const listedFiles = (cmp.files ?? []).map((f) => f.filename);
  const complete = cmp.total_commits <= cmp.commits.length && listedFiles.length < 300;
  if (!complete) warn(`GitHub lists only part of the changes since ${short(previous)}; some commits may be missing below`);
  const sources = tableSourceFiles();
  const touched = listedFiles.filter((f) => sources.has(f));
  // The compare lists files for the whole range only. Each changed table file
  // is then checked commit by commit, from raw files (not rate-limited).
  const commits: CommitChanges[] = [];
  for (const c of cmp.commits) {
    const parent = c.parents[0]?.sha;
    if (!parent) continue;
    let fileChanged = false;
    for (const file of touched) {
      if ((await fetchFile(c.sha, file)) !== (await fetchFile(parent, file))) fileChanged = true;
    }
    if (!fileChanged) continue;
    const changes = tableChanges((await tablesAt(parent)).tables, (await tablesAt(c.sha)).tables);
    commits.push({ sha: c.sha, title: title(c.commit.message), changes });
  }
  const total = tableChanges((await tablesAt(previous)).tables, current);
  const upstream = describeUpstream(total, commits, patchOf, complete);
  if (upstream.commits.length) console.log(`Table changes since ${short(previous)}:`);
  for (const c of upstream.commits) {
    console.log(`  ${short(c.sha)} ${c.title} — ${formatCounts(c.counts)} (${c.patch ? `patch ${c.patch}` : 'fix'})`);
  }
  for (const [name, ids] of Object.entries(upstream.unattributed)) {
    warn(`${ids.length} ${name} changed since ${short(previous)} in no commit the sync looked at: ${ids.join(' ')}`);
  }
  return upstream;
}

// ------------------------------------------------------------- regulations

interface RegulationVersion {
  format: Format;
  species: string[];
  abilities: string[];
  items: string[];
  moves: string[];
}

/**
 * The formats-data a mod chain sees at a commit: base data/formats-data.ts
 * with each mod's copy overlaid, as in Showdown. Species a mod doesn't list
 * (CAP, Pokéstar) keep their base entries.
 */
async function formatsDataAt(commit: string, chain: readonly string[]) {
  return overlay(commit, chain, 'formats-data.ts', 'FormatsData', {
    table: await table(commit, FORMATS_DATA, 'FormatsData'),
    paths: [FORMATS_DATA],
  });
}

/** A regulation's whitelist at a commit, from its format and mod chain there. */
async function buildWhitelist(commit: string, format: Format): Promise<{ list: RegulationVersion; paths: string[] }> {
  const chain = await modChain(commit, format.mod);
  const { tables, paths } = await tablesAt(commit, chain);
  const bans = resolveBans(format.banlist ?? [], tables);
  const formatsData = await formatsDataAt(commit, chain);
  const legality = buildLegality(formatsData.table, tables.pokedex, bans.species);
  return {
    list: {
      format,
      species: Object.keys(legality).filter((id) => isLegal(legality[id]!)).sort(),
      abilities: whitelist(tables.abilities, bans.abilities),
      items: whitelist(tables.items, bans.items),
      moves: whitelist(tables.moves, bans.moves),
    },
    paths: [FORMATS, ...formatsData.paths, ...paths.pokedex, ...paths.abilities, ...paths.items, ...paths.moves],
  };
}

// -------------------------------------------------------------------- main

const ref = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'master';
const reportArg = process.argv.slice(2).find((a) => a === '--report' || a.startsWith('--report='));
const reportDir = reportArg?.slice('--report='.length);
if (reportArg && !reportDir) throw new Error('Pass a directory: --report=<dir>');
const synced = await api<string>(`commits/${ref}`, 'application/vnd.github.sha');
console.log(`Syncing ${REPO} at ${short(synced)}`);

const before = readTree(OUT_DIR);
const onDiskJson = <T>(file: string): T | undefined => {
  const content = before.get(file);
  return content === undefined ? undefined : (JSON.parse(content) as T);
};

// The patches the synced commit contains.
const patchMeta = await findPatchCommits(synced);
const patchCommits = groupPatches(patchMeta);
if (!patchCommits.length) throw new Error('The synced commit predates the first patch');
const dropped = droppedPatches(onDiskJson<{ id: string; commits: string[] }[]>('patches.json') ?? [], patchCommits);
if (dropped.length) await confirmTruncation(dropped);

const meta = new Map(patchMeta.map((m) => [m.sha, m]));
const patches = buildPatches(patchCommits, meta, synced);
const patchIds = patches.map((p) => p.id);
for (const p of patches) console.log(`Patch ${p.id}: ${p.commits.map(short).join(', ')} (${p.title})`);

// Which regulations belong to each patch: those on `champions` at its end.
// A regulation on disk that no patch has any more would silently vanish, so
// regulationsByPatch throws on it.
const regDir = path.join(OUT_DIR, 'regulations');
const onDisk = existsSync(regDir)
  ? readdirSync(regDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
  : [];
const formatsAtEnd: Map<string, Format>[] = [];
for (const patch of patches) formatsAtEnd.push(await regulationsAt(patch.end));
const { formats: formatsByPatch, regulations } = regulationsByPatch(formatsAtEnd, ROOT_MOD, onDisk);
for (const [i, patch] of patches.entries()) patch.regulations = [...formatsByPatch[i]!.keys()];

// ------------------------------------------- reverse reconstruction

const current = await tablesAt(synced);
const ranges: ({ before: Tables; after: Tables } | undefined)[] = [];
for (const [i, patch] of patches.entries()) {
  ranges.push(
    i === 0 ? undefined : { before: (await tablesAt(patch.before)).tables, after: (await tablesAt(patch.after)).tables },
  );
}
const { perPatch, changedBy } = reconstruct(current.tables, ranges);

for (let i = patches.length - 1; i > 0; i--) {
  const patch = patches[i]!;
  console.log(
    `${patch.id}: ${TABLES.map(({ name }) => `${changedBy[i]![name].length} ${name}`).join(', ')} changed by ` +
      patch.commits.map(short).join(', '),
  );

  // Other commits inside a multi-commit patch's range that touch a table.
  if (patch.commits.length > 1) {
    const cmp = await api<Compare>(`compare/${patch.before}...${patch.after}`);
    const sources = tableSourceFiles();
    const own = new Set(patch.commits);
    const others = cmp.commits.filter((c) => !own.has(c.sha));
    for (const c of others) {
      const parent = c.parents[0]?.sha;
      if (!parent) continue;
      for (const file of (cmp.files ?? []).map((f) => f.filename).filter((f) => sources.has(f))) {
        if ((await fetchFile(c.sha, file)) !== (await fetchFile(parent, file))) {
          warn(`${short(c.sha)} (${title(c.commit.message)}) is inside patch ${patch.id}'s range and touches ${file}`);
        }
      }
    }
  }
}

// What the tables can't show: files outside the snapshot, and table files
// whose merged table didn't change (handler-only edits). The oldest patch is
// the baseline and has nothing to compare against.
// formats-data feeds the whitelists; translations and random battles don't
// affect play.
const sources = tableSourceFiles();
const ignored = (f: string) =>
  f.endsWith('/formats-data.ts') || /^data\/text\/[^/]+\//.test(f) || f.startsWith('data/random-battles/');
for (const [i, patch] of patches.entries()) {
  if (i === 0) continue;
  const unseen = patch.files.filter(
    (f) =>
      !sources.has(f) &&
      !ignored(f) &&
      (f.startsWith('sim/') || (f.startsWith('data/') && (!f.startsWith('data/mods/') || f.startsWith(`data/mods/${ROOT_MOD}/`)))),
  );
  for (const f of unseen) warn(`patch ${patch.id} changed ${f}, which the tables don't capture; check it by hand`);
  for (const f of patch.files.filter((f) => sources.has(f))) {
    const name = sources.get(f)!;
    if (!changedBy[i]![name].length) {
      warn(`patch ${patch.id} changed ${f} but not the ${name} table (a handler-only edit?); check it by hand`);
    }
  }
}

// Learnsets per patch. Every move must exist and, in the newest patch, be
// standard. In an older, reconstructed patch, a move that isn't in the game
// yet is dropped (a later fix taught it; see buildLearnsets).
const learnsetLists = perPatch.map((t, i) => {
  if (i === patches.length - 1) return buildLearnsets(fromLearnsetFlags(t.learnsets), t.moves);
  const dropped: [string, string][] = [];
  const lists = buildLearnsets(fromLearnsetFlags(t.learnsets), t.moves, dropped);
  if (dropped.length) {
    warn(
      `patch ${patches[i]!.id}: left out of learnsets because the move isn't in the game yet: ` +
        dropped.map(([species, move]) => `${species}/${move}`).join(', '),
    );
  }
  return lists;
});

// ------------------------------------------------- regulation whitelists

const whitelistsByReg = new Map<string, [patch: string, list: RegulationVersion][]>();
const regPaths = new Map<string, Set<string>>();
const allWhitelists: Whitelist[] = [];
for (const [i, patch] of patches.entries()) {
  for (const [reg, format] of formatsByPatch[i]!) {
    const { list, paths } = await buildWhitelist(patch.end, format);
    allWhitelists.push(list);
    if (!whitelistsByReg.has(reg)) whitelistsByReg.set(reg, []);
    whitelistsByReg.get(reg)!.push([patch.id, list]);
    if (!regPaths.has(reg)) regPaths.set(reg, new Set());
    for (const p of paths) regPaths.get(reg)!.add(p);
  }
}

// ---------------------------------------------------------------- pruning

const rootLegality: Table[] = [];
for (const [i, patch] of patches.entries()) {
  const formatsData = await formatsDataAt(patch.end, [ROOT_MOD]);
  const pokedex = i === patches.length - 1 ? current.tables.pokedex : (await tablesAt(patch.end)).tables.pokedex;
  rootLegality.push(buildLegality(formatsData.table, pokedex));
}
const pruneInput: PruneTables[] = perPatch.map((t, i) => ({
  pokedex: t.pokedex,
  abilities: t.abilities,
  items: t.items,
  moves: t.moves,
  learnsets: learnsetLists[i]!,
}));
const kept = prune(pruneInput, allWhitelists, rootLegality);

const keepFor: Partial<Record<TableName, Set<string>>> = {
  pokedex: kept.species,
  abilities: kept.abilities,
  items: kept.items,
  moves: kept.moves,
  learnsets: kept.species,
};

// ------------------------------------------------------------- versioning

const files: OutputFile[] = [];
const manifestTables: Record<string, { paths: string[]; count: number }> = {};
const multiRun = (name: string, id: string, versions: Entry[]) => {
  for (const v of versions) {
    if (String(v.patches).includes('||')) warn(`${name}/${id} has a version for non-adjacent patches: ${String(v.patches)}`);
  }
};

for (const { name } of TABLES) {
  const byPatch = perPatch.map((t, i): [string, Table] => {
    let table = name === 'learnsets'
      ? Object.fromEntries(Object.entries(learnsetLists[i]!).map(([id, moves]) => [id, { moves }]))
      : t[name];
    const keep = keepFor[name];
    if (keep) table = pick(table, keep);
    return [patchIds[i]!, table];
  });
  const versioned = versionTable(byPatch, patchIds);
  for (const [id, versions] of Object.entries(versioned)) multiRun(name, id, versions);
  files.push(...entityFiles(name, versioned));
  manifestTables[name] = { paths: current.paths[name], count: count(versioned) };

  const total = new Set(perPatch.flatMap((t) => Object.keys(name === 'learnsets' ? learnsetLists[perPatch.indexOf(t)]! : t[name]))).size;
  const changed = Object.values(versioned).filter((v) => v.length > 1).length;
  console.log(
    `${short(synced)}: ${count(versioned)} ${name} (${changed} changed, ${total - count(versioned)} pruned) → data/${name}/`,
  );
}

for (const reg of regulations) {
  const lists = whitelistsByReg.get(reg)!;
  const versions = versionTable(lists.map(([patch, list]): [string, Table] => [patch, { [reg]: list as unknown as Entry }]), patchIds)[reg]!;
  multiRun('regulations', reg, versions);
  const range = toRange(lists.map(([patch]) => patch), patchIds);
  files.push({
    path: `regulations/${reg}.json`,
    content: json({
      $comment: 'Generated by src/sync.ts (pnpm sync); do not edit by hand.',
      source: { repository: REPO, commit: synced, paths: [...regPaths.get(reg)!] },
      regulation: reg,
      patches: range,
      versions,
    }),
  });
  const last = lists.at(-1)![1];
  console.log(
    `${reg} (${range}): ${versions.length} version(s); latest ${last.species.length} species, ` +
      `${last.abilities.length} abilities, ${last.items.length} items, ${last.moves.length} moves`,
  );
}

files.push({
  path: 'patches.json',
  content: json(
    patches.map(({ id, version, commits, title, regulations, files }) => ({ id, version, commits, title, regulations, files })),
  ),
});
// The handler declarations of every commit the tables were built from, so
// the packages' types accept every version.
const builtFrom = new Set([synced, ...patches.slice(1).flatMap((p) => [p.before, p.after])]);
const handlerSpecs: HandlerSpec[] = [];
for (const commit of builtFrom) handlerSpecs.push(await handlersAt(commit));
files.push({
  path: 'handlers.json',
  content: json({
    $comment: 'Generated by src/sync.ts (pnpm sync); do not edit by hand.',
    kinds: handlersFile(handlerSpecs),
  }),
});
files.push({
  path: 'manifest.json',
  content: json({
    $comment: 'Generated by src/sync.ts (pnpm sync); do not edit by hand.',
    repository: REPO,
    commit: synced,
    tables: manifestTables,
    handlers: { paths: [...HANDLER_SOURCES], commits: [...builtFrom] },
  }),
});

// ------------------------------------------------------------- validation

// Showdown's archive mods hold its own snapshot of older patches. The entries
// an archive overrides should match our reconstruction of its regulation's
// patch (ignoring text and legality).
const archives: { reg: string; commit: string; mod: string }[] = [];
const live = await regulationsAt(synced);
for (const [reg, format] of live) if (format.mod !== ROOT_MOD) archives.push({ reg, commit: synced, mod: format.mod });
for (const [reg, pin] of Object.entries(PINNED)) {
  if (live.has(reg)) continue;
  const format = (await regulationsAt(pin)).get(reg);
  if (!format) throw new Error(`Reg ${reg} is pinned to ${pin}, which has no such format`);
  archives.push({ reg, commit: pin, mod: format.mod });
}
const strip = (e: Entry | undefined) => {
  const { isNonstandard: _, desc: __, shortDesc: ___, ...rest } = e ?? {};
  return canonical(rest);
};
for (const { reg, commit, mod } of archives) {
  const i = patches.findLastIndex((p) => p.regulations.includes(reg));
  if (i < 0) continue;
  const chain = await modChain(commit, mod);
  const archived = (await tablesAt(commit, chain)).tables;
  for (const name of ['abilities', 'moves', 'items'] as const) {
    const spec = TABLES.find((t) => t.name === name)!;
    const overridden = Object.keys((await optionalTable(commit, `data/mods/${mod}/${spec.mod}`, spec.exportName)) ?? {});
    const disagree = overridden.filter((id) => strip(archived[name][id]) !== strip(perPatch[i]![name][id]));
    if (disagree.length) {
      warn(
        `${mod} @ ${short(commit)} overrides ${overridden.length} ${name}; ${disagree.length} differ from ` +
          `patch ${patches[i]!.id} as reconstructed: ${disagree.join(' ')}`,
      );
    }
  }
}

const previousCommit = onDiskJson<{ commit: string }>('manifest.json')?.commit ?? null;
const patchOf = new Map(patches.flatMap((p) => p.commits.map((sha) => [sha, p.id] as const)));
const upstream: Upstream = previousCommit
  ? await upstreamChanges(previousCommit, synced, current.tables, patchOf)
  : { commits: [], unattributed: {}, complete: true };

// ----------------------------------------------------------------- write

writeTree(OUT_DIR, files);
if (reportDir) {
  const report: Report = {
    repository: REPO,
    previousCommit,
    commit: synced,
    changedFiles: changedFiles(before, new Map(files.map((f) => [f.path, f.content]))),
    upstream,
  };
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(path.join(reportDir, 'report.json'), json(report));
  writeFileSync(path.join(reportDir, 'report.md'), reportMarkdown(report));
}
console.log(`Wrote ${files.length} files to data/ (${apiCalls} GitHub API calls${TOKEN ? '' : ', unauthenticated'})`);
