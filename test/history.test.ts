import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildPatches,
  calver,
  changedIds,
  comparePatchIds,
  includedPatches,
  pick,
  prune,
  reconstruct,
  regulationsByPatch,
  revertChanges,
  statedVersion,
  toRange,
  versionTable,
  type CommitMeta,
  type PruneTables,
} from '../src/history.ts';
import type { Format, Table } from '../src/snapshot.ts';

describe('calver', () => {
  it('drops leading zeros', () => assert.equal(calver(new Date('2026-06-07T12:00:00Z')), '2026.6.7'));
  it('uses UTC near midnight', () => {
    assert.equal(calver(new Date('2026-12-01T23:59:59Z')), '2026.12.1');
    assert.equal(calver(new Date('2026-12-02T00:30:00+02:00')), '2026.12.1');
  });
});

describe('comparePatchIds', () => {
  it('orders numerically, not as strings', () => {
    assert.ok(comparePatchIds('2026.9.9', '2026.12.2') < 0);
    assert.ok(comparePatchIds('2026.12.2', '2026.9.9') > 0);
    assert.ok(comparePatchIds('2026.6.17', '2026.6.9') > 0);
    assert.ok(comparePatchIds('2026.12.31', '2027.1.1') < 0);
    assert.equal(comparePatchIds('2026.6.17', '2026.6.17'), 0);
  });
  it('sorts a list oldest first', () =>
    assert.deepEqual(['2026.12.2', '2026.4.11', '2026.9.9', '2026.6.17'].sort(comparePatchIds), [
      '2026.4.11',
      '2026.6.17',
      '2026.9.9',
      '2026.12.2',
    ]));
});

describe('statedVersion', () => {
  it('is null when no message states one', () => assert.equal(statedVersion(['Add Champions Regulation M-C']), null));
  it('reads v1.3.0 and 1.1.0', () => {
    assert.equal(statedVersion(['Implement Champions v1.3.0 data', 'December 2026 balance changes']), '1.3.0');
    assert.equal(statedVersion(['Champions: Implement 1.1.0 changes (#12114)']), '1.1.0');
  });
  it('throws on conflicting versions', () =>
    assert.throws(() => statedVersion(['v1.3.0 data', '1.3.1 hotfix']), /different versions: 1\.3\.0, 1\.3\.1/));
});

describe('toRange', () => {
  const all = ['2026.4.11', '2026.6.17', '2026.9.9', '2026.12.2'];
  it('is * for every patch', () => assert.equal(toRange(all, all), '*'));
  it('is * for the only patch', () => assert.equal(toRange(['2026.4.11'], ['2026.4.11']), '*'));
  it('bounds the oldest run by the next patch', () => assert.equal(toRange(all.slice(0, 3), all), '<2026.12.2'));
  it('leaves the newest run open', () => assert.equal(toRange(all.slice(2), all), '>=2026.9.9'));
  it('bounds a middle run on both sides', () => assert.equal(toRange(['2026.6.17'], all), '>=2026.6.17 <2026.9.9'));
  it('joins several runs with ||', () =>
    assert.equal(toRange(['2026.4.11', '2026.9.9'], all), '<2026.6.17 || >=2026.9.9 <2026.12.2'));
  it('rejects an empty set and unknown patches', () => {
    assert.throws(() => toRange([], all), /at least one/);
    assert.throws(() => toRange(['2027.1.1'], all), /Unknown patch/);
  });
});

