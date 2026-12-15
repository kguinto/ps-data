// Bundles the repository's data/ into packages/js/data/: one ES module per
// table, `export default JSON.parse('…')`, with a .d.ts beside it. Run by
// `pnpm build`, `pnpm test` and `pnpm typecheck`; the output is gitignored.
//
// Checks while bundling: every table directory holds exactly the number of
// files manifest.json says, and every file's `id` matches its filename.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, '../../../data');
const OUT = path.resolve(HERE, '../data');

export const TABLES = ['pokedex', 'abilities', 'moves', 'items', 'learnsets', 'typechart', 'natures'] as const;

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

interface Manifest {
  $comment?: string;
  tables: Record<string, { count: number }>;
}

/** Everything in data/, as the modules will export it. */
export function readData(dir = DATA): Record<string, unknown> {
  const { $comment: _, ...manifest } = readJson(path.join(dir, 'manifest.json')) as Manifest;
  const out: Record<string, unknown> = { manifest, patches: readJson(path.join(dir, 'patches.json')) };

  const expected = Object.keys(manifest.tables).sort();
  if (expected.join() !== [...TABLES].sort().join()) {
    throw new Error(`manifest.json lists tables ${expected.join(', ')}; the package knows ${TABLES.join(', ')}`);
  }
  for (const name of TABLES) {
    const files = readdirSync(path.join(dir, name)).filter((f) => f.endsWith('.json')).sort();
    const count = manifest.tables[name]!.count;
    if (files.length !== count) throw new Error(`data/${name}/ has ${files.length} files; manifest.json says ${count}`);
    const table: Record<string, unknown> = {};
    for (const file of files) {
      const { id, versions } = readJson(path.join(dir, name, file)) as { id: string; versions: unknown[] };
      if (`${id}.json` !== file) throw new Error(`data/${name}/${file} has id "${id}"`);
      table[id] = versions;
    }
    out[name] = table;
  }

  const regulations: Record<string, unknown> = {};
  for (const file of readdirSync(path.join(dir, 'regulations')).filter((f) => f.endsWith('.json')).sort()) {
    const { $comment: _, ...reg } = readJson(path.join(dir, 'regulations', file)) as { $comment?: string; regulation: string };
    if (`${reg.regulation}.json` !== file) throw new Error(`data/regulations/${file} is regulation "${reg.regulation}"`);
    regulations[reg.regulation] = reg;
  }
  out.regulations = regulations;
  return out;
}

/** A constant a handler may be, as data/handlers.json writes it (a JSON Schema fragment). */
type Constant = { type: 'boolean' | 'number' | 'string' } | { const: boolean | number | string };

interface HandlerKind {
  types: string[];
  handlers: Record<string, Constant[]>;
}

/** `secondaryEffect` → `SecondaryEffectHandlers`. */
export const handlersTypeName = (kind: string): string => `${kind[0]!.toUpperCase()}${kind.slice(1)}Handlers`;

/**
 * The handler types, from data/handlers.json: one interface per kind, with a
 * property per declared handler whose `value` is the constants it may be
 * (`never` for functions only). Self-contained, so dist/ can refer to it.
 */
export function handlerTypes(dir = DATA): string {
  const { kinds } = readJson(path.join(dir, 'handlers.json')) as { kinds: Record<string, HandlerKind> };
  const valueType = (constants: Constant[]) =>
    constants.length ? constants.map((c) => ('type' in c ? c.type : JSON.stringify(c.const))).join(' | ') : 'never';
  const lines = [
    '// Generated from data/handlers.json by scripts/bundle.ts; do not edit.',
    '',
    '/**',
    ' * Battle-handler data the engine reads for one `on<Event>` handler. The',
    " * handler's code isn't included. `V` is the constants the handler may be",
    ' * written as instead of a function (`never`: functions only).',
    ' */',
    'export interface Handler<V = never> {',
    '  /** Upstream `on<Event>Order`. */',
    '  readonly order?: number;',
    '  /** Upstream `on<Event>Priority`. */',
    '  readonly priority?: number;',
    '  /** Upstream `on<Event>SubOrder`. */',
    '  readonly subOrder?: number;',
    '  /** The handler itself, when upstream writes it as a constant (`onCriticalHit: false`). */',
    '  readonly value?: V;',
    '}',
  ];
  for (const [kind, { types, handlers }] of Object.entries(kinds)) {
    lines.push('', `/** Handlers declared for ${types.join(' and ')}. */`, `export interface ${handlersTypeName(kind)} {`);
    for (const [name, constants] of Object.entries(handlers)) {
      lines.push(`  readonly ${name}?: Handler<${valueType(constants)}>;`);
    }
    lines.push('}');
  }
  return `${lines.join('\n')}\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const data = readData();
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT);
  writeFileSync(path.join(OUT, 'handler-types.d.ts'), handlerTypes());
  for (const [name, value] of Object.entries(data)) {
    // JSON.parse of a string literal is faster to load than an object literal.
    writeFileSync(path.join(OUT, `${name}.js`), `export default JSON.parse(${JSON.stringify(JSON.stringify(value))});\n`);
    writeFileSync(path.join(OUT, `${name}.d.ts`), 'declare const data: unknown;\nexport default data;\n');
  }
  console.log(`Bundled ${Object.keys(data).join(', ')} into ${path.relative(process.cwd(), OUT) || '.'}/`);
}
