// Patch ids and the ranges the sync writes, without a semver dependency.
// The grammar is exactly what the sync emits: `*`, or comparators `<id`,
// `<=id`, `>id`, `>=id`, `=id` (or a bare id) separated by spaces, with sets
// joined by ` || `. Anything else throws, so a new kind of range can't be
// misread.
import type { PatchId, PatchRange } from './types.ts';

const PATCH_ID = /^(\d{4})\.([1-9]|1[0-2])\.([1-9]|[12]\d|3[01])$/;

/** Whether `id` is a patch id: `YYYY.M.D`, no leading zeros. */
export function isPatchId(id: string): boolean {
  return PATCH_ID.test(id);
}

function parts(id: PatchId): [number, number, number] {
  const m = PATCH_ID.exec(id);
  if (!m) throw new Error(`Not a patch id (YYYY.M.D): "${id}"`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Orders patch ids by date: negative if `a` is older, 0 if equal, positive if newer. */
export function comparePatchIds(a: PatchId, b: PatchId): number {
  const pa = parts(a);
  const pb = parts(b);
  return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
}

const COMPARATOR = /^(<=|>=|<|>|=)?(.+)$/;

/** Whether patch `id` falls in `range`. */
export function satisfies(id: PatchId, range: PatchRange): boolean {
  parts(id);
  return range.split(' || ').some((set) => {
    const comparators = set.trim().split(/\s+/);
    if (comparators.length === 1 && comparators[0] === '*') return true;
    return comparators.every((c) => {
      const m = COMPARATOR.exec(c);
      if (!m || !isPatchId(m[2]!)) throw new Error(`Can't read patch range "${range}"`);
      const cmp = comparePatchIds(id, m[2]!);
      switch (m[1]) {
        case '<': return cmp < 0;
        case '<=': return cmp <= 0;
        case '>': return cmp > 0;
        case '>=': return cmp >= 0;
        default: return cmp === 0;
      }
    });
  });
}