describe('revertChanges', () => {
  const before = {
    rockslide: { accuracy: 90, secondary: { chance: 30 }, desc: '30%' },
    removed: { name: 'Removed' },
    feint: { pp: 10 },
  };
  const after = {
    rockslide: { accuracy: 95, secondary: { chance: 20 }, desc: '20%', flags: { a: 1 } },
    added: { name: 'Added' },
    feint: { pp: 10 },
  };
  // The newer patch, after a later Showdown fix to Rock Slide's type and Feint's PP.
  const newer = {
    rockslide: { accuracy: 95, secondary: { chance: 20 }, desc: '20%', flags: { a: 1 }, type: 'Rock' },
    added: { name: 'Added' },
    feint: { pp: 5 },
  };
  const { table, changed } = revertChanges(newer, before, after);

  it('removes an entry the patch added', () => assert.equal('added' in table, false));
  it('restores an entry the patch deleted', () => assert.deepEqual(table.removed, { name: 'Removed' }));
  it('reverts changed fields and deletes added ones, keeping later fixes', () =>
    assert.deepEqual(table.rockslide, { accuracy: 90, secondary: { chance: 30 }, desc: '30%', type: 'Rock' }));
  it('keeps a fix to an entry the patch did not touch', () => assert.deepEqual(table.feint, { pp: 5 }));
  it('lists what the patch changed', () => assert.deepEqual(changed.sort(), ['added', 'removed', 'rockslide']));
  it('does not mutate its input', () => assert.equal(newer.rockslide.accuracy, 95));
});

describe('changedIds', () => {
  it('lists added, removed and changed ids, ignoring key order', () => {
    assert.deepEqual(
      changedIds(
        { same: { a: 1, b: { c: 2, d: 3 } }, changed: { a: 1 }, removed: {} },
        { same: { b: { d: 3, c: 2 }, a: 1 }, changed: { a: 2 }, added: {} },
      ).sort(),
      ['added', 'changed', 'removed'],
    );
  });
  it('is empty for equal tables', () => assert.deepEqual(changedIds({ a: { x: [1, 2] } }, { a: { x: [1, 2] } }), []));
});

describe('versionTable', () => {
  const all = ['p1', 'p2', 'p3'];
  it('groups equal non-adjacent patches and takes text from the newest', () => {
    const out = versionTable(
      [
        ['p1', { a: { bp: 1, shortDesc: 'old', isNonstandard: 'Past' } }],
        ['p2', { a: { bp: 2, shortDesc: 'two' } }],
        ['p3', { a: { bp: 1, shortDesc: 'new' }, b: { bp: 9 } }],
      ],
      all,
    );
    assert.deepEqual(out, {
      a: [
        { patches: '<p2 || >=p3', bp: 1, shortDesc: 'new' },
        { patches: '>=p2 <p3', bp: 2, shortDesc: 'two' },
      ],
      b: [{ patches: '>=p3', bp: 9 }],
    });
  });

  it('does not split on text alone', () => {
    const out = versionTable([
      ['p1', { a: { bp: 1, desc: 'x' } }],
      ['p2', { a: { bp: 1, desc: 'y' } }],
    ]);
    assert.deepEqual(out.a, [{ patches: '*', bp: 1, desc: 'y' }]);
  });
});

describe('versioning a regulation whitelist', () => {
  const all = ['p1', 'p2', 'p3'];
  const list = (species: string[]) => ({ format: { name: 'X', mod: 'champions' }, species, abilities: [], items: [], moves: [] });
  it('gives one version when legality never changed', () => {
    const out = versionTable([['p2', { r: list(['a']) }], ['p3', { r: list(['a']) }]], all);
    assert.deepEqual(out.r!.map((v) => v.patches), ['>=p2']);
  });
  it('gives adjacent versions when it changed', () => {
    const out = versionTable([['p2', { r: list(['a']) }], ['p3', { r: list(['a', 'b']) }]], all);
    assert.deepEqual(out.r!.map((v) => v.patches), ['>=p2 <p3', '>=p3']);
  });
});

