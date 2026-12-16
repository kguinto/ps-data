import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { allPages } from '../src/pages.ts';

/** Serves `total` numbers in pages of `size`, counting the requests. */
function listing(total: number, size: number) {
  const state = { calls: 0 };
  const items = Array.from({ length: total }, (_, i) => i);
  const fetchPage = async (page: number) => {
    state.calls++;
    return items.slice((page - 1) * size, page * size);
  };
  return { state, items, fetchPage };
}

describe('allPages', () => {
  it('makes one request when the first page is not full', async () => {
    const { state, items, fetchPage } = listing(2, 3);
    assert.deepEqual(await allPages(fetchPage, 3), items);
    assert.equal(state.calls, 1);
  });
  it('joins pages in order, up to a short or empty one', async () => {
    for (const [total, calls] of [[7, 3], [6, 3]] as const) {
      const { state, items, fetchPage } = listing(total, 3);
      assert.deepEqual(await allPages(fetchPage, 3), items);
      assert.equal(state.calls, calls);
    }
  });
  it('throws at the limit instead of returning part of the list', async () => {
    await assert.rejects(allPages(listing(9, 3).fetchPage, 3, 9), /at most 9 items/);
    assert.equal((await allPages(listing(8, 3).fetchPage, 3, 9)).length, 8);
  });
});
