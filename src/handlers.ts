// Battle-handler data: which `on*` keys the engine reads, what each may hold,
// and how they are grouped into `handlers`. Pure: sync.ts fetches the sources.
//
// Showdown attaches behaviour to an entity through event handlers named
// `on<Event>` (`onResidual`, `onSideResidual`, `onAllyBasePower`…). Most are
// functions, which the snapshot drops. What survives is data the engine reads
// next to them: a handler's scheduling fields, `${handler}Order`,
// `${handler}Priority` and `${handler}SubOrder` (sim/battle.ts,
// `resolvePriority`), and handlers written as constants instead of functions
// (`onCriticalHit: false` on Battle Armor; `runEvent` returns a non-function
// handler as is). These are moved into
// `handlers: { onResidual: { order: 28, subOrder: 3 } }`.
//
// Everything comes from the engine's own type declarations, read with the
// TypeScript parser, never from the spelling of a key:
//
// - Each table's data type comes from its export's annotation
//   (`export const Moves: import('../sim/dex-moves').MoveDataTable`), and the
//   type of every nested object from the declared type of the field holding
//   it (`MoveData.condition: ConditionData`). KIND_TYPES names the data
//   types that can carry handlers; an object of any other type may not.
// - A kind's handlers are the `on*` members of its data types, following
//   `extends`, `Partial`, `Omit`, unions and intersections. Members typed
//   `number` are scheduling fields, members typed `string` are plain data
//   (`onPlate`), and the rest are handlers.
// - The constants a handler may be are the non-function parts of its declared
//   type (`fn | boolean` → boolean), following indexed accesses like
//   `CommonHandlers['ExtResultMove']`.
//
// Any declaration this can't read throws, as does any `on<Capital>` key or
// constant the declarations don't allow where it appears.
import path from 'node:path';
import ts from 'typescript';
import type { Entry, Table } from './snapshot.ts';

/** The sim files that declare the data types and their handlers. */
export const HANDLER_SOURCES = [
  'sim/dex-abilities.ts',
  'sim/dex-conditions.ts',
  'sim/dex-data.ts',
  'sim/dex-items.ts',
  'sim/dex-moves.ts',
  'sim/dex-species.ts',
  'sim/global-types.ts',
] as const;

/**
 * The upstream data types that can carry handlers, by kind. Base tables use
 * the plain type, mod tables the Modded one. A field whose declared type
 * isn't listed here holds no handlers.
 */
export const KIND_TYPES = {
  move: ['MoveData', 'ModdedMoveData'],
  ability: ['AbilityData', 'ModdedAbilityData'],
  item: ['ItemData', 'ModdedItemData'],
  condition: ['ConditionData', 'ModdedConditionData'],
  secondaryEffect: ['SecondaryEffect'],
  hitEffect: ['HitEffect'],
} as const satisfies Record<string, readonly string[]>;

export type Kind = keyof typeof KIND_TYPES;

const GLOBALS = 'sim/global-types.ts';

const KIND_OF_TYPE = new Map<string, Kind>(
  Object.entries(KIND_TYPES).flatMap(([kind, types]) => types.map((t) => [t, kind as Kind] as const)),
);

/** A constant a handler may be: a JSON Schema fragment. */
export type Constant = { type: 'boolean' | 'number' | 'string' } | { const: boolean | number | string };

export interface KindSpec {
  /** Handler name → the constants it may be (empty: functions only). */
  handlers: Map<string, Constant[]>;
  /** `on*` members typed `string`: plain data (`onPlate`). */
  fields: Set<string>;
  /** Other members whose declared type is a kind: `condition` → condition. */
  children: Map<string, Kind>;
}

/** What the engine declares at one commit. */
export interface HandlerSpec {
  kinds: Record<Kind, KindSpec>;
  /** The kind of the entries of a table exported from `file` with type `annotation`, if they have one. */
  tableKind(annotation: string, file: string): Kind | undefined;
}

export interface Handler {
  order?: number;
  priority?: number;
  subOrder?: number;
  /** The handler itself, when upstream writes it as a constant instead of a function. */
  value?: number | boolean | string;
}