describe('prune', () => {
  const patch = (over: Partial<PruneTables> = {}): PruneTables => ({
    pokedex: {
      venusaur: { name: 'Venusaur', abilities: { 0: 'Overgrow' }, otherFormes: ['Venusaur-Mega', 'Venusaur-Gmax'] },
      venusaurmega: { name: 'Venusaur-Mega', baseSpecies: 'Venusaur', abilities: { 0: 'Thick Fat' } },
      venusaurgmax: { name: 'Venusaur-Gmax', baseSpecies: 'Venusaur', changesFrom: 'Venusaur', abilities: { 0: 'Overgrow' } },
      mew: { name: 'Mew', abilities: { 0: 'Synchronize' } },
      ...over.pokedex,
    },
    abilities: { overgrow: {}, thickfat: {}, synchronize: {}, ...over.abilities },
    items: { venusaurite: { megaStone: { Venusaur: 'Venusaur-Mega' } }, leftovers: {}, ...over.items },
    moves: { tackle: {}, struggle: { isNonstandard: 'Unobtainable' }, hail: { isNonstandard: 'Past' }, ...over.moves },
    learnsets: { venusaur: ['tackle'], ...over.learnsets },
  });
  const legality: Table = {
    venusaur: { tier: 'OU' },
    venusaurmega: { tier: 'OU' },
    venusaurgmax: { tier: 'Illegal', isNonstandard: 'Gigantamax' },
    mew: { tier: 'Illegal', isNonstandard: 'Past' },
  };
  const roots = { species: ['venusaur'], abilities: ['overgrow'], items: ['venusaurite'] };

  it('keeps roots, their family, abilities and mega stones; drops nonstandard family members', () => {
    const kept = prune([patch()], [roots], [legality]);
    assert.deepEqual([...kept.species].sort(), ['venusaur', 'venusaurmega']);
    assert.deepEqual([...kept.abilities].sort(), ['overgrow', 'thickfat']);
    assert.deepEqual([...kept.items], ['venusaurite']);
  });

  it('keeps a forme through its family alone', () => {
    const kept = prune([patch()], [{ species: ['venusaur'], abilities: [], items: [] }], [legality]);
    assert.deepEqual([...kept.species].sort(), ['venusaur', 'venusaurmega']);
    assert.deepEqual([...kept.items], []);
  });

  it('keeps a forme through its item even when not a root', () => {
    const kept = prune([patch()], [{ species: [], abilities: [], items: ['venusaurite'] }], [legality]);
    assert.deepEqual([...kept.species].sort(), ['venusaur', 'venusaurmega']);
  });

  it("keeps an ability that only an old patch's version has", () => {
    const old = patch({ pokedex: { venusaurmega: { name: 'Venusaur-Mega', baseSpecies: 'Venusaur', abilities: { 0: 'Synchronize' } } } });
    const kept = prune([old, patch()], [roots], [legality, legality]);
    assert.ok(kept.abilities.has('synchronize'));
    assert.ok(kept.abilities.has('thickfat'));
  });

  it('keeps moves standard in any patch, plus Struggle', () => {
    const old = patch({ moves: { hail: {} } });
    assert.deepEqual([...prune([patch()], [roots], [legality]).moves].sort(), ['struggle', 'tackle']);
    assert.deepEqual([...prune([old, patch()], [roots], [legality, legality]).moves].sort(), ['hail', 'struggle', 'tackle']);
  });

  it('keeps a nonstandard base species of a kept forme', () => {
    const kept = prune([patch()], [{ species: ['venusaurmega'], abilities: [], items: [] }], [
      { ...legality, venusaur: { tier: 'Illegal', isNonstandard: 'Past' } },
    ]);
    assert.ok(kept.species.has('venusaur'));
  });

  it('throws on a dangling reference', () => {
    const noAbility = patch({ pokedex: { venusaur: { name: 'Venusaur', abilities: { 0: 'Chlorophyll' } } } });
    assert.throws(() => prune([noAbility], [roots], [legality]), /abilities "chlorophyll" is referenced but not/);
    const noMega = patch({ items: { venusaurite: { megaStone: { Venusaur: 'Venusaur-Mega-Z' } } } });
    assert.throws(() => prune([noMega], [roots], [legality]), /"venusaurmegaz" is referenced but not/);
  });
});

describe('pick', () => {
  it('keeps only the given ids', () =>
    assert.deepEqual(pick({ a: 1, b: 2, c: 3 }, new Set(['a', 'c', 'missing'])), { a: 1, c: 3 }));
});

