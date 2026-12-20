// AC-017-11 / AC-BF-09. Tags consume the main build, never edge.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export async function resolveImage({ sha, image, runs, inspect, pause = sleep }) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid source revision');
  for (let attempt = 0; attempt < 56; attempt++) {
    const run = (await runs()).find(
      (r) => r.head_sha === sha && r.head_branch === 'main' && r.event === 'push',
    );
    if (run?.status === 'completed') {
      if (run.conclusion !== 'success') throw new Error('Main release failed. Repair it first.');
      const digest = await inspect(image + ':sha-' + sha);
      if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid image digest');
      return digest;
    }
    await pause(15000);
  }
  throw new Error('Main release missing or timed out. Check the producer and rerun this tag.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, IMAGE: image, GITHUB_OUTPUT } = process.env;
  const run = (cmd, ...args) =>
    execFileSync(cmd, args, { timeout: 20000, encoding: 'utf8' }).trim();
  const url = `repos/${repo}/actions/workflows/release.yml/runs?event=push&branch=main&head_sha=${sha}`;
  const digest = await resolveImage({
    sha,
    image,
    runs: () => JSON.parse(run('gh', 'api', url)).workflow_runs,
    inspect: (ref) =>
      run('docker', 'buildx', 'imagetools', 'inspect', ref, '--format', '{{.Manifest.Digest}}'),
  });
  appendFileSync(GITHUB_OUTPUT, `digest=${digest}\n`);
}