const SCHEDULING = [
  ['SubOrder', 'subOrder'],
  ['Order', 'order'],
  ['Priority', 'priority'],
] as const;

// ------------------------------------------------------ reading the types

type Declaration = ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration;
interface Member {
  /** Undefined for a method. */
  type: ts.TypeNode | undefined;
  where: string;
}
type Members = Map<string, Member[]>;

const nameOf = (name: ts.EntityName | ts.Expression): string => {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isQualifiedName(name)) return name.right.text;
  if (ts.isPropertyAccessExpression(name)) return name.name.text;
  throw new Error(`Can't read type name ${name.getText()}`);
};

const memberName = (name: ts.PropertyName | undefined): string | undefined =>
  name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;

function addMember(members: Members, name: string, member: Member): void {
  const list = members.get(name);
  // One declaration reached along several paths (ItemData, and ModdedItemData
  // through Partial<ItemData>) counts once.
  if (!list) members.set(name, [member]);
  else if (!list.some((m) => m.type === member.type && m.where === member.where)) list.push(member);
}

function merge(into: Members, from: Members): Members {
  for (const [name, list] of from) for (const m of list) addMember(into, name, m);
  return into;
}

interface SourceScope {
  /** Top-level declarations, by name. Interfaces may be declared more than once and merge. */
  declarations: Map<string, Declaration[]>;
  /** Imported names: local name → the file and name they come from. */
  imports: Map<string, { file: string; name: string }>;
}

/** `./dex-moves` from `sim/dex-items.ts` → `sim/dex-moves.ts`. */
function resolveModule(from: string, specifier: string): string {
  return `${path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))}.ts`;
}

/**
 * Reads declarations across the sim sources, resolving names as TypeScript
 * does: a file's own top-level declarations, then its imports, then the
 * global declarations of sim/global-types.ts. `import('…').X` types resolve
 * in the named file.
 */
class TypeReader {
  readonly #scopes = new Map<string, SourceScope>();
  readonly #cache = new Map<Declaration, Members>();