describe('buildPatches', () => {
  const commit = (sha: string, date: string, message: string, files: string[] = [], parent = `${sha}~`): CommitMeta => ({
    sha,
    message,
    date,
    parent,
    files,
  });
  const meta = new Map(
    [
      commit('a1', '2026-04-11T02:29:01Z', 'Implement Champions (#11910)', ['data/moves.ts']),
      commit('b1', '2026-06-17T23:10:22Z', 'Champions: Implement 1.1.0 changes (#12114)\n\nBody'),
      commit('c1', '2026-12-02T10:00:00Z', 'Implement Champions v1.3.0 data', ['b.ts', 'a.ts'], 'b9'),
      commit('c2', '2026-12-02T18:00:00Z', 'December 2026 balance changes', ['a.ts', 'c.ts']),
    ].map((c) => [c.sha, c]),
  );

  it('builds ids, versions, titles, files and commit bounds', () => {
    assert.deepEqual(buildPatches([['a1'], ['b1'], ['c1', 'c2']], meta, 'head'), [
      {
        id: '2026.4.11',
        version: null,
        commits: ['a1'],
        title: 'Implement Champions (#11910)',
        files: ['data/moves.ts'],
        before: 'a1~',
        after: 'a1',
        end: 'b1~',
        regulations: [],
      },
      {
        id: '2026.6.17',
        version: '1.1.0',
        commits: ['b1'],
        title: 'Champions: Implement 1.1.0 changes (#12114)',
        files: [],
        before: 'b1~',
        after: 'b1',
        end: 'b9',
        regulations: [],
      },
      {
        id: '2026.12.2',
        version: '1.3.0',
        commits: ['c1', 'c2'],
        title: 'Implement Champions v1.3.0 data',
        files: ['a.ts', 'b.ts', 'c.ts'],
        before: 'b9',
        after: 'c2',
        end: 'head',
        regulations: [],
      },
    ]);
  });

  it('throws when two patches start on the same UTC day', () => {
    assert.throws(() => buildPatches([['c1'], ['c2']], meta, 'head'), /Two patches start on 2026\.12\.2/);
  });

  it('throws when patches are out of order', () => {
    assert.throws(() => buildPatches([['b1'], ['a1']], meta, 'head'), /out of order: 2026\.6\.17 is listed before 2026\.4\.11/);
  });

  it('throws on a missing commit, a root commit, or an empty patch', () => {
    assert.throws(() => buildPatches([['zz']], meta, 'head'), /No metadata for commit zz/);
    const root = new Map([['r', { ...commit('r', '2026-01-01T00:00:00Z', 'init'), parent: undefined }]]);
    assert.throws(() => buildPatches([['r']], root, 'head'), /has no parent/);
    assert.throws(() => buildPatches([[]], meta, 'head'), /at least one commit/);
  });
});

describe('includedPatches', () => {
  const patches = [['a1'], ['b1'], ['c1', 'c2']];
  const inside = { status: 'behind' as const, notInSynced: [] };

  it('counts every patch when the synced commit contains them all', () => {
    assert.equal(includedPatches(patches, [inside, inside, { status: 'identical', notInSynced: [] }]), 3);
  });

  it('stops at the first patch the synced commit lacks', () => {
    assert.equal(
      includedPatches(patches, [inside, { status: 'ahead', notInSynced: ['b1'] }, { status: 'ahead', notInSynced: ['b1', 'c1', 'c2'] }]),
      1,
    );
  });

  it('throws between the commits of one patch', () => {
    assert.throws(
      () => includedPatches(patches, [inside, inside, { status: 'ahead', notInSynced: ['c2'] }]),
      /only part of a patch: c1 but not c2/,
    );
  });

  it('throws before the first patch', () => {
    const outside = (shas: string[]) => ({ status: 'ahead' as const, notInSynced: shas });
    assert.throws(
      () => includedPatches(patches, [outside(['a1']), outside(['a1', 'b1']), outside(['a1', 'b1', 'c1', 'c2'])]),
      /predates the first patch/,
    );
  });

  it('throws when a later patch is in but an earlier one is not', () => {
    assert.throws(
      () => includedPatches(patches, [inside, { status: 'diverged', notInSynced: ['b1'] }, inside]),
      /Patch 3 is in the synced commit but patch 2 isn't/,
    );
  });

  it('needs one result per patch', () => {
    assert.throws(() => includedPatches(patches, [inside]), /One containment result is needed per patch/);
  });
});

