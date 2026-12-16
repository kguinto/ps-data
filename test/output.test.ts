import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { entityFiles, readTree, writeTree } from '../src/output.ts';

describe('entityFiles', () => {
  it('writes one file per entity with its id inside', () => {
    assert.deepEqual(entityFiles('moves', { tackle: [{ patches: '*', bp: 40 }] }), [
      { path: 'moves/tackle.json', content: '{\n  "id": "tackle",\n  "versions": [\n    {\n      "patches": "*",\n      "bp": 40\n    }\n  ]\n}\n' },
    ]);
  });
  it('rejects reserved Windows names and ids outside [a-z0-9]', () => {
    assert.throws(() => entityFiles('items', { aux: [] }), /reserved on Windows/);
    assert.throws(() => entityFiles('items', { 'a-b': [] }), /isn't \[a-z0-9\]\+/);
  });
});

describe('readTree', () => {
  it('reads back what writeTree wrote, and nothing from a missing directory', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'ps-data-'));
    try {
      const dir = path.join(root, 'data');
      assert.equal(readTree(dir).size, 0);
      writeTree(dir, [{ path: 'manifest.json', content: 'm' }, { path: 'moves/tackle.json', content: 't' }]);
      assert.deepEqual(new Map([...readTree(dir)].sort()), new Map([['manifest.json', 'm'], ['moves/tackle.json', 't']]));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('writeTree', () => {
  it('replaces the directory, leaving nothing of entities no longer built', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'ps-data-'));
    try {
      const dir = path.join(root, 'data');
      mkdirSync(path.join(dir, 'moves'), { recursive: true });
      writeFileSync(path.join(dir, 'moves', 'gone.json'), '{}');
      writeFileSync(path.join(dir, 'stale.json'), '{}');
      writeTree(dir, [{ path: 'moves/tackle.json', content: 'x' }]);
      assert.deepEqual(readdirSync(dir), ['moves']);
      assert.deepEqual(readdirSync(path.join(dir, 'moves')), ['tackle.json']);
      assert.equal(readFileSync(path.join(dir, 'moves', 'tackle.json'), 'utf8'), 'x');
      assert.equal(existsSync(`${dir}.new`) || existsSync(`${dir}.old`), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses to run over a leftover .old directory', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'ps-data-'));
    try {
      mkdirSync(path.join(root, 'data.old'));
      assert.throws(() => writeTree(path.join(root, 'data'), []), /left over/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
