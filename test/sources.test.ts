import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isSyncInput } from '../src/sources.ts';

describe('isSyncInput', () => {
  it('accepts every kind of file the sync reads', () => {
    for (const file of [
      'data/moves.ts',
      'data/text/moves.ts',
      'data/natures.ts',
      'data/formats-data.ts',
      'config/formats.ts',
      'sim/dex-moves.ts',
      'sim/global-types.ts',
      'data/mods/champions/learnsets.ts',
      'data/mods/championsregmb/scripts.ts',
    ]) assert.equal(isSyncInput(file), true, file);
  });
  it('rejects the rest', () => {
    for (const file of [
      'data/learnsets.ts', // Champions has its own
      'data/text/de/moves.ts',
      'data/mods/gen8/moves.ts',
      'sim/battle.ts',
      'server/chat.ts',
    ]) assert.equal(isSyncInput(file), false, file);
  });
});
