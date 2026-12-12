import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { comparePatchIds, isPatchId, satisfies } from '../src/range.ts';

describe('isPatchId', () => {
  it('accepts YYYY.M.D without leading zeros', () => {
    assert.equal(isPatchId('2026.4.11'), true);
    assert.equal(isPatchId('2026.12.31'), true);
    for (const bad of ['2026.04.11', '2026.13.1', '2026.1.32', '2026.1', 'v2026.1.1', '2026.1.1-beta', '']) {
      assert.equal(isPatchId(bad), false, bad);
    }
  });
});

describe('comparePatchIds', () => {
  it('orders by date, numerically', () => {
    assert.ok(comparePatchIds('2026.9.9', '2026.12.2') < 0);
    assert.ok(comparePatchIds('2027.1.1', '2026.12.31') > 0);
    assert.equal(comparePatchIds('2026.6.17', '2026.6.17'), 0);
    assert.throws(() => comparePatchIds('2026.6', '2026.6.17'), /Not a patch id/);
  });
});

describe('satisfies', () => {
  it('reads every range shape the sync writes', () => {
    assert.equal(satisfies('2026.4.11', '*'), true);
    assert.equal(satisfies('2026.9.9', '<2026.12.2'), true);
    assert.equal(satisfies('2026.12.2', '<2026.12.2'), false);
    assert.equal(satisfies('2026.12.2', '>=2026.12.2'), true);
    assert.equal(satisfies('2027.3.1', '>=2026.12.2'), true, 'open upper bound covers later patches');
    assert.equal(satisfies('2026.6.17', '>=2026.6.17 <2026.9.9'), true);
    assert.equal(satisfies('2026.9.9', '>=2026.6.17 <2026.9.9'), false);
    assert.equal(satisfies('2026.7.1', '>=2026.6.17 <2026.9.9'), true, 'an unrecorded patch inside the range');
    assert.equal(satisfies('2026.12.2', '<2026.6.17 || >=2026.12.2'), true);
    assert.equal(satisfies('2026.9.9', '<2026.6.17 || >=2026.12.2'), false);
  });

  it('reads the other comparators', () => {
    assert.equal(satisfies('2026.9.9', '<=2026.9.9'), true);
    assert.equal(satisfies('2026.9.9', '>2026.9.9'), false);
    assert.equal(satisfies('2026.9.9', '=2026.9.9'), true);
    assert.equal(satisfies('2026.9.9', '2026.9.9'), true);
  });

  it('throws on anything else', () => {
    for (const bad of ['^2026.9.9', '>=2026.9', 'latest', '~1.2.3', '']) {
      assert.throws(() => satisfies('2026.9.9', bad), /Can't read patch range/, bad);
    }
    assert.throws(() => satisfies('nope', '*'), /Not a patch id/);
  });
});
