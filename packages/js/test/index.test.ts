// Against the bundled data. Expected values are from the README and the
// sync's preview (Rock Slide 90/30 → 95/20 in 2026.12.2, and so on).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { latest, manifest, patch, patches, regulations, tables, versionFor } from '../src/index.ts';

describe('raw data', () => {
  it('has every table, with the counts manifest.json gives', () => {
    for (const [name, table] of Object.entries(tables)) {
      assert.equal(Object.keys(table).length, manifest.tables[name]?.count, name);
    }
    assert.deepEqual(
      patches.map((p) => p.id),
      ['2026.4.11', '2026.6.17', '2026.9.9', '2026.12.2'],
    );
    assert.deepEqual(Object.keys(regulations).sort(), ['M-A', 'M-B', 'M-C', 'M-D']);
  });

  it('is frozen', () => {
    assert.ok(Object.isFrozen(tables.moves.rockslide![0]));
    assert.throws(() => {
      (tables.moves.rockslide![0] as { accuracy: number }).accuracy = 1;
    }, TypeError);
  });

  it('versionFor picks the version covering a patch', () => {
    const rockslide = tables.moves.rockslide!;
    assert.equal(versionFor(rockslide, '2026.9.9')?.accuracy, 90);
    assert.equal(versionFor(rockslide, '2026.12.1')?.accuracy, 90);
    assert.equal(versionFor(rockslide, '2026.12.2')?.accuracy, 95);
    assert.equal(versionFor(rockslide, '2027.6.1')?.accuracy, 95);
  });
});

describe('patch', () => {
  it('resolves every table to the patch', () => {
    assert.equal(patch('2026.9.9').moves.rockslide?.accuracy, 90);
    assert.equal(patch('2026.9.9').moves.rockslide?.secondary?.chance, 30);
    assert.equal(latest().moves.rockslide?.accuracy, 95);
    // Tables hold everything in the game data; legality is the regulation's.
    assert.ok(patch('2026.4.11').moves.makeitrain);
    assert.equal(patch('2026.4.11').regulation('M-A')?.allowsMove('makeitrain'), false, 'Make It Rain arrived in 1.1.0');
    assert.equal(patch('2026.6.17').regulation('M-B')?.allowsMove('makeitrain'), true);
    assert.equal(latest().items.flameorb?.handlers?.onResidual?.order, 28);
    assert.equal(latest().typechart.fire?.damageTaken.Water, 1);
  });

  it('accepts unrecorded patch ids and reports the recorded patch in effect', () => {
    const p = patch('2026.10.1');
    assert.equal(p.info.id, '2026.9.9');
    assert.equal(p.moves.rockslide?.accuracy, 90);
    assert.equal(patch('2027.1.1').info.id, '2026.12.2');
  });

  it('throws on a bad id or one before the first patch', () => {
    assert.throws(() => patch('2026.04.11'), /Not a patch id/);
    assert.throws(() => patch('2026.1.1'), /older than the first patch/);
  });

  it('is cached', () => {
    assert.equal(patch('2026.9.9'), patch('2026.9.9'));
    assert.equal(patch('2026.9.9').moves, patch('2026.9.9').moves);
  });

  it('lists the regulations played in the patch', () => {
    assert.deepEqual(patch('2026.4.11').regulations, ['M-A']);
    assert.deepEqual(patch('2026.6.17').regulations, ['M-B']);
    assert.deepEqual(patch('2026.9.9').regulations, ['M-C']);
    assert.deepEqual([...latest().regulations].sort(), ['M-C', 'M-D']);
  });

  it('looks up nothing for ids on Object.prototype', () => {
    assert.equal(latest().moves.constructor, undefined);
    assert.equal(latest().learnset('constructor'), undefined);
    assert.equal(latest().regulation('constructor'), undefined);
  });
});

describe('learnsets', () => {
  it('gives formes without a learnset their base species’', () => {
    const p = latest();
    assert.equal(p.learnsets.venusaurmega, undefined);
    assert.deepEqual(p.learnset('venusaurmega'), p.learnset('venusaur'));
    assert.deepEqual(p.learnset('aegislashblade'), p.learnset('aegislash'));
    assert.deepEqual(p.learnset('venusaur'), p.learnsets.venusaur?.moves);
  });

  it('follows the patch', () => {
    // 2026.12.2 taught Beedrill Roost.
    assert.equal(patch('2026.9.9').learnset('beedrill')?.includes('roost'), false);
    assert.equal(latest().learnset('beedrill')?.includes('roost'), true);
  });

  it('gives every species a regulation allows a learnset of moves that exist in the patch', () => {
    for (const info of patches) {
      const p = patch(info.id);
      for (const name of p.regulations) {
        const reg = p.regulation(name)!;
        for (const id of reg.species) {
          const moves = p.learnset(id);
          assert.ok(moves?.length, `${info.id} ${name}: ${id} has no learnset`);
          for (const move of moves) assert.ok(p.moves[move], `${info.id}: ${id} learns unknown ${move}`);
        }
      }
    }
  });
});

describe('regulation', () => {
  it('is the whitelist for the patch, or undefined if not played then', () => {
    assert.equal(latest().regulation('M-A'), undefined);
    assert.equal(patch('2026.4.11').regulation('M-A')?.name, 'M-A');
    assert.equal(latest().regulation('M-Z'), undefined);
    const mc = latest().regulation('M-C')!;
    assert.equal(mc.patch, '2026.12.2');
    assert.equal(mc.format.name, '[Gen 9 Champions] VGC 2026 Reg M-C');
    assert.equal(mc.allowsSpecies('venusaur'), true);
    assert.equal(mc.allowsSpecies('missingno'), false);
  });

  it('versions M-C by patch', () => {
    const before = patch('2026.9.9').regulation('M-C')!;
    const after = latest().regulation('M-C')!;
    assert.notEqual(before.patches, after.patches);
    assert.equal(before.patches, regulations['M-C']!.versions[0]!.patches);
  });

  it('limits learnsets to the regulation’s moves and species', () => {
    for (const info of patches) {
      const p = patch(info.id);
      for (const name of p.regulations) {
        const reg = p.regulation(name)!;
        for (const id of reg.species.slice(0, 50)) {
          const moves = reg.learnset(id)!;
          assert.ok(moves.every((m) => reg.allowsMove(m)));
          assert.deepEqual(moves, p.learnset(id)!.filter((m) => reg.allowsMove(m)));
        }
      }
    }
    const ma = patch('2026.4.11').regulation('M-A')!;
    const banned = Object.keys(patch('2026.4.11').pokedex).find((id) => !ma.allowsSpecies(id))!;
    assert.equal(ma.learnset(banned), undefined);
  });
});
