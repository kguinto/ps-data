// Which upstream commits make up the game patches, decided by fixed rules on
// values sync.ts has already fetched. Pure.
import { commitTitle, statedVersion, type CommitMeta } from './history.ts';
import { TABLES, ROOT_MOD } from './sources.ts';

const REGULATION = /^\s*name: (["'])\[Gen \d+ Champions\] VGC \d{4} Reg ([A-Z]+-[A-Z]+)\1/gm;

/**
 * The regulations config/formats.ts names ("M-D"). Reads the text instead of
 * evaluating it, so one broken commit in the history doesn't stop the sync.
 */
export function regulationNames(source: string): Set<string> {
  return new Set([...source.matchAll(REGULATION)].map((m) => m[2]!));
}

/**
 * The commits that name a regulation for the first time, from formats.ts at
 * each commit, oldest first. The history must start before the first
 * regulation was added: any the oldest commit already has are credited to it.
 */
export function regulationCommits(history: readonly { sha: string; source: string }[]): Set<string> {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const { sha, source } of history) {
    for (const reg of regulationNames(source)) {
      if (!seen.has(reg)) out.add(sha);
      seen.add(reg);
    }
  }
  return out;
}

/** Whether a commit's title reads like a game patch: it states a version or says "balance changes". */
export function titleSuggestsPatch(message: string): boolean {
  const title = commitTitle(message);
  return statedVersion([title]) !== null || /\bbalance changes\b/i.test(title);
}

/** Whether any of `files` is the Champions mod's copy of a table. */
export function touchesChampionsTable(files: readonly string[]): boolean {
  const own = new Set(TABLES.map(({ mod }) => `data/mods/${ROOT_MOD}/${mod}`));
  return files.some((f) => own.has(f));
}

const WINDOW_DAYS = 3;

/**
 * Groups patch commits, oldest first, into patches. A commit joins the patch
 * before it if it is at most three days younger than that patch's first
 * commit, unless the two state different game versions.
 */
export function groupPatches(commits: readonly CommitMeta[]): string[][] {
  const groups: { start: number; version: string | null; shas: string[] }[] = [];
  for (const { sha, date, message } of commits) {
    const time = Date.parse(date);
    const version = statedVersion([message]);
    const last = groups.at(-1);
    if (
      last &&
      time - last.start <= WINDOW_DAYS * 86_400_000 &&
      (version === null || last.version === null || version === last.version)
    ) {
      last.shas.push(sha);
      last.version ??= version;
    } else {
      groups.push({ start: time, version, shas: [sha] });
    }
  }
  return groups.map((g) => g.shas);
}

/**
 * Checks the corrections to the rules. Throws on a key that isn't a full
 * commit SHA, which would never match. Returns those not in `history`:
 * expected when syncing an older commit, otherwise a mistake.
 */
export function unmatchedOverrides(overrides: Readonly<Record<string, unknown>>, history: ReadonlySet<string>): string[] {
  const shas = Object.keys(overrides);
  const bad = shas.filter((sha) => !/^[0-9a-f]{40}$/.test(sha));
  if (bad.length) throw new Error(`PATCH_OVERRIDES needs full commit SHAs, not ${bad.join(', ')}`);
  return shas.filter((sha) => !history.has(sha));
}

/**
 * Patches data/ has that the new list (commits per patch) would lose: those
 * with a commit that is gone, as in a sync to an older commit, and those now
 * merged into an earlier patch, since a patch's id comes from its first commit.
 */
export function droppedPatches<T extends { commits: readonly string[] }>(
  onDisk: readonly T[],
  patches: readonly (readonly string[])[],
): T[] {
  const known = new Set(patches.flat());
  const first = new Set(patches.map((shas) => shas[0]));
  return onDisk.filter((p) => !first.has(p.commits[0]) || p.commits.some((sha) => !known.has(sha)));
}
