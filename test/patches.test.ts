import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CommitMeta } from '../src/history.ts';
import {
  droppedPatches,
  groupPatches,
  regulationCommits,
  regulationNames,
  titleSuggestsPatch,
  touchesChampionsTable,
  unmatchedOverrides,
} from '../src/patches.ts';

const vgc = (reg: string) => `\t{\n\t\tname: "[Gen 9 Champions] VGC 2026 Reg ${reg}",\n\t\tmod: 'champions',\n\t},\n`;

describe('regulationNames', () => {
  it('reads VGC regulations, Bo3 twins included, and nothing else', () => {
    const source =
      vgc('M-C') + vgc('M-C (Bo3)') + vgc('M-D') +
      `\t\tname: "[Gen 9 Champions] OU",\n\t\t// name: "[Gen 9 Champions] VGC 2026 Reg M-Z",\n\t\tname: "[Gen 9] VGC 2025 Reg I",\n`;
    assert.deepEqual([...regulationNames(source)], ['M-C', 'M-D']);
  });
});

describe('regulationCommits', () => {
  it('finds the first commit to name each regulation, not a later return', () => {
    const history = [
      { sha: 'a', source: vgc('M-A') },
      { sha: 'b', source: vgc('M-A') },
      { sha: 'c', source: vgc('M-B') },
      { sha: 'd', source: vgc('M-A') + vgc('M-B') },
    ];
    assert.deepEqual([...regulationCommits(history)], ['a', 'c']);
  });
});

describe('titleSuggestsPatch', () => {
  it('accepts a game version or "balance changes" in the title', () => {
    for (const title of [
      'Champions: Implement 1.1.0 changes (#12114)',
      'Implement Champions v1.3.0 data',
      'Champions: Implement December 2026 balance changes (#12475)',
    ]) assert.equal(titleSuggestsPatch(title), true, title);
  });
  it('ignores other titles, and the body', () => {
    for (const message of [
      'Champions: Fix Male Meowstic learnset',
      'Random Battles: November 2026 balance patch (#12500)',
      'Fix a move\n\nBroken since the 1.1.0 balance changes',
    ]) assert.equal(titleSuggestsPatch(message), false, message);
  });
});

describe('touchesChampionsTable', () => {
  it('needs a table file of the champions mod itself', () => {
    assert.equal(touchesChampionsTable(['data/mods/champions/moves.ts']), true);
    assert.equal(touchesChampionsTable(['package.json', 'data/moves.ts']), false);
    assert.equal(touchesChampionsTable(['data/mods/champions/scripts.ts']), false);
    assert.equal(touchesChampionsTable(['data/random-battles/champions/teams.ts']), false);
  });
});

describe('groupPatches', () => {
  const commit = (sha: string, date: string, message = sha): CommitMeta => ({ sha, date, message, parent: 'p', files: [] });

  it('joins commits within three days of the first', () => {
    assert.deepEqual(
      groupPatches([
        commit('a', '2026-06-17T23:00:00Z'),
        commit('b', '2026-12-02T07:59:00Z', 'v1.3.0 data'),
        commit('c', '2026-12-05T07:59:00Z', 'balance changes'),
        commit('d', '2026-12-05T08:00:00Z', 'more balance changes'),
      ]),
      [['a'], ['b', 'c'], ['d']],
    );
  });
  it('separates commits that state different versions', () => {
    const commits = [
      commit('a', '2026-12-02T00:00:00Z'),
      commit('b', '2026-12-03T00:00:00Z', 'v1.3.0'),
      commit('c', '2026-12-04T00:00:00Z', 'v1.3.1'),
    ];
    assert.deepEqual(groupPatches(commits), [['a', 'b'], ['c']]);
  });
  it('keeps a commit without a version in the earlier patch when the next states another version', () => {
    const commits = [
      commit('a', '2026-12-02T00:00:00Z', 'v1.3.0'),
      commit('b', '2026-12-03T00:00:00Z', 'balance changes'),
      commit('c', '2026-12-04T00:00:00Z', 'v1.3.1'),
    ];
    assert.deepEqual(groupPatches(commits), [['a', 'b'], ['c']]);
  });
  it('gives nothing for nothing', () => {
    assert.deepEqual(groupPatches([]), []);
  });
});

describe('unmatchedOverrides', () => {
  const [a, b] = ['a'.repeat(40), 'b'.repeat(40)];
  it('returns the overrides that are not in the history', () => {
    assert.deepEqual(unmatchedOverrides({ [a]: 'fix', [b]: 'patch' }, new Set([a])), [b]);
    assert.deepEqual(unmatchedOverrides({}, new Set([a])), []);
  });
  it('throws on anything but a full SHA', () => {
    assert.throws(() => unmatchedOverrides({ '53e05fe': 'fix' }, new Set([a])), /full commit SHAs, not 53e05fe/);
    assert.throws(() => unmatchedOverrides({ [a.toUpperCase()]: 'fix' }, new Set([a])), /full commit SHAs/);
  });
});

describe('droppedPatches', () => {
  const onDisk = [{ id: '1', commits: ['a'] }, { id: '2', commits: ['b', 'c'] }];
  it('finds patches missing in whole or in part', () => {
    assert.deepEqual(droppedPatches(onDisk, [['a'], ['b', 'c'], ['d']]), []);
    assert.deepEqual(droppedPatches(onDisk, [['a'], ['b']]).map((p) => p.id), ['2']);
    assert.deepEqual(droppedPatches(onDisk, [['a']]).map((p) => p.id), ['2']);
  });
  it('finds a patch whose id disappears because it merged into the one before', () => {
    assert.deepEqual(droppedPatches(onDisk, [['a', 'b', 'c']]).map((p) => p.id), ['2']);
  });
});
