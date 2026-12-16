// Which upstream files the sync reads: the game-data tables and how each is
// built, and everything else that can change data/. Pure.
import { HANDLER_SOURCES } from './handlers.ts';
import {
  buildPokedex,
  capPP,
  filterTypeChart,
  learnsetFlags,
  withText,
  type Table,
} from './snapshot.ts';

export const ROOT_MOD = 'champions';
export const FORMATS = 'config/formats.ts';
export const FORMATS_DATA = 'data/formats-data.ts';

/**
 * The game-data tables, each built the same way: the base file (if any), then
 * each mod in the chain's copy of `mod` (if it exists), then `text`, then
 * `transform`.
 */
export const TABLES = [
  {
    name: 'pokedex',
    base: 'data/pokedex.ts',
    mod: 'pokedex.ts',
    exportName: 'Pokedex',
    text: 'data/text/pokedex.ts',
    transform: (t: Table, text?: Table) => buildPokedex(t, text!),
  },
  {
    name: 'abilities',
    base: 'data/abilities.ts',
    mod: 'abilities.ts',
    exportName: 'Abilities',
    text: 'data/text/abilities.ts',
    transform: (t: Table, text?: Table) => withText(t, text!),
  },
  {
    name: 'moves',
    base: 'data/moves.ts',
    mod: 'moves.ts',
    exportName: 'Moves',
    text: 'data/text/moves.ts',
    // champions/scripts.ts caps PP in init(); every champions* mod inherits it.
    transform: (t: Table, text?: Table) => capPP(withText(t, text!)),
  },
  {
    name: 'items',
    base: 'data/items.ts',
    mod: 'items.ts',
    exportName: 'Items',
    text: 'data/text/items.ts',
    transform: (t: Table, text?: Table) => withText(t, text!),
  },
  {
    name: 'learnsets',
    mod: 'learnsets.ts',
    exportName: 'Learnsets',
    // As { move: true }, so a patch's changes can be reverted move by move.
    transform: (t: Table) => learnsetFlags(t),
  },
  {
    name: 'typechart',
    base: 'data/typechart.ts',
    mod: 'typechart.ts',
    exportName: 'TypeChart',
    transform: (t: Table) => filterTypeChart(t as Parameters<typeof filterTypeChart>[0]),
  },
  {
    name: 'natures',
    base: 'data/natures.ts',
    mod: 'natures.ts',
    exportName: 'Natures',
    transform: (t: Table) => t,
  },
] as const satisfies readonly {
  name: string;
  base?: string;
  mod: string;
  exportName: string;
  text?: string;
  transform: (t: Table, text?: Table) => Table;
}[];

export type TableName = (typeof TABLES)[number]['name'];

/** Every file a table can be read from, for any mod in `chain`. */
export function tableSourceFiles(chain: readonly string[] = [ROOT_MOD]): Map<string, TableName> {
  const files = new Map<string, TableName>();
  for (const spec of TABLES) {
    if ('base' in spec) files.set(spec.base, spec.name);
    if ('text' in spec) files.set(spec.text, spec.name);
    for (const mod of chain) files.set(`data/mods/${mod}/${spec.mod}`, spec.name);
  }
  return files;
}

const INPUTS: ReadonlySet<string> = new Set([
  ...tableSourceFiles([]).keys(),
  ...HANDLER_SOURCES,
  FORMATS,
  FORMATS_DATA,
]);

/**
 * Whether a change to an upstream file can change data/. Covers every
 * `champions*` mod whole, since a regulation may move to a new one. The sync
 * refuses to read any other file, so this can't fall behind what it uses.
 */
export function isSyncInput(file: string): boolean {
  return INPUTS.has(file) || file.startsWith(`data/mods/${ROOT_MOD}`);
}