describe('regulationsByPatch', () => {
  const format = (reg: string, mod: string): [string, Format] => [reg, { name: `[Gen 9 Champions] VGC 2026 Reg ${reg}`, mod }];
  const atEnd = [
    new Map([format('M-A', 'champions')]),
    new Map([format('M-A', 'championsregma'), format('M-B', 'champions')]),
    new Map([format('M-D', 'champions'), format('M-B', 'championsregmb'), format('M-C', 'champions')]),
  ];

  it('keeps the formats on the root mod per patch, sorted, and lists them all', () => {
    const { formats, regulations } = regulationsByPatch(atEnd, 'champions');
    assert.deepEqual(formats.map((f) => [...f.keys()]), [['M-A'], ['M-B'], ['M-C', 'M-D']]);
    assert.equal(formats[2]!.get('M-C')!.mod, 'champions');
    assert.deepEqual(regulations, ['M-A', 'M-B', 'M-C', 'M-D']);
  });

  it('accepts regulations on disk that some patch has', () => {
    assert.doesNotThrow(() => regulationsByPatch(atEnd, 'champions', ['M-A', 'M-D']));
  });

  it('throws on a regulation on disk that no patch runs on the root mod', () => {
    assert.throws(
      () => regulationsByPatch(atEnd.slice(1), 'champions', ['M-A', 'M-B']),
      /data\/regulations\/M-A\.json: no patch up to the synced commit runs it on champions/,
    );
  });
});

describe('reconstruct', () => {
  // Three patches. p2 changed Rock Slide; p3 added Roost to Beedrill and
  // changed Rock Slide again. A later fix (in every patch) gave Tackle a type.
  const newest = {
    moves: { rockslide: { acc: 95 }, tackle: { bp: 40, type: 'Normal' } },
    learnsets: { beedrill: { roost: true, tackle: true } },
  };
  const ranges = [
    undefined,
    {
      before: { moves: { rockslide: { acc: 80 }, tackle: { bp: 40 } }, learnsets: { beedrill: { tackle: true } } },
      after: { moves: { rockslide: { acc: 90 }, tackle: { bp: 40 } }, learnsets: { beedrill: { tackle: true } } },
    },
    {
      before: { moves: { rockslide: { acc: 90 }, tackle: { bp: 40 } }, learnsets: { beedrill: { tackle: true } } },
      after: { moves: { rockslide: { acc: 95 }, tackle: { bp: 40 } }, learnsets: { beedrill: { roost: true, tackle: true } } },
    },
  ];
  const { perPatch, changedBy } = reconstruct(newest, ranges);

  it('reverts each patch in turn, oldest first, keeping later fixes', () => {
    assert.deepEqual(perPatch, [
      { moves: { rockslide: { acc: 80 }, tackle: { bp: 40, type: 'Normal' } }, learnsets: { beedrill: { tackle: true } } },
      { moves: { rockslide: { acc: 90 }, tackle: { bp: 40, type: 'Normal' } }, learnsets: { beedrill: { tackle: true } } },
      newest,
    ]);
  });

  it('records what each patch changed, nothing for the oldest', () => {
    assert.deepEqual(changedBy, [
      { moves: [], learnsets: [] },
      { moves: ['rockslide'], learnsets: [] },
      { moves: ['rockslide'], learnsets: ['beedrill'] },
    ]);
  });

  it('gives a single patch its newest tables', () => {
    assert.deepEqual(reconstruct(newest, [undefined]).perPatch, [newest]);
  });

  it('throws when a patch has no before/after tables', () => {
    assert.throws(() => reconstruct(newest, [undefined, undefined]), /Patch 2 has no before\/after tables/);
  });
});