  constructor(sources: Readonly<Record<string, string>>) {
    for (const [file, source] of Object.entries(sources)) {
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      const scope: SourceScope = { declarations: new Map(), imports: new Map() };
      for (const statement of sf.statements) {
        if ((ts.isInterfaceDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isTypeAliasDeclaration(statement))
          && statement.name) {
          const list = scope.declarations.get(statement.name.text) ?? [];
          list.push(statement);
          scope.declarations.set(statement.name.text, list);
        } else if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
          const bindings = statement.importClause?.namedBindings;
          if (!bindings || !ts.isNamedImports(bindings)) continue;
          const target = resolveModule(file, statement.moduleSpecifier.text);
          for (const el of bindings.elements) {
            scope.imports.set(el.name.text, { file: target, name: (el.propertyName ?? el.name).text });
          }
        }
      }
      this.#scopes.set(file, scope);
    }
  }

  /** The declarations `name` refers to in `file`. */
  resolve(name: string, file: string): Declaration[] {
    const scope = this.#scopes.get(file);
    if (!scope) throw new Error(`${file} isn't one of the sources read (${[...this.#scopes.keys()].join(', ')})`);
    const own = scope.declarations.get(name);
    if (own) return own;
    const imported = scope.imports.get(name);
    if (imported) return this.resolve(imported.name, imported.file);
    const global = this.#scopes.get(GLOBALS)?.declarations.get(name);
    if (global && file !== GLOBALS) return global;
    throw new Error(`Type ${name} isn't declared in or imported by ${file}`);
  }

  /** The one file that declares `name` at top level; for KIND_TYPES. */
  find(name: string): Declaration[] {
    const found = [...this.#scopes.values()].filter((s) => s.declarations.has(name));
    if (found.length !== 1) throw new Error(`Expected one declaration of ${name}, found ${found.length}`);
    return found[0]!.declarations.get(name)!;
  }

  /** Every member a value of this type can have, with each declared type. */
  membersOfType(node: ts.TypeNode): Members {
    const file = node.getSourceFile().fileName;
    if (ts.isParenthesizedTypeNode(node)) return this.membersOfType(node.type);
    if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
      return node.types.reduce((all, t) => merge(all, this.membersOfType(t)), new Map() as Members);
    }
    if (ts.isTypeLiteralNode(node)) return this.membersOfList(node.members, 'type literal');
    if (ts.isTypeReferenceNode(node)) return this.membersOfReference(nameOf(node.typeName), node.typeArguments, file);
    if (ts.isExpressionWithTypeArguments(node)) {
      return this.membersOfReference(nameOf(node.expression), node.typeArguments, file);
    }
    // `type Ability = import('./dex-abilities').Ability` in global-types.ts.
    if (ts.isImportTypeNode(node) && node.qualifier && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteral(node.argument.literal)) {
      return this.membersOfDeclarations(this.resolve(nameOf(node.qualifier), resolveModule(file, node.argument.literal.text)));
    }
    throw new Error(`Can't read the members of type ${node.getText()}`);
  }

  membersOfReference(name: string, args: readonly ts.TypeNode[] | undefined, file: string): Members {
    if (name === 'Partial' || name === 'Readonly' || name === 'Required') return this.membersOfType(args![0]!);
    if (name === 'Omit') {
      const omitted = new Set(this.stringLiterals(args![1]!));
      const members = this.membersOfType(args![0]!);
      for (const key of omitted) members.delete(key);
      return members;
    }
    if (args?.length) throw new Error(`Can't read generic type ${name}<…> in ${file}`);
    return this.membersOfDeclarations(this.resolve(name, file));
  }

  membersOfDeclarations(declarations: readonly Declaration[]): Members {
    return declarations.reduce((all, d) => merge(all, this.membersOfDeclaration(d)), new Map() as Members);
  }

  membersOfDeclaration(decl: Declaration): Members {
    let members = this.#cache.get(decl);
    if (members) return new Map([...members].map(([k, v]) => [k, [...v]]));
    if (ts.isTypeAliasDeclaration(decl)) {
      if (decl.typeParameters?.length) throw new Error(`Can't read generic type ${decl.name.text}`);
      members = this.membersOfType(decl.type);
    } else {
      members = this.membersOfList(decl.members, decl.name?.text ?? 'class');
      for (const clause of decl.heritageClauses ?? []) {
        // A class's `implements` clauses don't add members.
        if (ts.isClassDeclaration(decl) && clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
        for (const base of clause.types) merge(members, this.membersOfType(base));
      }
    }
    this.#cache.set(decl, members);
    return new Map([...members].map(([k, v]) => [k, [...v]]));
  }

  membersOfList(list: ts.NodeArray<ts.TypeElement | ts.ClassElement>, where: string): Members {
    const members: Members = new Map();
    for (const m of list) {
      const name = memberName(m.name);
      if (!name) continue;
      if (ts.isPropertySignature(m) || ts.isPropertyDeclaration(m)) {
        if (!m.type && /^on[A-Z]/.test(name)) throw new Error(`${where}.${name} has no declared type`);
        addMember(members, name, { type: m.type, where: `${where}.${name}` });
      } else if (ts.isMethodSignature(m) || ts.isMethodDeclaration(m)) {
        addMember(members, name, { type: undefined, where: `${where}.${name}` });
      }
    }
    return members;
  }

  stringLiterals(node: ts.TypeNode): string[] {
    if (ts.isParenthesizedTypeNode(node)) return this.stringLiterals(node.type);
    if (ts.isUnionTypeNode(node)) return node.types.flatMap((t) => this.stringLiterals(t));
    if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) return [node.literal.text];
    throw new Error(`Expected string literals, got ${node.getText()}`);
  }

  /** The constants a handler's declared type allows: its non-function parts. */
  constants(node: ts.TypeNode | undefined, where: string): Constant[] {
    if (!node) return []; // a method
    if (ts.isParenthesizedTypeNode(node)) return this.constants(node.type, where);
    if (ts.isFunctionTypeNode(node)) return [];
    if (ts.isUnionTypeNode(node)) return node.types.flatMap((t) => this.constants(t, where));
    if (node.kind === ts.SyntaxKind.BooleanKeyword) return [{ type: 'boolean' }];
    if (node.kind === ts.SyntaxKind.StringKeyword) return [{ type: 'string' }];
    if (node.kind === ts.SyntaxKind.NumberKeyword) return [{ type: 'number' }];
    if (ts.isLiteralTypeNode(node)) {
      const lit = node.literal;
      if (lit.kind === ts.SyntaxKind.TrueKeyword) return [{ const: true }];
      if (lit.kind === ts.SyntaxKind.FalseKeyword) return [{ const: false }];
      if (ts.isStringLiteral(lit)) return [{ const: lit.text }];
      if (ts.isNumericLiteral(lit)) return [{ const: Number(lit.text) }];
      if (ts.isPrefixUnaryExpression(lit) && lit.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(lit.operand)) {
        return [{ const: -Number(lit.operand.text) }];
      }
    }
    if (ts.isIndexedAccessTypeNode(node) && ts.isTypeReferenceNode(node.objectType) && ts.isLiteralTypeNode(node.indexType)
      && ts.isStringLiteral(node.indexType.literal)) {
      const key = node.indexType.literal.text;
      const found = this.membersOfType(node.objectType).get(key);
      if (!found) throw new Error(`${where}: ${node.getText()} doesn't exist`);
      return found.flatMap((m) => this.constants(m.type, `${where} → ${m.where}`));
    }
    throw new Error(`${where}: can't read handler type ${node.getText()}`);
  }

  /** The kinds a field's declared type refers to, ignoring null, undefined and arrays. */
  kindsOf(node: ts.TypeNode | undefined): Set<Kind | undefined> {
    const out = new Set<Kind | undefined>();
    const visit = (t: ts.TypeNode): void => {
      if (ts.isParenthesizedTypeNode(t)) return visit(t.type);
      if (ts.isUnionTypeNode(t)) return t.types.forEach(visit);
      if (ts.isArrayTypeNode(t)) return visit(t.elementType);
      if (t.kind === ts.SyntaxKind.UndefinedKeyword) return;
      if (ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword) return;
      if (ts.isTypeReferenceNode(t)) out.add(KIND_OF_TYPE.get(nameOf(t.typeName)));
      else if (ts.isImportTypeNode(t) && t.qualifier) out.add(KIND_OF_TYPE.get(nameOf(t.qualifier)));
      else out.add(undefined);
    };
    if (node) visit(node);
    return out;
  }
}

