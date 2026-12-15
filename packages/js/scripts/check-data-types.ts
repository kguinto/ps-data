// Checks that every file in data/ fits the types in src/types.ts, with no
// field the types don't declare. Writes the data as typed object literals to
// test/generated/ and compiles them: TypeScript's excess-property check
// rejects unknown fields, and its assignability check rejects wrong values.
// Run by `pnpm typecheck`.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readData } from './bundle.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '../test/generated');

const TYPES: Record<string, string> = {
  manifest: 'Manifest',
  patches: 'readonly PatchInfo[]',
  pokedex: 'VersionedTable<Species>',
  abilities: 'VersionedTable<Ability>',
  moves: 'VersionedTable<Move>',
  items: 'VersionedTable<Item>',
  learnsets: 'VersionedTable<Learnset>',
  typechart: 'VersionedTable<TypeChartEntry>',
  natures: 'VersionedTable<Nature>',
  regulations: 'Readonly<Record<string, Regulation>>',
};

const data = readData();
const missing = Object.keys(data).filter((name) => !TYPES[name]);
if (missing.length) throw new Error(`No type to check ${missing.join(', ')} against`);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const names = [...new Set(Object.values(TYPES).flatMap((t) => t.match(/\b[A-Z]\w+/g) ?? []))]
  .filter((n) => !['Readonly', 'Record'].includes(n))
  .sort();
const lines = [`import type { ${names.join(', ')} } from '../../src/types.ts';`, ''];
for (const [name, value] of Object.entries(data)) {
  lines.push(`export const ${name}: ${TYPES[name]} = ${JSON.stringify(value)};`);
}
writeFileSync(path.join(OUT, 'data.ts'), `${lines.join('\n')}\n`);
writeFileSync(
  path.join(OUT, 'tsconfig.json'),
  JSON.stringify({ extends: '../../tsconfig.json', include: ['data.ts'], compilerOptions: { types: [] } }),
);

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
try {
  execFileSync(process.execPath, [tsc, '-p', OUT], { stdio: 'pipe' });
} catch (error) {
  const out = String((error as { stdout?: Buffer }).stdout ?? error);
  // The file is one line per table; keep each message short.
  console.error(out.split('\n').map((line) => (line.length > 400 ? `${line.slice(0, 400)}…` : line)).join('\n'));
  process.exit(1);
}
console.log(`Every table in data/ fits src/types.ts (${Object.keys(data).join(', ')}).`);
