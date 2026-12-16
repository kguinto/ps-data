// What a sync tells CI (`pnpm sync --report=<dir>`): which files of data/
// changed, and which upstream commits changed the tables, as a patch or as a
// fix. Pure: sync.ts gathers the input and writes the result.
import { canonical } from './snapshot.ts';

/** Ids that changed, by table. Tables without changes are left out. */
export type Changes = Record<string, string[]>;

/** A commit that changed a table. */
export interface CommitChanges {
  sha: string;
  title: string;
  changes: Changes;
}

/** How the tables changed between the previous synced commit and the new one. */
export interface Upstream {
  /** Commits that changed a table, with the entries changed per table, and the patch each belongs to (null: a fix). */
  commits: { sha: string; title: string; patch: string | null; counts: Record<string, number> }[];
  /** Changed entries that no commit looked at accounts for. */
  unattributed: Changes;
  /** False when GitHub listed only part of the commits or files, so `commits` may be incomplete. */
  complete: boolean;
}

export interface Report {
  repository: string;
  /** The commit data/ was synced at before this run, if there was one. */
  previousCommit: string | null;
  commit: string;
  /** Files under data/ added, removed or changed, the synced commit itself aside. */
  changedFiles: string[];
  upstream: Upstream;
}

/**
 * Sorts the commits that changed a table into patches and fixes, and finds
 * the changes (`total`) that none of them made. `patchOf` maps a patch's
 * commits to its id.
 */
export function describeUpstream(
  total: Changes,
  commits: readonly CommitChanges[],
  patchOf: ReadonlyMap<string, string>,
  complete: boolean,
): Upstream {
  const unattributed: Changes = {};
  for (const [table, ids] of Object.entries(total)) {
    const explained = new Set(commits.flatMap((c) => c.changes[table] ?? []));
    const rest = ids.filter((id) => !explained.has(id));
    if (rest.length) unattributed[table] = rest;
  }
  return {
    commits: commits
      .filter((c) => Object.keys(c.changes).length)
      .map(({ sha, title, changes }) => ({
        sha,
        title,
        patch: patchOf.get(sha) ?? null,
        counts: Object.fromEntries(Object.entries(changes).map(([table, ids]) => [table, ids.length])),
      })),
    unattributed,
    complete,
  };
}

/** "15 moves, 1 abilities". */
export const formatCounts = (counts: Record<string, number>): string =>
  Object.entries(counts).map(([table, n]) => `${n} ${table}`).join(', ');

/** A file's content without the synced commit, which changes on every sync. */
function withoutSyncedCommit(file: string, content: string): string {
  if (file === 'manifest.json') {
    const { commit: _, handlers, ...rest } = JSON.parse(content);
    // The other commits here come from the patches, which patches.json lists.
    const { commits: __, ...handlersRest } = handlers ?? {};
    return canonical({ ...rest, handlers: handlersRest });
  }
  if (file.startsWith('regulations/')) {
    const { source, ...rest } = JSON.parse(content);
    const { commit: _, ...sourceRest } = source ?? {};
    return canonical({ ...rest, source: sourceRest });
  }
  return content;
}

/** Paths added, removed or changed between two versions of data/, ignoring the synced commit. Sorted. */
export function changedFiles(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((file) => {
      const [a, b] = [before.get(file), after.get(file)];
      if (a === b) return false;
      return a === undefined || b === undefined || withoutSyncedCommit(file, a) !== withoutSyncedCommit(file, b);
    })
    .sort();
}

/** Upstream text as inline code, so "#123" and "@name" in it don't link or notify from a PR. */
const code = (text: string) => `\`${text.replaceAll('`', "'")}\``;

/** The report as Markdown, for a PR body or a job summary. */
export function reportMarkdown(report: Report): string {
  const { repository, previousCommit, commit, changedFiles: files, upstream } = report;
  const link = (sha: string) => `[${sha.slice(0, 7)}](https://github.com/${repository}/commit/${sha})`;
  const lines = [
    `Synced ${repository} at ${link(commit)}${previousCommit && previousCommit !== commit ? ` (was ${link(previousCommit)})` : ''}.`,
    '',
    '### Changed files',
    '',
  ];
  if (files.length) {
    const perDir = new Map<string, number>();
    for (const file of files) {
      const dir = file.includes('/') ? `${file.split('/')[0]}/` : file;
      perDir.set(dir, (perDir.get(dir) ?? 0) + 1);
    }
    for (const [dir, n] of perDir) lines.push(dir.endsWith('/') ? `- \`${dir}\`: ${n}` : `- \`${dir}\``);
  } else {
    lines.push('None, apart from the synced commit.');
  }

  const section = (heading: string, commits: Upstream['commits']) => {
    if (!commits.length) return;
    lines.push('', `### ${heading}`, '');
    for (const c of commits) lines.push(`- ${link(c.sha)} ${code(c.title)}: ${formatCounts(c.counts)}`);
  };
  for (const id of new Set(upstream.commits.map((c) => c.patch))) {
    if (id !== null) section(`Patch ${id}`, upstream.commits.filter((c) => c.patch === id));
  }
  section('Showdown fixes, applied to every patch', upstream.commits.filter((c) => c.patch === null));
  const unattributed = Object.entries(upstream.unattributed);
  if (unattributed.length) {
    const counts = Object.fromEntries(unattributed.map(([table, ids]) => [table, ids.length]));
    lines.push('', `Not traced to a commit: ${formatCounts(counts)}.`);
  }
  if (!upstream.complete) lines.push('', 'GitHub listed only part of the changes, so commits may be missing here.');
  return `${lines.join('\n')}\n`;
}
