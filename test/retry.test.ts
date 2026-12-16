import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HttpError, withRetry } from '../src/retry.ts';

/** A request that fails with each error in turn, then succeeds. */
function failing(...errors: Error[]) {
  const state = { calls: 0 };
  const request = async () => {
    const error = errors[state.calls++];
    if (error) throw error;
    return 'ok';
  };
  return { state, request };
}

describe('withRetry', () => {
  it('repeats after server errors and dropped connections', async () => {
    const { state, request } = failing(new HttpError(502, 'bad gateway'), new TypeError('fetch failed'));
    assert.equal(await withRetry(request, [0, 0]), 'ok');
    assert.equal(state.calls, 3);
  });
  it('throws the last error when every attempt fails', async () => {
    const { state, request } = failing(new HttpError(500, 'one'), new HttpError(503, 'two'));
    await assert.rejects(withRetry(request, [0]), /two/);
    assert.equal(state.calls, 2);
  });
  it('does not repeat client errors, rate limits or other errors', async () => {
    for (const error of [new HttpError(404, 'no'), new HttpError(403, 'no'), new HttpError(429, 'no'), new Error('no')]) {
      const { state, request } = failing(error);
      await assert.rejects(withRetry(request, [0, 0]), /no/);
      assert.equal(state.calls, 1);
    }
  });
});
