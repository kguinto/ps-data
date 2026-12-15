import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { changesFrom, fullLearnset, toID } from '../src/learnset.ts';
import type { Learnset, Species } from '../src/types.ts';

const species = (name: string, extra: Partial<Species> = {}): Species => ({
  num: 1,
  name,
  types: ['Normal'],
  baseStats: { hp: 1, atk: 1, def: 1, spa: 1, spd: 1, spe: 1 },
  abilities: { 0: 'Run Away' },
  heightm: 1,
  weightkg: 1,
  color: 'Red',
  eggGroups: ['Field'],
  ...extra,
});

const dex = (...list: Species[]) => Object.fromEntries(list.map((s) => [toID(s.name), s]));
const learn = (moves: string[]): Learnset => ({ moves });

describe('fullLearnset', () => {
  it('returns a species’ own learnset', () => {
    const pokedex = dex(species('Venusaur', { prevo: 'Ivysaur' }));
    assert.deepEqual(fullLearnset('venusaur', pokedex, { venusaur: learn(['b', 'a']) }), ['a', 'b']);
  });

  it('uses the base species for a forme without a learnset (Megas, battle-only formes)', () => {
    const pokedex = dex(
      species('Venusaur', { prevo: 'Ivysaur' }),
      species('Venusaur-Mega', { baseSpecies: 'Venusaur', forme: 'Mega', requiredItem: 'Venusaurite' }),
      species('Aegislash'),
      species('Aegislash-Blade', { baseSpecies: 'Aegislash', battleOnly: 'Aegislash' }),
    );
    const learnsets = { venusaur: learn(['gigadrain']), aegislash: learn(['kingsshield']) };
    assert.deepEqual(fullLearnset('venusaurmega', pokedex, learnsets), ['gigadrain']);
    assert.deepEqual(fullLearnset('aegislashblade', pokedex, learnsets), ['kingsshield']);
  });

  it('uses battleOnly before baseSpecies, as Showdown fills in changesFrom (Floette-Mega)', () => {
    const pokedex = dex(
      species('Floette'),
      species('Floette-Eternal', { baseSpecies: 'Floette', forme: 'Eternal' }),
      species('Floette-Mega', { baseSpecies: 'Floette', forme: 'Mega', battleOnly: 'Floette-Eternal' }),
    );
    assert.deepEqual(fullLearnset('floettemega', pokedex, { floetteeternal: learn(['lightofruin']) }), ['lightofruin']);
  });

  it('uses the first entry of a battleOnly list (Necrozma-Ultra)', () => {
    // Showdown's Necrozma-Ultra; no Champions species has a list today.
    const ultra = species('Necrozma-Ultra', {
      baseSpecies: 'Necrozma',
      forme: 'Ultra',
      battleOnly: ['Necrozma-Dawn-Wings', 'Necrozma-Dusk-Mane'],
    });
    assert.equal(changesFrom(ultra), 'Necrozma-Dawn-Wings');

    const pokedex = dex(
      species('Necrozma'),
      species('Necrozma-Dusk-Mane', { baseSpecies: 'Necrozma', changesFrom: 'Necrozma' }),
      species('Necrozma-Dawn-Wings', { baseSpecies: 'Necrozma', changesFrom: 'Necrozma' }),
      ultra,
    );
    const learnsets = {
      necrozma: learn(['photongeyser']),
      necrozmaduskmane: learn(['sunsteelstrike']),
      necrozmadawnwings: learn(['moongeistbeam']),
    };
    assert.deepEqual(fullLearnset('necrozmaultra', pokedex, learnsets), ['moongeistbeam', 'photongeyser']);
  });

  it('prefers changesFrom over baseSpecies, and continues through changesFrom after a learnset', () => {
    const pokedex = dex(
      species('Rotom'),
      species('Rotom-Wash', { baseSpecies: 'Rotom', changesFrom: 'Rotom' }),
    );
    const learnsets = { rotom: learn(['thunderbolt']), rotomwash: learn(['hydropump']) };
    assert.deepEqual(fullLearnset('rotomwash', pokedex, learnsets), ['hydropump', 'thunderbolt']);
  });

  it('does not follow changesFrom for Kyurem', () => {
    const pokedex = dex(
      species('Kyurem'),
      species('Kyurem-White', { baseSpecies: 'Kyurem', changesFrom: 'Kyurem' }),
    );
    const learnsets = { kyurem: learn(['glaciate']), kyuremwhite: learn(['iceburn']) };
    assert.deepEqual(fullLearnset('kyuremwhite', pokedex, learnsets), ['iceburn']);
  });

  it('never follows a prevo once a learnset is found (Champions)', () => {
    const pokedex = dex(species('Ivysaur', { prevo: 'Bulbasaur' }), species('Bulbasaur'));
    const learnsets = { ivysaur: learn(['razorleaf']), bulbasaur: learn(['tackle']) };
    assert.deepEqual(fullLearnset('ivysaur', pokedex, learnsets), ['razorleaf']);
  });

  it('uses the prevo’s learnset for a base species without one', () => {
    const pokedex = dex(species('Ivysaur', { prevo: 'Bulbasaur' }), species('Bulbasaur'));
    assert.deepEqual(fullLearnset('ivysaur', pokedex, { bulbasaur: learn(['tackle']) }), ['tackle']);
  });

  it('adds the root of the base species’ line for a forme without a prevo (Cap Pikachu)', () => {
    const pokedex = dex(
      species('Pichu'),
      species('Pikachu', { prevo: 'Pichu' }),
      species('Pikachu-Original', { baseSpecies: 'Pikachu' }),
    );
    const learnsets = { pikachuoriginal: learn(['thunderbolt']), pichu: learn(['nastyplot']), pikachu: learn(['surf']) };
    assert.deepEqual(fullLearnset('pikachuoriginal', pokedex, learnsets), ['nastyplot', 'thunderbolt']);
  });

  it('is undefined for an unknown species or one with no learnset anywhere', () => {
    assert.equal(fullLearnset('missingno', {}, {}), undefined);
    assert.equal(fullLearnset('floette', dex(species('Floette')), {}), undefined);
  });

  it('stops on a loop', () => {
    const pokedex = dex(species('A-B', { baseSpecies: 'A-C' }), species('A-C', { baseSpecies: 'A-B' }));
    assert.equal(fullLearnset('ab', pokedex, {}), undefined);
  });
});