function dedupe(constants: Constant[]): Constant[] {
  const seen = new Map(constants.map((c) => [JSON.stringify(c), c]));
  return [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, c]) => c);
}

function schedulingField(
  key: string,
  handlers: ReadonlyMap<string, unknown>,
): { handler: string; field: 'order' | 'priority' | 'subOrder' } | undefined {
  for (const [suffix, field] of SCHEDULING) {
    if (key.endsWith(suffix) && handlers.has(key.slice(0, -suffix.length))) {
      return { handler: key.slice(0, -suffix.length), field };
    }
  }
  return undefined;
}

function kindSpec(reader: TypeReader, kind: Kind): KindSpec {
  const members: Members = new Map();
  for (const type of KIND_TYPES[kind]) merge(members, reader.membersOfDeclarations(reader.find(type)));
  const handlers = new Map<string, Constant[]>();
  const fields = new Set<string>();
  const numeric: string[] = [];
  const children = new Map<string, Kind>();
  for (const [name, list] of members) {
    if (!/^on[A-Z]/.test(name)) {
      const kinds = new Set(list.flatMap((m) => [...reader.kindsOf(m.type)]));
      kinds.delete(undefined);
      if (kinds.size > 1) throw new Error(`${kind}.${name} is declared as more than one kind: ${[...kinds].join(', ')}`);
      const [child] = kinds;
      if (child) children.set(name, child);
      continue;
    }
    const keyword = (m: Member) => m.type?.kind;
    if (list.every((m) => keyword(m) === ts.SyntaxKind.NumberKeyword)) numeric.push(name);
    else if (list.every((m) => keyword(m) === ts.SyntaxKind.StringKeyword)) fields.add(name);
    else if (list.some((m) => keyword(m) === ts.SyntaxKind.NumberKeyword || keyword(m) === ts.SyntaxKind.StringKeyword)) {
      throw new Error(`${kind}.${name} is declared both as a handler and as data: ${list.map((m) => m.where).join(', ')}`);
    } else {
      handlers.set(name, dedupe(list.flatMap((m) => reader.constants(m.type, m.where))));
    }
  }
  const stray = numeric.filter((key) => !schedulingField(key, handlers));
  if (stray.length) throw new Error(`${kind}: numeric members that aren't a handler's Order/SubOrder/Priority: ${stray.join(', ')}`);
  for (const name of handlers.keys()) {
    const scheduling = schedulingField(name, handlers);
    if (scheduling) throw new Error(`${kind}: "${name}" is both a handler and ${scheduling.handler}'s ${scheduling.field}`);
  }
  return { handlers, fields, children };
}

