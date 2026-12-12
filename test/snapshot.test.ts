import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyMod,
  buildLearnsets,
  buildLegality,
  buildPokedex,
  capPP,
  evaluate,
  filterTypeChart,
  findRegulations,
  fromLearnsetFlags,
  isLegal,
  learnsetFlags,
  resolveBans,
  whitelist,
  withText,
} from '../src/snapshot.ts';

describe('evaluate', () => {
  it('strips TypeScript and returns the named export', () => {
    const source = `
      import type { MoveDataTable } from '../sim/dex-moves';
      interface Extra { x: number }
      export const Moves: MoveDataTable = {
        tackle: {
          name: 'Tackle',
          basePower: 40 as number,
          onHit(target: any, source: any): boolean { return !!(target && source); },
        },
      };
    `;
    const moves = evaluate(source, 'Moves', 'moves.ts');
    assert.equal(moves.tackle?.basePower, 40);
    assert.equal(typeof moves.tackle?.onHit, 'function');
    assert.deepEqual(JSON.parse(JSON.stringify(moves)), {
      tackle: { name: 'Tackle', basePower: 40 },
    });
  });

  it('rejects a runtime require', () => {
    const source = `import { x } from './lib'; export const Moves = { a: { x } };`;
    assert.throws(() => evaluate(source, 'Moves', 'moves.ts'), /moves\.ts unexpectedly requires "\.\/lib"/);
  });

  it('throws when the export is missing', () => {
    assert.throws(() => evaluate('export const Other = {};', 'Moves', 'moves.ts'), /No `export const Moves`/);
  });
});

describe('applyMod', () => {
  const base = {
    deleted: { name: 'Deleted' },
    inherited: { name: 'Inherited', basePower: 60, pp: 10 },
    replaced: { name: 'Replaced', basePower: 60, pp: 10 },
    untouched: { name: 'Untouched' },
  };
  const merged = applyMod(base, {
    deleted: null,
    inherited: { inherit: true, basePower: 65 },
    replaced: { name: 'Replaced', basePower: 80 },
    added: { name: 'Added' },
  });

  it('deletes null entries', () => assert.equal('deleted' in merged, false));
  it('spreads inherit entries over the base and drops inherit', () =>
    assert.deepEqual(merged.inherited, { name: 'Inherited', basePower: 65, pp: 10 }));
  it('replaces other entries wholesale', () =>
    assert.deepEqual(merged.replaced, { name: 'Replaced', basePower: 80 }));
  it('keeps entries the mod does not mention', () =>
    assert.deepEqual(merged.untouched, { name: 'Untouched' }));
  it('adds new entries', () => assert.deepEqual(merged.added, { name: 'Added' }));
  it('does not mutate the base', () => assert.equal(base.inherited.basePower, 60));

  it('merges an inheriting condition into the base condition', () => {
    const out = applyMod(
      { flashfire: { name: 'Flash Fire', condition: { duration: 0, noCopy: true } } },
      { flashfire: { inherit: true, condition: { inherit: true, duration: 5 } } },
    );
    assert.deepEqual(out.flashfire, { name: 'Flash Fire', condition: { duration: 5, noCopy: true } });
  });

  it('replaces a condition without inherit', () => {
    const out = applyMod(
      { a: { condition: { duration: 0, noCopy: true } } },
      { a: { inherit: true, condition: { duration: 5 } } },
    );
    assert.deepEqual(out.a, { condition: { duration: 5 } });
  });
});

describe('withText', () => {
  it('prefers the champions variant, falling back field by field', () => {
    const out = withText(
      { a: { name: 'A' }, b: { name: 'B' }, c: { name: 'C' } },
      {
        a: { desc: 'base', shortDesc: 'base short', champions: { desc: 'champions' } },
        b: { shortDesc: 'b short' },
      },
    );
    assert.deepEqual(out, {
      a: { name: 'A', desc: 'champions', shortDesc: 'base short' },
      b: { name: 'B', shortDesc: 'b short' },
      c: { name: 'C' },
    });
  });
});

