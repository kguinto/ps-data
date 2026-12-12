import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  exportAnnotation,
  groupHandlers,
  groupTableHandlers,
  handlersFile,
  readHandlerSpec,
} from '../src/handlers.ts';

// A miniature of Showdown's sim/ type declarations, with the same layout:
// imports between files, globals in global-types.ts, classes, Partial/Omit,
// unions and intersections, and indexed accesses into CommonHandlers.
const SOURCES: Record<string, string> = {
  'sim/global-types.ts': `
    interface CommonHandlers {
      ResultMove: boolean | ((this: Battle) => boolean);
      VoidMove: (this: Battle) => void;
    }
    interface EffectData { name?: string; duration?: number }
    type Ability = import('./dex-abilities').Ability;
  `,
  'sim/dex-data.ts': `
    export interface ModdedEffectText { desc?: string }
    export abstract class BasicEffect implements EffectData { name: string }
  `,
  'sim/dex-conditions.ts': `
    import type { MoveEventMethods } from './dex-moves';
    import { BasicEffect, type ModdedEffectText } from './dex-data';
    export interface EventMethods {
      onResidual?: (this: Battle) => void;
      onCriticalHit?: ((this: Battle) => boolean) | boolean;
      onFractionalPriority?: CommonHandlers['VoidMove'] | -0.1 | -0.2;
      onModifyPriority?: CommonHandlers['VoidMove'];
      onTryHitSide?: CommonHandlers['ResultMove'];
      onLockMove?: string | (() => void);
      // Priorities (incomplete list)
      onResidualOrder?: number;
      onModifyPriorityPriority?: number;
    }
    export interface PokemonEventMethods extends EventMethods { onAllyBasePower?: () => void }
    export interface SideEventMethods extends EventMethods { onSideResidual?: () => void; onSideResidualOrder?: number }
    export interface PokemonConditionData extends Partial<Condition>, PokemonEventMethods {}
    export interface SideConditionData extends Partial<Omit<Condition, 'onStart'>>, SideEventMethods {}
    export type ConditionData = PokemonConditionData | SideConditionData;
    export type ModdedConditionData = ConditionData & ModdedEffectText & { inherit?: true };
    export interface ConditionDataTable { [id: IDEntry]: ConditionData }
    export class Condition extends BasicEffect implements Readonly<NotFollowed> {
      declare readonly onStart?: () => void;
      declare readonly onRestart?: () => void;
    }
  `,
  'sim/dex-moves.ts': `
    import type { ConditionData, ModdedConditionData } from './dex-conditions';
    import { BasicEffect, type ModdedEffectText } from './dex-data';
    export interface HitEffect { onHit?: MoveEventMethods['onHit']; boosts?: SparseBoostsTable }
    export interface SecondaryEffect extends HitEffect { chance?: number; ability?: Ability; self?: HitEffect }
    export interface MoveEventMethods {
      basePowerCallback?: () => number;
      onHit?: CommonHandlers['ResultMove'];
      onTryHitSide?: (this: Battle) => void;
    }
    export interface MoveData extends EffectData, MoveEventMethods, HitEffect {
      condition?: ConditionData;
      secondary?: SecondaryEffect | null;
      secondaries?: SecondaryEffect[] | null;
      self?: SecondaryEffect | null;
      flags: MoveFlags;
    }
    export type ModdedMoveData = (MoveData | Partial<Omit<MoveData, 'name'>> & {
      inherit: true,
      condition?: ModdedConditionData,
    }) & ModdedEffectText;
    export interface MoveDataTable { [moveid: IDEntry]: MoveData }
    export interface ModdedMoveDataTable { [moveid: IDEntry]: ModdedMoveData }
  `,
  'sim/dex-abilities.ts': `
    import type { PokemonEventMethods, ConditionData, ModdedConditionData } from './dex-conditions';
    import { BasicEffect } from './dex-data';
    interface AbilityEventMethods { onStart?: () => void }
    export interface AbilityData extends Partial<Ability>, AbilityEventMethods, PokemonEventMethods { name: string }
    export type ModdedAbilityData = AbilityData | Partial<AbilityData> & { inherit: true, condition?: ModdedConditionData };
    export interface AbilityDataTable { [id: IDEntry]: AbilityData }
    export class Ability extends BasicEffect { declare readonly condition?: ConditionData }
  `,
  'sim/dex-items.ts': `
    import type { PokemonEventMethods, ConditionData, ModdedConditionData } from './dex-conditions';
    import { BasicEffect } from './dex-data';
    export interface ItemData extends Partial<Item>, PokemonEventMethods { name: string }
    export type ModdedItemData = ItemData | Partial<ItemData> & { inherit: true, onCustap?: () => void };
    export interface ItemDataTable { [id: IDEntry]: ItemData }
    export class Item extends BasicEffect implements Readonly<BasicEffect> {
      declare readonly onPlate?: string;
      declare readonly onEat?: ((this: Battle) => void) | false;
      readonly condition?: ConditionData;
    }
  `,
  'sim/dex-species.ts': `
    export interface SpeciesData { name: string }
    export interface SpeciesDataTable { [id: IDEntry]: SpeciesData }
  `,
};