/** Reads every kind's handlers from the sim sources (HANDLER_SOURCES). */
export function readHandlerSpec(sources: Readonly<Record<string, string>>): HandlerSpec {
  const reader = new TypeReader(sources);
  const kinds = Object.fromEntries(
    (Object.keys(KIND_TYPES) as Kind[]).map((kind) => [kind, kindSpec(reader, kind)]),
  ) as Record<Kind, KindSpec>;
  return {
    kinds,
    tableKind(annotation, file) {
      const where = file;
      const sf = ts.createSourceFile('annotation.ts', `type T = ${annotation};`, ts.ScriptTarget.Latest, true);
      const alias = sf.statements[0];
      if (!alias || !ts.isTypeAliasDeclaration(alias)) throw new Error(`${where}: can't read annotation ${annotation}`);
      // `import('../sim/dex-moves').MoveDataTable`, relative to the data file.
      const table = alias.type;
      if (!ts.isImportTypeNode(table) || !table.qualifier || !ts.isLiteralTypeNode(table.argument)
        || !ts.isStringLiteral(table.argument.literal)) {
        throw new Error(`${where}: expected an import('…') type, got ${annotation}`);
      }
      const name = nameOf(table.qualifier);
      // `interface MoveDataTable { [moveid: IDEntry]: MoveData }`
      const kinds = new Set<Kind | undefined>();
      for (const decl of reader.resolve(name, resolveModule(file, table.argument.literal.text))) {
        if (!ts.isInterfaceDeclaration(decl)) throw new Error(`${where}: ${name} isn't an interface`);
        const index = decl.members.find(ts.isIndexSignatureDeclaration);
        if (!index || decl.members.length !== 1) throw new Error(`${where}: ${name} isn't a table of entries`);
        for (const k of reader.kindsOf(index.type)) kinds.add(k);
      }
      if (kinds.size !== 1) throw new Error(`${where}: ${name}'s entries are of several kinds`);
      return [...kinds][0];
    },
  };
}

/**
 * The type annotation on `export const <exportName>` in a data file:
 * `import('../sim/dex-moves').MoveDataTable`.
 */
export function exportAnnotation(source: string, exportName: string, file: string): string {
  const match = new RegExp(`^export const ${exportName}: ([^=\\n]+?) = `, 'm').exec(source);
  if (!match) throw new Error(`${file} has no annotated \`export const ${exportName}\``);
  return match[1]!;
}

// ------------------------------------------------------------ grouping

const isPlainObject = (v: unknown): v is Entry => typeof v === 'object' && v !== null && !Array.isArray(v);

function fits(value: unknown, constants: readonly Constant[]): boolean {
  return constants.some((c) => ('type' in c ? typeof value === c.type : value === c.const));
}

/**
 * Moves every handler key of `value` into a `handlers` object on the object
 * that held it, keyed by handler name and sorted, checking each against the
 * declarations for the object's kind. Recurses into nested objects with the
 * kind of the field holding them (`condition` → condition); an object
 * whose type isn't a kind may not have handlers.
 *
 * Functions and `undefined` are left alone (serialising drops them), and so
 * are declared data fields like `onPlate`. Throws on any other `on<Capital>`
 * key, on a constant the handler's declared type doesn't allow, and on a
 * non-integer scheduling value. Returns a new value; `value` isn't modified.
 */
