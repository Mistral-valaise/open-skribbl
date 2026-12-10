import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * Tests of the deployment tooling (spec 016): the preflight against a
 * scripted `oc`, and the workflow's rules read from its YAML. No cluster is
 * contacted.
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(`${root}${path}`, 'utf8');
const CHART = 'deploy/helm/kritzel';
const OBS_CHART = 'deploy/helm/kritzel-observability';

/** An `oc` that answers from a script, so every refusal can be provoked. */
const fakeBin = mkdtempSync(join(tmpdir(), 'kritzel-fake-oc-'));
writeFileSync(
  join(fakeBin, 'oc'),
  `#!/bin/sh
# Scenario in FAKE_OC: ok | token | unreachable | namespace | permission | quota
case "$1 $2" in
  "whoami ")
    if [ "$FAKE_OC" = token ]; then
      echo "error: You must be logged in to the server (Unauthorized)" >&2; exit 1
    fi
    if [ "$FAKE_OC" = unreachable ]; then
      echo "dial tcp: lookup api.example.invalid: no such host" >&2; exit 1
    fi
    echo demo-user ;;
  "get namespace")
    if [ "$FAKE_OC" = namespace ]; then
      echo 'Error from server (NotFound): namespaces "other" not found' >&2; exit 1
    fi
    echo "$3" ;;
  "auth can-i")
    if [ "$FAKE_OC" = permission ] && [ "$4" = routes.route.openshift.io ]; then echo no; else echo yes; fi ;;
  "get pods")
    if [ "$FAKE_OC" = pods-denied ]; then echo Forbidden >&2; exit 1; fi
    if [ "$FAKE_OC" = pods-invalid ]; then echo '{"items":{}}'; exit 0; fi
    if [ "$FAKE_OC" = pods-item-invalid ]; then echo '{"items":[{"status":{"phase":"Running"}}]}'; exit 0; fi
    echo '{"items":[]}' ;;
  "get resourcequota")
    if [ "$FAKE_OC" = quota-denied ]; then echo Forbidden >&2; exit 1; fi
    if [ "$FAKE_OC" = quota-invalid ]; then echo '{"items":{}}'; exit 0; fi
    if [ "$FAKE_OC" = quota-item-invalid ]; then echo '{"items":[{}]}'; exit 0; fi
    if [ "$FAKE_OC" = quota-quantity-invalid ]; then echo '{"items":[{"metadata":{"name":"bad"},"status":{"hard":{"requests.cpu":"nonsense"}}}]}'; exit 0; fi
    if [ "$FAKE_OC" = quota ]; then cpu=500m; else cpu=3; fi
    case "$FAKE_OC" in
      quota-nano) cpu=3000000000n ;;
      quota-micro) cpu=3000000u ;;
      quota-exponent) cpu=3e0 ;;
    esac
    cat <<JSON
{"items":[
 {"metadata":{"name":"compute-build"},"spec":{"scopes":["Terminating"]},
  "status":{"hard":{"requests.cpu":"10m"},"used":{"requests.cpu":"0"}}},
 {"metadata":{"name":"compute-deploy"},"spec":{"scopes":["NotTerminating"]},
  "status":{"hard":{"requests.cpu":"$cpu","requests.memory":"30Gi","limits.cpu":"30","limits.memory":"30Gi"},
            "used":{"requests.cpu":"0","requests.memory":"0","limits.cpu":"0","limits.memory":"0"}}},
 {"metadata":{"name":"storage"},"spec":{},
  "status":{"hard":{"limits.ephemeral-storage":"15Gi","requests.ephemeral-storage":"15Gi"},
            "used":{"limits.ephemeral-storage":"0","requests.ephemeral-storage":"0"}}}
]}
JSON
    ;;
  "get limitrange")
    if [ "$FAKE_OC" = limits-denied ]; then echo Forbidden >&2; exit 1; fi
    if [ "$FAKE_OC" = limits-invalid ]; then echo 'not json'; exit 0; fi
    if [ "$FAKE_OC" = limits-item-invalid ]; then echo '{"items":[{}]}'; exit 0; fi
    if [ "$FAKE_OC" = limits-quantity-invalid ]; then echo '{"items":[{"spec":{"limits":[{"type":"Container","max":{"cpu":"NaN"}}]}}]}'; exit 0; fi
    echo '{"items":[{"spec":{"limits":[{"type":"Container","default":{"cpu":"1","memory":"1000Mi"}}]}}]}' ;;
  *)
    echo "unexpected oc call: $*" >&2; exit 64 ;;
esac
`,
);
chmodSync(join(fakeBin, 'oc'), 0o755);