const spec = readHandlerSpec(SOURCES);
const names = (kind: keyof typeof spec.kinds) => [...spec.kinds[kind].handlers.keys()].sort();

describe('readHandlerSpec', () => {
  it('collects each kind’s handlers through extends, Partial, Omit, unions, intersections and classes', () => {
    assert.deepEqual(names('condition'), [
      'onAllyBasePower', 'onCriticalHit', 'onFractionalPriority', 'onLockMove', 'onModifyPriority', 'onResidual',
      'onRestart', 'onSideResidual', 'onStart', 'onTryHitSide',
    ]);
    assert.deepEqual(names('move'), ['onHit', 'onTryHitSide']);
    assert.ok(spec.kinds.ability.handlers.has('onStart'), 'AbilityEventMethods');
    assert.ok(spec.kinds.item.handlers.has('onCustap'), 'from ModdedItemData');
    assert.ok(spec.kinds.item.handlers.has('onEat'), 'from the Item class');
    assert.equal(spec.kinds.item.handlers.has('onRestart'), false, 'Condition is not an item');
  });

  it('leaves out number-typed scheduling fields and keeps string-typed members as data', () => {
    assert.equal(spec.kinds.condition.handlers.has('onResidualOrder'), false);
    assert.deepEqual([...spec.kinds.item.fields], ['onPlate']);
  });

  it('reads the constants each handler may be, per kind', () => {
    const constants = (kind: keyof typeof spec.kinds, name: string) => spec.kinds[kind].handlers.get(name);
    assert.deepEqual(constants('condition', 'onResidual'), []);
    assert.deepEqual(constants('condition', 'onCriticalHit'), [{ type: 'boolean' }]);
    assert.deepEqual(constants('condition', 'onFractionalPriority'), [{ const: -0.1 }, { const: -0.2 }]);
    assert.deepEqual(constants('condition', 'onLockMove'), [{ type: 'string' }]);
    assert.deepEqual(constants('item', 'onEat'), [{ const: false }]);
    // Indexed access into CommonHandlers, and into an interface in another file.
    assert.deepEqual(constants('condition', 'onTryHitSide'), [{ type: 'boolean' }]);
    assert.deepEqual(constants('move', 'onHit'), [{ type: 'boolean' }]);
    // Same name, different declarations: functions only on a move.
    assert.deepEqual(constants('move', 'onTryHitSide'), []);
  });

  it('gives nested fields their declared kind', () => {
    assert.deepEqual(Object.fromEntries(spec.kinds.move.children), {
      condition: 'condition',
      secondary: 'secondaryEffect',
      secondaries: 'secondaryEffect',
      self: 'secondaryEffect',
    });
    assert.deepEqual(Object.fromEntries(spec.kinds.secondaryEffect.children), { self: 'hitEffect' });
    assert.deepEqual(Object.fromEntries(spec.kinds.ability.children), { condition: 'condition' });
  });

  it('reads a table’s kind from its export annotation, relative to the data file', () => {
    assert.equal(spec.tableKind("import('../sim/dex-moves').MoveDataTable", 'data/moves.ts'), 'move');
    assert.equal(spec.tableKind("import('../../../sim/dex-moves').ModdedMoveDataTable", 'data/mods/champions/moves.ts'), 'move');
    assert.equal(spec.tableKind("import('../sim/dex-items').ItemDataTable", 'data/items.ts'), 'item');
    assert.equal(spec.tableKind("import('../sim/dex-species').SpeciesDataTable", 'data/pokedex.ts'), undefined);
    assert.throws(() => spec.tableKind('MoveDataTable', 'data/moves.ts'), /import/);
    assert.throws(() => spec.tableKind("import('../sim/dex-moves').MoveData", 'data/moves.ts'), /isn't a table/);
  });

  it('throws on declarations it can’t read', () => {
    const extend = (file: string, extra: string) => ({ ...SOURCES, [file]: `${SOURCES[file]}\n${extra}` });
    assert.throws(
      () => readHandlerSpec(extend('sim/dex-conditions.ts', 'export interface EventMethods { onStrayOrder?: number }')),
      /onStrayOrder/,
    );
    assert.throws(
      () => readHandlerSpec(extend('sim/dex-conditions.ts', 'export interface EventMethods { onOdd?: Record<string, number> }')),
      /can't read handler type/,
    );
    assert.throws(
      () => readHandlerSpec(extend('sim/dex-conditions.ts', 'export interface EventMethods { onPlate?: () => void }')),
      /item\.onPlate is declared both as a handler and as data: Item\.onPlate, EventMethods\.onPlate$/,
    );
    assert.throws(
      () => readHandlerSpec(extend('sim/dex-moves.ts', 'export interface MoveData { secondary?: HitEffect }')),
      /more than one kind/,
    );
    const { 'sim/dex-items.ts': _, ...noItems } = SOURCES;
    assert.throws(() => readHandlerSpec(noItems), /ItemData/);
  });
});

describe('exportAnnotation', () => {
  it('reads the type of the export', () => {
    const source = "import x from 'y';\nexport const Moves: import('../sim/dex-moves').MoveDataTable = {\n";
    assert.equal(exportAnnotation(source, 'Moves', 'data/moves.ts'), "import('../sim/dex-moves').MoveDataTable");
    assert.throws(() => exportAnnotation('export const Moves = {', 'Moves', 'data/moves.ts'), /no annotated/);
  });
});

describe('groupHandlers', () => {
  it('groups scheduling fields under handlers, sorted, and keeps functions for serialising to drop', () => {
    const fn = () => undefined;
    const flameOrb = { name: 'Flame Orb', onResidualSubOrder: 3, onResidualOrder: 28, onResidual: fn, num: 273 };
    const out = groupHandlers(flameOrb, spec, 'item');
    assert.deepEqual(out, { name: 'Flame Orb', onResidual: fn, num: 273, handlers: { onResidual: { order: 28, subOrder: 3 } } });
    assert.equal(JSON.stringify(out), '{"name":"Flame Orb","num":273,"handlers":{"onResidual":{"order":28,"subOrder":3}}}');
    assert.equal(flameOrb.onResidualOrder, 28, 'input is not modified');
  });

  it('keeps constants that fit the handler’s declared type as value', () => {
    assert.deepEqual(groupHandlers({ onCriticalHit: false, onFractionalPriority: -0.1 }, spec, 'ability'), {
      handlers: { onCriticalHit: { value: false }, onFractionalPriority: { value: -0.1 } },
    });
    assert.deepEqual(groupHandlers({ onModifyPriorityPriority: 1 }, spec, 'item'), {
      handlers: { onModifyPriority: { priority: 1 } },
    });
  });

  it('rejects constants the declared type doesn’t allow', () => {
    assert.throws(() => groupHandlers({ onFractionalPriority: -0.3 }, spec, 'ability', 'stall'), /stall\.onFractionalPriority/);
    assert.throws(() => groupHandlers({ onCriticalHit: 'no' }, spec, 'ability'), /may only be/);
    assert.throws(() => groupHandlers({ onResidual: 1 }, spec, 'ability'), /may only be \[\]/);
  });

  it('checks each object against its own kind', () => {
    assert.deepEqual(groupHandlers({ condition: { onTryHitSide: true } }, spec, 'move'), {
      condition: { handlers: { onTryHitSide: { value: true } } },
    });
    assert.throws(() => groupHandlers({ onTryHitSide: true }, spec, 'move', 'm'), /m\.onTryHitSide is true/);
    assert.throws(() => groupHandlers({ onRestart: undefined, onAllyBasePowerPriority: 1 }, spec, 'move'), /declares for move/);
  });

  it('follows nested kinds through arrays and several levels', () => {
    const move = {
      secondaries: [{ chance: 10, onHit: true }],
      self: { self: { onHit: false } },
    };
    assert.deepEqual(groupHandlers(move, spec, 'move'), {
      secondaries: [{ chance: 10, handlers: { onHit: { value: true } } }],
      self: { self: { handlers: { onHit: { value: false } } } },
    });
  });

  it('allows no handlers in objects whose type isn’t a kind', () => {
    assert.throws(() => groupHandlers({ flags: { onX: 1 } }, spec, 'move', 'm'), /m\.flags\.onX: m\.flags isn't of a type/);
    assert.throws(() => groupHandlers({ onResidualOrder: 1 }, spec, undefined, 'bulbasaur'), /bulbasaur\.onResidualOrder/);
    assert.deepEqual(groupHandlers({ learnset: { onlymove: 1 } }, spec, undefined), { learnset: { onlymove: 1 } });
  });

  it('leaves declared data fields and undefined alone', () => {
    assert.deepEqual(groupHandlers({ name: 'Flame Plate', onPlate: 'Fire' }, spec, 'item'), { name: 'Flame Plate', onPlate: 'Fire' });
    assert.equal(JSON.stringify(groupHandlers({ inherit: true, onResidual: undefined }, spec, 'ability')), '{"inherit":true}');
  });

  it('throws on undeclared keys, non-integer scheduling values, and an existing handlers key', () => {
    assert.throws(() => groupHandlers({ onMystery: 1 }, spec, 'item', 'x'), /x\.onMystery is not a handler/);
    assert.throws(() => groupHandlers({ onResidualOrder: 1.5 }, spec, 'item'), /integer/);
    assert.throws(() => groupHandlers({ handlers: {} }, spec, 'item'), /already has/);
  });
});

describe('groupTableHandlers', () => {
  it('names the entry in errors', () => {
    assert.throws(() => groupTableHandlers({ leftovers: { onMystery: 1 } }, spec, 'item'), /leftovers\.onMystery/);
  });
});

describe('handlersFile', () => {
  it('merges kinds across commits, sorted', () => {
    const older = readHandlerSpec({
      ...SOURCES,
      'sim/dex-conditions.ts': SOURCES['sim/dex-conditions.ts']!.replace(
        'onLockMove?: string | (() => void);',
        'onLockMove?: string | (() => void); onOldHandler?: boolean;',
      ),
    });
    const file = handlersFile([spec, older]) as Record<string, { handlers: Record<string, unknown>; types: string[] }>;
    assert.deepEqual(file.condition!.types, ['ConditionData', 'ModdedConditionData']);
    assert.deepEqual(file.condition!.handlers.onOldHandler, [{ type: 'boolean' }]);
    const keys = Object.keys(file.condition!.handlers);
    assert.deepEqual(keys, [...keys].sort());
    assert.deepEqual(Object.keys(file), ['move', 'ability', 'item', 'condition', 'secondaryEffect', 'hitEffect']);
  });
});
