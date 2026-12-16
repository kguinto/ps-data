// What gets written and how it lands on disk: the entity file format, the
// filename checks, and reading and swapping the whole tree in data/. readTree
// and writeTree are the only functions here that touch the filesystem.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Entry, Table } from './snapshot.ts';

const FILE_ID = /^[a-z0-9]+$/;
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;

/** Throws unless `id` is safe as a filename everywhere: `[a-z0-9]+`, no reserved Windows name. */
export function checkFileId(id: string): void {
  if (!FILE_ID.test(id)) throw new Error(`"${id}" can't be a filename: it isn't [a-z0-9]+`);
  if (RESERVED.test(id)) throw new Error(`"${id}" can't be a filename: it is reserved on Windows`);
}

export interface OutputFile {
  /** Relative to the output directory, with `/` separators. */
  path: string;
  content: string;
}

export const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** One `<dir>/<id>.json` per entry of a versioned table: `{ id, versions }`. */
export function entityFiles(dir: string, table: Table<Entry[]>): OutputFile[] {
  return Object.entries(table).map(([id, versions]) => {
    checkFileId(id);
    return { path: `${dir}/${id}.json`, content: json({ id, versions }) };
  });
}

/** Every file under `dir` by path, with `/` separators. Empty if there is no `dir`. */
export function readTree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    out.set(path.relative(dir, file).split(path.sep).join('/'), readFileSync(file, 'utf8'));
  }
  return out;
}

/**
 * Replaces `dir` with exactly `files`: writes them all to `<dir>.new`, then
 * renames `dir` to `<dir>.old`, `<dir>.new` to `dir`, and deletes `<dir>.old`.
 * A file that is no longer generated leaves nothing behind, and a crash while
 * writing leaves `dir` as it was.
 */
export function writeTree(dir: string, files: readonly OutputFile[]): void {
  const fresh = `${dir}.new`;
  const old = `${dir}.old`;
  if (existsSync(old)) {
    throw new Error(`${old} is left over from an interrupted sync. Check it, delete it and rerun.`);
  }
  rmSync(fresh, { recursive: true, force: true });
  mkdirSync(fresh);
  for (const file of files) {
    if (path.isAbsolute(file.path) || file.path.split('/').includes('..')) {
      throw new Error(`Refusing to write outside ${dir}: ${file.path}`);
    }
    const target = path.join(fresh, ...file.path.split('/'));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, file.content);
  }
  if (existsSync(dir)) renameSync(dir, old);
  renameSync(fresh, dir);
  rmSync(old, { recursive: true, force: true });
}