describe('findRegulations', () => {
  const formats = [
    { section: 'S/V Doubles' },
    { name: '[Gen 9 Champions] VGC 2026 Reg M-D', mod: 'champions', ruleset: ['Flat Rules'] },
    { name: '[Gen 9 Champions] VGC 2026 Reg M-D (Bo3)', mod: 'champions', ruleset: ['Flat Rules'] },
    { name: '[Gen 9 Champions] BSS Reg M-D', mod: 'champions' },
    {
      name: '[Gen 9 Champions] VGC 2026 Reg M-C',
      mod: 'champions',
      gameType: 'doubles',
      ruleset: ['Flat Rules'],
      banlist: ['Heatran', 'Choice Band'],
      onValidateSet() {},
    },
    { name: '[Gen 9 Champions] VGC 2026 Reg M-B', mod: 'championsregmb', searchShow: false },
  ];

  it('finds every VGC regulation, several on one mod, skipping Bo3 and BSS', () => {
    const regs = findRegulations(formats);
    assert.deepEqual([...regs.keys()], ['M-D', 'M-C', 'M-B']);
    assert.deepEqual(regs.get('M-C'), {
      name: '[Gen 9 Champions] VGC 2026 Reg M-C',
      mod: 'champions',
      ruleset: ['Flat Rules'],
      banlist: ['Heatran', 'Choice Band'],
    });
    assert.deepEqual(regs.get('M-B'), { name: '[Gen 9 Champions] VGC 2026 Reg M-B', mod: 'championsregmb' });
  });

  it('throws on a duplicate regulation', () => {
    assert.throws(() => findRegulations([...formats, formats[1]]), /Two formats are named/);
  });

  it('throws on rules it cannot express', () => {
    const name = '[Gen 9 Champions] VGC 2026 Reg M-E';
    assert.throws(() => findRegulations([{ name, mod: 'champions', unbanlist: ['X'] }]), /sets unbanlist/);
    assert.throws(
      () => findRegulations([{ name, mod: 'champions', ruleset: ['Flat Rules', '-Heatran'] }]),
      /ban rules inside its ruleset: -Heatran/,
    );
  });
});

describe('resolveBans', () => {
  const pokedex = {
    heatran: { name: 'Heatran', otherFormes: ['Heatran-Mega'] },
    heatranmega: { name: 'Heatran-Mega', baseSpecies: 'Heatran' },
    greninja: { name: 'Greninja', otherFormes: ['Greninja-Bond'] },
    greninjabond: { name: 'Greninja-Bond', baseSpecies: 'Greninja' },
    vivillon: { name: 'Vivillon', cosmeticFormes: ['Vivillon-Fancy'] },
    vivillonfancy: { name: 'Vivillon-Fancy', baseSpecies: 'Vivillon', isCosmeticForme: true },
    flygon: { name: 'Flygon' },
  };
  const tables = {
    pokedex,
    abilities: { moody: {} },
    items: { choiceband: {}, kingsrock: {}, metronome: {} },
    moves: { batonpass: {}, metronome: {} },
  };

  it('bans a whole base species, a single forme, and items by ID', () => {
    assert.deepEqual(
      resolveBans(['Heatran', 'Greninja-Bond', 'Flygon', 'Vivillon', "King's Rock", 'Moody', 'Baton Pass'], tables),
      {
        species: ['flygon', 'greninjabond', 'heatran', 'heatranmega', 'vivillon'],
        abilities: ['moody'],
        items: ['kingsrock'],
        moves: ['batonpass'],
      },
    );
  });

  it('bans only the base forme for "-Base"', () => {
    assert.deepEqual(resolveBans(['Heatran-Base'], tables).species, ['heatran']);
  });

  it('throws on an ambiguous or unknown name', () => {
    assert.throws(() => resolveBans(['Metronome'], tables), /matches more than one of: items, moves/);
    assert.throws(() => resolveBans(['Uber'], tables), /Nothing matches banlist entry "Uber"/);
  });
});