const manifests = join(fakeBin, 'rendered.yaml');
const obsRendered = spawnSync(
  'helm',
  [
    'template',
    'kritzel-obs',
    OBS_CHART,
    '-f',
    `${OBS_CHART}/values-demo.yaml`,
    '--set-string',
    'grafana.admin.existingSecret=kritzel-grafana',
  ],
  { cwd: root, encoding: 'utf8' },
);
const rendered = spawnSync(
  'helm',
  [
    'template',
    'kritzel',
    CHART,
    '-f',
    `${CHART}/values-demo.yaml`,
    '--set',
    `image.digest=sha256:${'a'.repeat(64)}`,
  ],
  { cwd: root, encoding: 'utf8' },
);
writeFileSync(manifests, `${obsRendered.stdout}\n---\n${rendered.stdout}`);

function preflight(scenario: string, ...extra: string[]) {
  const result = spawnSync(
    'node',
    [
      'deploy/scripts/preflight.mjs',
      '--namespace',
      'demo-dev',
      ...(extra.includes('--manifests') ? [] : ['--manifests', manifests]),
      ...extra,
    ],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${fakeBin}${delimiter}${process.env.PATH}`, FAKE_OC: scenario },
    },
  );
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('preflight (spec 016)', () => {
  it.each(['quota-nano', 'quota-micro', 'quota-exponent'])(
    'AC-016-30: accepts valid Kubernetes quantity notation (%s)',
    (scenario) => {
      const result = preflight(scenario);
      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain('requests 925m CPU');
    },
  );

  it.each([
    ['pods-denied', 'pods'],
    ['pods-invalid', 'pods'],
    ['pods-item-invalid', 'pods'],
    ['quota-denied', 'resourcequota'],
    ['quota-invalid', 'resourcequota'],
    ['quota-item-invalid', 'resourcequota'],
    ['quota-quantity-invalid', 'resourcequota'],
    ['limits-denied', 'limitrange'],
    ['limits-invalid', 'limitrange'],
    ['limits-item-invalid', 'limitrange'],
    ['limits-quantity-invalid', 'limitrange'],
  ])('AC-016-30: refuses an incomplete cluster read (%s)', (scenario, resource) => {
    const result = preflight(scenario);
    expect(result.status).toBe(1);
    expect(result.output).toContain(`cannot read ${resource}`);
    expect(result.output).toContain('What to do:');
    expect(result.output).not.toContain('Preflight passed');
  });

  it.each([
    ['empty', ''],
    ['comments', '# helm rendering failed\n---\n'],
    ['invalid', 'spec: ['],
    ['no-workloads', 'apiVersion: v1\nkind: Service\nmetadata: {name: demo}\n'],
    [
      'invalid-workload',
      'kind: Deployment\nmetadata: {name: demo}\nspec: {template: {spec: {containers: []}}}\n',
    ],
  ])('AC-016-30: refuses unusable manifest input (%s)', (name, yaml) => {
    const path = join(fakeBin, `${name}.yaml`);
    writeFileSync(path, yaml);
    const result = preflight('ok', '--manifests', path);
    expect(result.status).toBe(1);
    expect(result.output).toContain('cannot check manifests');
    expect(result.output).toContain('What to do:');
    expect(result.output).not.toContain('Preflight passed');
  });

  it('AC-016-30: explains an unreadable manifest file', () => {
    const result = preflight('ok', '--manifests', join(fakeBin, 'missing.yaml'));
    expect(result.status).toBe(1);
    expect(result.output).toContain('cannot check manifests');
    expect(result.output).toContain('What to do:');
  });

  it('AC-016-19: passes when login, namespace, permissions and quota hold', () => {
    expect(obsRendered.status, obsRendered.stderr).toBe(0);
    expect(rendered.status, rendered.stderr).toBe(0);
    const result = preflight('ok');
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('Preflight passed. Nothing was changed.');
    expect(result.output).toContain('requests 925m CPU, 1328Mi memory');
  });

  it('AC-016-19: a rejected token is named, with how to renew it', () => {
    const result = preflight('token');
    expect(result.status).toBe(1);
    expect(result.output).toContain('the cluster rejected the token');
    expect(result.output).toContain('OPENSHIFT_TOKEN');
  });

  it('AC-016-19: an unreachable cluster is told apart from a bad token', () => {
    const result = preflight('unreachable');
    expect(result.status).toBe(1);
    expect(result.output).toContain('the cluster could not be reached');
    expect(result.output).toContain('OPENSHIFT_SERVER');
  });

  it('AC-016-19: a wrong namespace is named, and none is created', () => {
    const result = preflight('namespace');
    expect(result.status).toBe(1);
    expect(result.output).toContain('the namespace "demo-dev" does not exist');
    expect(result.output).toContain('never creates a namespace');
  });

  it('AC-016-19: a missing permission lists what is missing', () => {
    const result = preflight('permission');
    expect(result.status).toBe(1);
    expect(result.output).toContain('create routes.route.openshift.io');
    expect(result.output).toContain('No cluster-wide right is needed');
  });

  it('AC-016-19: an insufficient quota says how much is needed and how much is free', () => {
    const result = preflight('quota');
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      'requests.cpu: needs 925m, 500m free of 500m (quota compute-deploy)',
    );
    expect(result.output).toContain('Nothing was changed');
    // The quota for builds and jobs does not apply to Deployments.
    expect(result.output).not.toContain('compute-build');
  });
});

describe('deployment workflow (spec 016)', () => {
  const path = '.github/workflows/deploy-openshift-demo.yml';
  const text = read(path);
  const workflow = parse(text) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    concurrency: { group: string; 'cancel-in-progress': boolean };
    jobs: Record<
      string,
      {
        if?: string;
        environment?: string | { name: string };
        permissions?: Record<string, string>;
        steps: { name?: string; uses?: string; run?: string; env?: Record<string, string> }[];
      }
    >;
  };
  const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);
  const scripts = [
    text,
    read('deploy/scripts/preflight.mjs'),
    read('deploy/scripts/verify.mjs'),
    read('deploy/scripts/deploy.sh'),
    read('deploy/scripts/wait-for-workflow.mjs'),
  ];

  it('AC-016-17: started by hand or after Release on main, never for pull requests', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['workflow_dispatch', 'workflow_run']);
    expect(workflow.on.workflow_run).toMatchObject({
      workflows: ['Release'],
      types: ['completed'],
      branches: ['main'],
    });
    expect(text).not.toMatch(/pull_request/);
    expect(text).toContain("vars.DEPLOY_DEMO_ON_MAIN == 'true'");
    expect(text).toContain("github.event.workflow_run.conclusion == 'success'");
  });

  it('AC-016-17: read-only permissions, the dev environment, one run at a time', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    for (const job of Object.values(workflow.jobs)) {
      for (const scope of Object.values(job.permissions ?? {})) expect(scope).toBe('read');
    }
    const deploy = workflow.jobs.deploy!;
    expect(deploy.environment).toEqual({ name: 'dev', url: expect.any(String) });
    // One environment is one namespace: its deployments never overlap and are never cut short.
    expect(workflow.concurrency.group).toBe('deploy-openshift-demo-dev');
    expect(workflow.concurrency['cancel-in-progress']).toBe(false);
  });

  it('AC-016-17: uses exactly the documented secrets and variables', () => {
    const secrets = new Set([...text.matchAll(/secrets\.([A-Z_]+)/g)].map((match) => match[1]));
    expect([...secrets].sort()).toEqual(['GRAFANA_ADMIN_PASSWORD', 'OPENSHIFT_TOKEN']);
    const variables = new Set([...text.matchAll(/vars\.([A-Z_]+)/g)].map((match) => match[1]));
    expect([...variables].sort()).toEqual([
      'DEPLOY_DEMO_ON_MAIN',
      'OPENSHIFT_NAMESPACE',
      'OPENSHIFT_SERVER',
    ]);
  });

  it('AC-016-18: third-party actions are pinned to a commit, tools to a checksum', () => {
    const uses = steps.map((step) => step.uses).filter((value): value is string => Boolean(value));
    expect(uses.length).toBeGreaterThan(2);
    for (const action of uses) {
      if (action.startsWith('./')) continue;
      expect(action, action).toMatch(/@[0-9a-f]{40}$/);
    }
    expect(uses).toContain('./.github/actions/setup-helm');
    expect(text).toMatch(/OC_VERSION: '?\d+\.\d+\.\d+/);
    expect(text).toContain('sha256sum --check');
    const setupHelm = read('.github/actions/setup-helm/action.yml');
    expect(setupHelm).toMatch(/HELM_VERSION: '?v\d+\.\d+\.\d+/);
    expect(setupHelm).toContain('sha256sum --check');
  });

  it('AC-016-18: no script traces its commands or prints a credential', () => {
    for (const script of scripts) {
      expect(script).not.toMatch(/set -[a-z]*x/);
      // Naming a secret in a message is fine; printing its value is not.
      expect(script).not.toMatch(
        /(echo|printf|console\.log)[^\n|]*\$\{?(OPENSHIFT_TOKEN|GRAFANA_ADMIN_PASSWORD)\b[^\n|]*$/m,
      );
      expect(script).not.toMatch(/cat [^\n]*KUBECONFIG/);
      expect(script).not.toContain('--insecure-skip-tls-verify');
      expect(script).not.toContain('oc whoami -t');
    }
    // The token reaches oc through the environment, never the command line.
    expect(text).not.toMatch(/--token[= ]\$\{\{/);
    expect(text).toContain('KUBECONFIG="$RUNNER_TEMP/kubeconfig"');
    expect(text).toContain('rm -f "$RUNNER_TEMP/kubeconfig"');
  });

  it('AC-016-18: the workflow file is one GitHub accepts', () => {
    // The runner context does not exist where a job's env is evaluated; GitHub
    // rejects the whole file for it, and only once it is on the default branch.
    for (const [name, job] of Object.entries(workflow.jobs)) {
      const env = (job as { env?: Record<string, string> }).env ?? {};
      for (const [key, value] of Object.entries(env)) {
        expect(String(value), `${name}.env.${key}`).not.toMatch(/\$\{\{[^}]*\brunner\./);
      }
    }
    expect(String(workflow.concurrency.group)).not.toMatch(/runner\.|secrets\./);
    // CI lints every workflow with actionlint, pinned by digest.
    expect(read('.github/workflows/ci.yml')).toMatch(
      /rhysd\/actionlint:[\d.]+@sha256:[0-9a-f]{64}/,
    );
  });

  it('AC-016-20: deploys by digest with wait, timeout and rollback, always inside the namespace', () => {
    const deploy = read('deploy/scripts/deploy.sh');
    expect(deploy).toContain('helm upgrade --install');
    for (const flag of [
      '--wait',
      '--timeout',
      '--rollback-on-failure',
      '--namespace "$NAMESPACE"',
    ]) {
      expect(deploy, flag).toContain(flag);
    }
    expect(deploy).toContain('image.digest=');
    expect(deploy).toMatch(/sha256:\[0-9a-f\]\{64\}/);
    // Every oc and helm call that touches the cluster names the namespace.
    for (const script of [
      deploy,
      read('deploy/scripts/verify.mjs'),
      read('deploy/scripts/preflight.mjs'),
    ]) {
      const calls = [
        ...script.matchAll(
          /^.*\b(?:oc|helm) (?:get|apply|create|delete|rollout|exec|upgrade|status|logs|adm|scale|port-forward)\b.*$/gm,
        ),
      ].map((match) => match[0]);
      for (const call of calls) expect(call, call).toMatch(/namespace|NAMESPACE/);
    }
    expect(deploy).not.toMatch(/oc (new-project|adm policy|create namespace)/);
  });

  it('AC-016-17: guard waits for in-progress CI and Release runs instead of failing with conclusion none', () => {
    expect(text).toContain('deploy/scripts/wait-for-workflow.mjs');
    expect(text).toContain('--workflow ci.yml');
    expect(text).toContain('--workflow release.yml');
  });
});

describe('wait-for-workflow guard script (spec 016)', () => {
  function runWait(responses: unknown[], extra: string[] = []) {
    const dir = mkdtempSync(join(tmpdir(), 'kritzel-fake-gh-'));
    const stateFile = join(dir, 'index.txt');
    const responsesFile = join(dir, 'responses.json');
    writeFileSync(stateFile, '0');
    writeFileSync(responsesFile, JSON.stringify(responses));
    const fakeGh = join(dir, 'gh');
    writeFileSync(
      fakeGh,
      `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const idx = Number(readFileSync(${JSON.stringify(stateFile)}, 'utf8'));
const list = JSON.parse(readFileSync(${JSON.stringify(responsesFile)}, 'utf8'));
writeFileSync(${JSON.stringify(stateFile)}, String(idx + 1));
const next = list[Math.min(idx, list.length - 1)];
console.log(JSON.stringify(next));
`,
    );
    chmodSync(fakeGh, 0o755);
    const result = spawnSync(
      'node',
      [
        'deploy/scripts/wait-for-workflow.mjs',
        '--repo',
        'Mistral-valaise/open-skribbl',
        '--workflow',
        'ci.yml',
        '--sha',
        '64486d60b8f4dfb7e48367a4ea6f019c686c29e7',
        '--interval-sec',
        '0',
        '--missing-grace-sec',
        '0',
        '--timeout-sec',
        '5',
        ...extra,
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
      },
    );
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  }

  it('passes immediately when a push run already succeeded', () => {
    const res = runWait([
      {
        workflow_runs: [
          {
            id: 101,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/Mistral-valaise/open-skribbl/actions/runs/101',
          },
        ],
      },
    ]);
    expect(res.status, res.output).toBe(0);
    expect(res.output).toContain(
      'ok  ci.yml for 64486d60b8f4dfb7e48367a4ea6f019c686c29e7 succeeded',
    );
  });

  it('waits while a CI run is queued or in_progress and succeeds once completed', () => {
    const res = runWait([
      { workflow_runs: [{ id: 102, status: 'queued', conclusion: null }] },
      { workflow_runs: [{ id: 102, status: 'in_progress', conclusion: null }] },
      {
        workflow_runs: [
          {
            id: 102,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/Mistral-valaise/open-skribbl/actions/runs/102',
          },
        ],
      },
    ]);
    expect(res.status, res.output).toBe(0);
    expect(res.output).toContain("is 'queued'");
    expect(res.output).toContain("is 'in_progress'");
    expect(res.output).toContain('succeeded');
  });

  it('passes when an earlier run failed but a rerun succeeded for the same commit', () => {
    const res = runWait([
      {
        workflow_runs: [
          { id: 104, status: 'completed', conclusion: 'failure' },
          { id: 105, status: 'completed', conclusion: 'success' },
        ],
      },
    ]);
    expect(res.status, res.output).toBe(0);
  });

  it('fails fast with the actual conclusion when CI completes unsuccessfully', () => {
    const res = runWait([
      { workflow_runs: [{ id: 106, status: 'in_progress', conclusion: null }] },
      { workflow_runs: [{ id: 106, status: 'completed', conclusion: 'failure' }] },
    ]);
    expect(res.status).toBe(1);
    expect(res.output).toContain("finished with 'failure', not 'success'");
  });

  it('fails cleanly with an actionable message when no run exists for the commit', () => {
    const res = runWait([{ workflow_runs: [] }]);
    expect(res.status).toBe(1);
    expect(res.output).toContain(
      'No ci.yml push run found for 64486d60b8f4dfb7e48367a4ea6f019c686c29e7',
    );
  });

  it('fails cleanly when waiting exceeds timeout-sec', () => {
    const res = runWait(
      [{ workflow_runs: [{ id: 107, status: 'in_progress', conclusion: null }] }],
      ['--timeout-sec', '0'],
    );
    expect(res.status).toBe(1);
    expect(res.output).toContain('Timed out after 0s waiting for ci.yml');
  });
});

describe('deployment guide (spec 016)', () => {
  const guide = read('docs/DEPLOYMENT-OPENSHIFT.md');

  it('AC-016-28: the guide records measured CPU and memory per pod, the quota used and what could not be measured', () => {
    const section = guide.slice(guide.indexOf('### Measured resources'));
    for (const component of [
      'Kritzel',
      'Collector',
      'Prometheus',
      'Loki',
      'Tempo',
      'Grafana',
      'Traffic generator',
    ]) {
      expect(section, component).toMatch(
        new RegExp(`\\| ${component}\\s*\\|\\s*\\d+m \\|\\s*\\d+Mi \\|`),
      );
    }
    expect(section).toContain('Quota used by the demo');
    expect(section).toMatch(/CPU requests \d+m of 3/);
    expect(section).toContain('Could not be measured');
    expect(section).toContain('What this is not: a capacity test');
  });

  it('AC-016-29: the guide covers manual commands, the workflow set-up, rotation, rollback and teardown', () => {
    for (const heading of [
      '## Deploying by hand',
      '## Deploying with GitHub Actions',
      '## The Developer Sandbox',
      '## Rotating credentials',
      '## Rolling back',
      '## Removing the demo',
      '## Troubleshooting',
    ]) {
      expect(guide, heading).toContain(`\n${heading}\n`);
    }
    for (const command of [
      'node deploy/scripts/preflight.mjs',
      'deploy/scripts/deploy.sh',
      'node deploy/scripts/verify.mjs',
      'helm rollback kritzel',
      'helm uninstall kritzel',
    ]) {
      expect(guide, command).toContain(command);
    }
    for (const name of [
      'OPENSHIFT_TOKEN',
      'OPENSHIFT_SERVER',
      'OPENSHIFT_NAMESPACE',
      'GRAFANA_ADMIN_PASSWORD',
    ]) {
      expect(guide, name).toContain(`\`${name}\``);
    }
    // A rollback is not free: the guide has to say what it does to running games.
    const rollback = guide.slice(
      guide.indexOf('## Rolling back'),
      guide.indexOf('## Removing the demo'),
    );
    expect(rollback).toContain('games in progress end');
    expect(read('README.md')).toContain('docs/DEPLOYMENT-OPENSHIFT.md');
    expect(read('docs/HOSTING.md')).toContain('DEPLOYMENT-OPENSHIFT.md');
  });
});
