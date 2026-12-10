#!/usr/bin/env node
// Waits for a GitHub Actions workflow run on a commit to finish successfully
// before deploying (spec 016). Handles both manual dispatches started while CI
// or Release is still running and automatic workflow_run triggers when Release
// completes ahead of CI.
//
// Usage: node deploy/scripts/wait-for-workflow.mjs --repo <owner/repo>
//          --workflow <ci.yml> --sha <commit> [--event push]
//          [--timeout-sec 900] [--interval-sec 15] [--missing-grace-sec 30]
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const ACTIVE_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index].replace(/^--/, '');
  args.set(key, process.argv[index + 1] ?? '');
}

const repo = args.get('repo') || process.env.GITHUB_REPOSITORY || '';
const workflow = args.get('workflow') || '';
const sha = args.get('sha') || '';
const event = args.get('event') || 'push';
const timeoutSec = Number(args.get('timeout-sec') || 900);
const intervalSec = Number(args.get('interval-sec') || 15);
const missingGraceSec = Number(args.get('missing-grace-sec') || 30);

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

if (!repo || !workflow || !sha) {
  fail('Usage: wait-for-workflow.mjs --repo <owner/repo> --workflow <file.yml> --sha <commit>');
}
if (
  !Number.isFinite(timeoutSec) ||
  timeoutSec < 0 ||
  !Number.isFinite(intervalSec) ||
  intervalSec < 0 ||
  !Number.isFinite(missingGraceSec) ||
  missingGraceSec < 0
) {
  fail('timeout-sec, interval-sec and missing-grace-sec must be non-negative numbers.');
}

function listRuns() {
  const endpoint = `repos/${repo}/actions/workflows/${workflow}/runs?head_sha=${encodeURIComponent(sha)}&event=${encodeURIComponent(event)}&per_page=10`;
  const result = spawnSync('gh', ['api', endpoint], { encoding: 'utf8' });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || 'gh api failed').trim();
    fail(`Could not query ${workflow} runs for ${sha}: ${detail}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    fail(`Invalid JSON returned by gh api for ${workflow} on ${sha}.`);
  }
  return Array.isArray(parsed?.workflow_runs) ? parsed.workflow_runs : [];
}

const startedAt = Date.now();
const timeoutMs = timeoutSec * 1000;
const intervalMs = intervalSec * 1000;
const missingGraceMs = missingGraceSec * 1000;

for (;;) {
  const runs = listRuns();
  const succeeded = runs.find((run) => run.status === 'completed' && run.conclusion === 'success');
  if (succeeded) {
    const ref = succeeded.html_url || `run #${succeeded.id}`;
    console.log(`ok  ${workflow} for ${sha} succeeded (${ref}).`);
    process.exit(0);
  }

  const elapsedMs = Date.now() - startedAt;
  const active = runs.find((run) => ACTIVE_STATUSES.has(run.status));
  if (active) {
    if (elapsedMs >= timeoutMs) {
      fail(
        `Timed out after ${timeoutSec}s waiting for ${workflow} on ${sha} (last status: '${active.status}').`,
      );
    }
    console.log(
      `wait  ${workflow} for ${sha} is '${active.status}' (run ${active.id ?? 'unknown'}); polling in ${intervalSec}s...`,
    );
    await delay(intervalMs);
    continue;
  }

  if (runs.length === 0) {
    if (elapsedMs < missingGraceMs && elapsedMs < timeoutMs) {
      console.log(
        `wait  No ${workflow} ${event} run registered yet for ${sha}; polling in ${intervalSec}s...`,
      );
      await delay(intervalMs);
      continue;
    }
    fail(
      `No ${workflow} ${event} run found for ${sha}. Wait for main workflows to start or deploy a commit whose ${workflow} run passed.`,
    );
  }

  const latest = runs[0];
  const conclusion = latest.conclusion || latest.status || 'unknown';
  fail(
    `${workflow} for ${sha} finished with '${conclusion}', not 'success'. Deploy a commit whose ${workflow} run on main passed.`,
  );
}
