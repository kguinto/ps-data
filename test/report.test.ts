import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { changedFiles, describeUpstream, reportMarkdown, type Report } from '../src/report.ts';

const fix = { sha: 'f'.repeat(40), title: 'Fix a move', changes: { moves: ['tackle'] } };
const patch = { sha: 'a'.repeat(40), title: 'New patch', changes: { moves: ['tackle', 'surf'], items: ['leftovers'] } };

const patchOf = new Map([[patch.sha, '2026.12.2']]);

describe('describeUpstream', () => {
  it('tells patches from fixes and counts the changed entries', () => {
    const upstream = describeUpstream({ moves: ['tackle', 'surf'], items: ['leftovers'] }, [fix, patch], patchOf, true);
    assert.deepEqual(upstream, {
      commits: [
        { sha: fix.sha, title: fix.title, patch: null, counts: { moves: 1 } },
        { sha: patch.sha, title: patch.title, patch: '2026.12.2', counts: { moves: 2, items: 1 } },
      ],
      unattributed: {},
      complete: true,
    });
  });
  it('reports entries that no commit accounts for', () => {
    const upstream = describeUpstream({ moves: ['surf', 'splash'], natures: ['bold'] }, [patch], patchOf, true);
    assert.deepEqual(upstream.unattributed, { moves: ['splash'], natures: ['bold'] });
  });
  it('leaves out commits that changed no table', () => {
    const upstream = describeUpstream({ moves: ['tackle'] }, [fix, { ...patch, changes: {} }], patchOf, true);
    assert.deepEqual(upstream.commits.map((c) => c.sha), [fix.sha]);
  });
});

describe('changedFiles', () => {
  const tree = (commit: string, over: Record<string, string> = {}) =>
    new Map(Object.entries({
      'manifest.json': JSON.stringify({ commit, repository: 'r', handlers: { paths: ['p'], commits: [commit, 'x'] } }),
      'regulations/M-A.json': JSON.stringify({ source: { commit, paths: ['p'] }, versions: [1] }),
      'moves/tackle.json': '{"id":"tackle"}',
      ...over,
    }));

  it('ignores the synced commit everywhere it is written', () => {
    assert.deepEqual(changedFiles(tree('old'), tree('new')), []);
  });
  it('reports every other change to those files', () => {
    const after = tree('new', {
      'manifest.json': JSON.stringify({ commit: 'new', repository: 's', handlers: { paths: ['p'], commits: ['new', 'x'] } }),
      'regulations/M-A.json': JSON.stringify({ source: { commit: 'new', paths: ['p'] }, versions: [2] }),
    });
    assert.deepEqual(changedFiles(tree('old'), after), ['manifest.json', 'regulations/M-A.json']);
  });
  it('reports added, removed and changed files', () => {
    const before = tree('old', { 'moves/gone.json': '{}' });
    const after = tree('new', { 'moves/tackle.json': '{"id":"tackle","bp":40}', 'moves/new.json': '{}' });
    assert.deepEqual(changedFiles(before, after), ['moves/gone.json', 'moves/new.json', 'moves/tackle.json']);
  });
  it('treats every file as added when there was no data/', () => {
    assert.equal(changedFiles(new Map(), tree('new')).length, 3);
  });
});

describe('reportMarkdown', () => {
  const report: Report = {
    repository: 'smogon/pokemon-showdown',
    previousCommit: 'b'.repeat(40),
    commit: 'c'.repeat(40),
    changedFiles: [],
    upstream: describeUpstream({}, [], patchOf, true),
  };
  it('says so when nothing changed', () => {
    const md = reportMarkdown(report);
    assert.match(md, /None, apart from the synced commit/);
    assert.doesNotMatch(md, /### Patch|fixes|Not traced|missing/);
  });
  it('lists patches and fixes apart, and quotes upstream titles as code', () => {
    const commit = { ...fix, title: 'Fix `Tackle` for @someone (#123)' };
    const md = reportMarkdown({
      ...report,
      changedFiles: ['manifest.json', 'moves/surf.json', 'moves/tackle.json'],
      upstream: describeUpstream({ moves: ['tackle', 'splash'] }, [commit, patch], patchOf, false),
    });
    assert.match(md, /- `manifest\.json`\n- `moves\/`: 2\n/);
    assert.match(md, /### Patch 2026\.12\.2\n\n- \[aaaaaaa\]\([^)]+\) `New patch`: 2 moves, 1 items/);
    assert.match(md, /### Showdown fixes, applied to every patch\n\n- \[fffffff\]/);
    assert.ok(md.includes("`Fix 'Tackle' for @someone (#123)`: 1 moves"));
    assert.match(md, /Not traced to a commit: 1 moves/);
    assert.match(md, /commits may be missing/);
  });
});