export function groupHandlers<T>(value: T, spec: HandlerSpec, kind: Kind | undefined, where = ''): T {
  if (Array.isArray(value)) return value.map((v, i) => groupHandlers(v, spec, kind, `${where}[${i}]`)) as T;
  if (!isPlainObject(value)) return value;
  if ('handlers' in value) throw new Error(`${where || 'entry'} already has a "handlers" key`);
  const k = kind && spec.kinds[kind];
  const out: Entry = {};
  const grouped: Record<string, Handler> = {};
  for (const [key, v] of Object.entries(value)) {
    const path = where ? `${where}.${key}` : key;
    // Functions are code; `undefined` removes an inherited handler (`onEnd:
    // undefined, // no inherit`). Serialising drops both: the engine sees no data.
    if (typeof v === 'function' || v === undefined) {
      out[key] = v;
      continue;
    }
    if (!/^on[A-Z]/.test(key) || k?.fields.has(key)) {
      out[key] = groupHandlers(v, spec, k?.children.get(key), path);
      continue;
    }
    if (!k) throw new Error(`${path}: ${where || 'this'} isn't of a type that has handlers`);
    const scheduling = schedulingField(key, k.handlers);
    if (scheduling) {
      if (!Number.isInteger(v)) throw new Error(`${path} should be an integer, got ${JSON.stringify(v)}`);
      (grouped[scheduling.handler] ??= {})[scheduling.field] = v as number;
      continue;
    }
    const constants = k.handlers.get(key);
    if (!constants) throw new Error(`${path} is not a handler or field the engine declares for ${kind}`);
    if (!fits(v, constants)) {
      throw new Error(`${path} is ${JSON.stringify(v)}, but ${kind}.${key} may only be ${JSON.stringify(constants)}`);
    }
    (grouped[key] ??= {}).value = v as number | boolean | string;
  }
  const sorted = Object.keys(grouped).sort();
  if (sorted.length) {
    // Fixed field order, so the JSON reads the same everywhere.
    out.handlers = Object.fromEntries(
      sorted.map((name) => {
        const h = grouped[name]!;
        return [
          name,
          {
            ...(h.order !== undefined && { order: h.order }),
            ...(h.priority !== undefined && { priority: h.priority }),
            ...(h.subOrder !== undefined && { subOrder: h.subOrder }),
            ...(h.value !== undefined && { value: h.value }),
          },
        ];
      }),
    );
  }
  return out as T;
}

/** groupHandlers over every entry of a table of `kind`. */
export function groupTableHandlers(table: Table, spec: HandlerSpec, kind: Kind | undefined): Table {
  return Object.fromEntries(Object.entries(table).map(([id, entry]) => [id, groupHandlers(entry, spec, kind, id)]));
}

// -------------------------------------------------------------- output

/**
 * data/handlers.json: every kind's handlers and the constants each may be,
 * merged across the specs of every commit the output was built from, so the
 * packages' types accept every version. Sorted.
 */
export function handlersFile(specs: readonly HandlerSpec[]): Record<string, unknown> {
  const kinds: Record<string, unknown> = {};
  for (const kind of Object.keys(KIND_TYPES) as Kind[]) {
    const handlers = new Map<string, Constant[]>();
    const fields = new Set<string>();
    const children = new Map<string, Kind>();
    for (const spec of specs) {
      const k = spec.kinds[kind];
      for (const [name, constants] of k.handlers) handlers.set(name, dedupe([...(handlers.get(name) ?? []), ...constants]));
      for (const f of k.fields) fields.add(f);
      for (const [name, child] of k.children) {
        if (children.has(name) && children.get(name) !== child) throw new Error(`${kind}.${name} changes kind between commits`);
        children.set(name, child);
      }
    }
    kinds[kind] = {
      types: KIND_TYPES[kind],
      children: Object.fromEntries([...children].sort(([a], [b]) => (a < b ? -1 : 1))),
      fields: [...fields].sort(),
      handlers: Object.fromEntries([...handlers].sort(([a], [b]) => (a < b ? -1 : 1))),
    };
  }
  return kinds;
}