describe('buildLegality', () => {
  it('keeps tier/isNonstandard and marks banned species illegal', () => {
    const out = buildLegality(
      {
        heatran: { tier: 'OU', doublesTier: 'DOU' },
        flygon: { tier: 'RU' },
        mew: { tier: 'Illegal', isNonstandard: 'Past' },
      },
      { heatran: { name: 'Heatran' }, flygon: { name: 'Flygon' }, mew: { name: 'Mew' } },
      ['heatran', 'notintable'],
    );
    assert.deepEqual(out, {
      heatran: { tier: 'OU', banned: true },
      flygon: { tier: 'RU' },
      mew: { tier: 'Illegal', isNonstandard: 'Past' },
    });
    assert.deepEqual(Object.values(out).map(isLegal), [false, true, false]);
  });

  describe('tier inheritance for formes', () => {
    const pokedex = {
      meowstic: { name: 'Meowstic' },
      meowsticf: { name: 'Meowstic-F', baseSpecies: 'Meowstic' },
      palafin: { name: 'Palafin' },
      palafinhero: { name: 'Palafin-Hero', baseSpecies: 'Palafin', battleOnly: 'Palafin' },
      mimikyu: { name: 'Mimikyu' },
      mimikyubusted: { name: 'Mimikyu-Busted', baseSpecies: 'Mimikyu', battleOnly: 'Mimikyu' },
      raticate: { name: 'Raticate' },
      raticatealola: { name: 'Raticate-Alola', baseSpecies: 'Raticate' },
      raticatealolatotem: { name: 'Raticate-Alola-Totem', baseSpecies: 'Raticate' },
      venusaur: { name: 'Venusaur' },
      venusaurmega: { name: 'Venusaur-Mega', baseSpecies: 'Venusaur' },
      pikachu: { name: 'Pikachu' },
      pikachuoriginal: { name: 'Pikachu-Original', baseSpecies: 'Pikachu' },
    };
    const formatsData = {
      meowstic: { tier: 'OU' },
      palafin: { tier: 'OU' },
      mimikyu: { tier: 'UU' },
      raticate: { tier: 'Illegal', isNonstandard: 'Past' },
      raticatealola: { tier: 'RU' },
      raticatealolatotem: { isNonstandard: 'Past' },
      venusaur: { tier: 'UU' },
      venusaurmega: { tier: 'Illegal', isNonstandard: 'Past' },
      pikachu: { tier: 'NU' },
      pikachuoriginal: { isNonstandard: 'Past' },
    };
    const out = buildLegality(formatsData, pokedex);

    it('gives a gender forme its base species tier', () => assert.deepEqual(out.meowsticf, { tier: 'OU' }));
    it('gives a battleOnly forme its battleOnly tier', () => assert.deepEqual(out.palafinhero, { tier: 'OU' }));
    it('gives Mimikyu formes the base tier', () => assert.deepEqual(out.mimikyubusted, { tier: 'UU' }));
    it('gives a Totem the tier of the id without "totem"', () =>
      assert.deepEqual(out.raticatealolatotem, { tier: 'RU', isNonstandard: 'Past' }));
    it('keeps a Mega that has its own tier', () =>
      assert.deepEqual(out.venusaurmega, { tier: 'Illegal', isNonstandard: 'Past' }));
    it('does not inherit isNonstandard, and keeps a nonstandard forme nonstandard', () => {
      assert.deepEqual(out.pikachuoriginal, { tier: 'NU', isNonstandard: 'Past' });
      assert.equal(isLegal(out.pikachuoriginal!), false);
      assert.equal(isLegal(out.meowsticf!), true);
    });
    it('throws when the base species has no formats-data', () => {
      assert.throws(
        () => buildLegality({}, { a: { name: 'A' }, ab: { name: 'A-B', baseSpecies: 'A' } }),
        /A has no formats-data entry/,
      );
    });
  });
});

