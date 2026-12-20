import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveImage } from './resolve-image.mjs';

const sha = 'a'.repeat(40);
const digest = 'sha256:' + 'b'.repeat(64);
const success = {
  head_sha: sha,
  head_branch: 'main',
  event: 'push',
  status: 'completed',
  conclusion: 'success',
};
const options = {
  sha,
  image: 'demo',
  runs: () => [success],
  pause: async () => {},
  inspect(ref) {
    assert.equal(ref, 'demo:sha-' + sha);
    return digest;
  },
};
test('AC-018-12: early, late and repeated tags reuse the exact main digest', async () => {
  const queue = [
    [],
    [{ ...success, head_sha: 'f'.repeat(40) }],
    [{ ...success, status: 'queued' }],
    [success],
  ];
  assert.equal(await resolveImage({ ...options, runs: () => queue.shift() }), digest);
  assert.equal(await resolveImage(options), digest);
});
test('failed or missing producer and malformed digest stop publication', async () => {
  await assert.rejects(
    resolveImage({ ...options, runs: () => [{ ...success, conclusion: 'failure' }] }),
    /failed/,
  );
  await assert.rejects(resolveImage({ ...options, runs: () => [] }), /timed out/);
  await assert.rejects(resolveImage({ ...options, inspect: () => 'edge' }), /Invalid image/);
});