describe('buildPokedex', () => {
  it('drops cosmetic-forme stubs and adds formeName from the text', () => {
    const out = buildPokedex(
      {
        vivillon: { name: 'Vivillon' },
        vivillonarchipelago: { name: 'Vivillon-Archipelago', isCosmeticForme: true },
        meowsticf: { name: 'Meowstic-F', forme: 'F' },
      },
      { meowsticf: { forme: 'Female' }, vivillon: {} },
    );
    assert.deepEqual(out, {
      vivillon: { name: 'Vivillon' },
      meowsticf: { name: 'Meowstic-F', forme: 'F', formeName: 'Female' },
    });
  });
});

describe('capPP', () => {
  it('caps PP at 20 and leaves lower or missing PP alone', () => {
    assert.deepEqual(capPP({ tackle: { pp: 35 }, slash: { pp: 20 }, wish: { pp: 5 }, struggle: {} }), {
      tackle: { pp: 20 },
      slash: { pp: 20 },
      wish: { pp: 5 },
      struggle: {},
    });
  });
});

describe('filterTypeChart', () => {
  it('keeps only damageTaken keys that are real types', () => {
    const out = filterTypeChart({
      fire: { damageTaken: { Fire: 2, Water: 1, brn: 3 } },
      water: { damageTaken: { Fire: 2, Water: 2, prankster: 3, sandstorm: 3 } },
    });
    assert.deepEqual(out, {
      fire: { damageTaken: { Fire: 2, Water: 1 } },
      water: { damageTaken: { Fire: 2, Water: 2 } },
    });
  });
});

describe('buildLearnsets', () => {
  const moves = { tackle: { name: 'Tackle' }, ember: { name: 'Ember' }, hail: { isNonstandard: 'Past' } };

  it('sorts move IDs and skips entries without a learnset', () => {
    const out = buildLearnsets(
      { charmander: { learnset: { tackle: ['9M'], ember: ['9M'] } }, stub: {} },
      moves,
    );
    assert.deepEqual(out, { charmander: ['ember', 'tackle'] });
  });

  it('throws on an unknown move', () => {
    assert.throws(
      () => buildLearnsets({ a: { learnset: { splash: ['9M'] } } }, moves),
      /a learns unknown move "splash"/,
    );
  });

  it('throws on a nonstandard move', () => {
    assert.throws(
      () => buildLearnsets({ a: { learnset: { hail: ['9M'] } } }, moves),
      /a learns "hail", which is Past in Champions/,
    );
  });

  it('drops nonstandard moves instead when given a list to record them', () => {
    const dropped: [string, string][] = [];
    const out = buildLearnsets({ a: { learnset: { hail: ['9M'], tackle: ['9M'] } } }, moves, dropped);
    assert.deepEqual(out, { a: ['tackle'] });
    assert.deepEqual(dropped, [['a', 'hail']]);
    assert.throws(() => buildLearnsets({ a: { learnset: { splash: ['9M'] } } }, moves, []), /unknown move/);
  });
});

describe('learnsetFlags', () => {
  it('round-trips through fromLearnsetFlags', () => {
    const flags = learnsetFlags({ a: { learnset: { tackle: ['9M'], ember: ['9M'] } }, stub: {} });
    assert.deepEqual(flags, { a: { tackle: true, ember: true } });
    assert.deepEqual(buildLearnsets(fromLearnsetFlags(flags), { tackle: {}, ember: {} }), { a: ['ember', 'tackle'] });
  });
});

describe('whitelist', () => {
  it('lists standard, unbanned ids, sorted', () =>
    assert.deepEqual(whitelist({ c: {}, a: {}, b: { isNonstandard: 'Past' }, d: {} }, ['d']), ['a', 'c']));
});
