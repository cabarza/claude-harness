// Plantillas de infra (§32 S6): el apply no puede saltarse harness plan-gate.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const tpl = (n) => readFileSync(new URL(`../../plugins/core/templates/tofu/.github/workflows/${n}`, import.meta.url), 'utf8');
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** El script `run: |` del paso con ese nombre, sin la sangría del YAML. */
function script(workflow, name) {
  const lines = workflow.split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `no hay paso «${name}»`);
  const run = lines.findIndex((l, i) => i > start && l.trim() === 'run: |');
  const indent = lines[run].indexOf('run:') + 2;
  const out = [];
  for (const l of lines.slice(run + 1)) {
    if (l.trim() && l.length - l.trimStart().length < indent) break;
    out.push(l.slice(indent));
  }
  return out.join('\n');
}

/** Corre el script como Actions (`bash -e`) con tofu y harness falsos. */
function execute(body, code) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-wf-')); dirs.push(dir);
  const fake = (name, content) => { writeFileSync(join(dir, name), `#!/bin/sh\n${content}\n`); chmodSync(join(dir, name), 0o755); };
  fake('tofu', 'echo "{}"');
  fake('git', 'echo tree999');
  fake('harness', `echo "$@" >> ${join(dir, 'args.log')}; echo "digest: abc123"; exit ${code}`);
  const summary = join(dir, 'summary.md');
  writeFileSync(summary, '');
  const r = spawnSync('bash', ['-e', '-c', body], {
    cwd: dir, encoding: 'utf8',
    env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: summary, APROBAR: '', REPO: 'acme/infra' },
  });
  let args = '';
  try { args = readFileSync(join(dir, 'args.log'), 'utf8'); } catch { /* sin llamadas */ }
  return { status: r.status, summary: readFileSync(summary, 'utf8'), args };
}

describe('infra-apply.yml', () => {
  const wf = tpl('infra-apply.yml');

  test('clasifica antes de aplicar, con el CLI fijado al tag', () => {
    assert.match(wf, /ref: v@@HARNESS_VERSION@@/);
    assert.match(wf, /aprobar:/);
    assert.ok(wf.indexOf('harness plan-gate') > 0);
    assert.ok(wf.indexOf('harness plan-gate') < wf.indexOf('apply -input=false tfplan'));
    assert.doesNotMatch(wf, /continue-on-error|always\(\)/);
  });

  test('el input llega al script solo como variable de entorno', () => {
    const uses = wf.split('\n').filter((l) => l.includes('${{ inputs.aprobar }}'));
    assert.deepEqual(uses.map((l) => l.trim()), ['APROBAR: ${{ inputs.aprobar }}']);
  });

  test('el digest queda atado al árbol de infra/', () => {
    assert.match(execute(script(wf, 'Clasificar el plan'), 0).args, /plan-gate .*--tree tree999/);
  });

  test('el paso termina con el exit de plan-gate y explica cómo aprobar', () => {
    const body = script(wf, 'Clasificar el plan');
    assert.equal(execute(body, 0).status, 0);
    const human = execute(body, 4);
    assert.equal(human.status, 4);
    assert.match(human.summary, /gh workflow run infra-apply\.yml -R acme\/infra --ref develop -f aprobar=abc123/);
    const broken = execute(body, 1);
    assert.equal(broken.status, 1);
    assert.doesNotMatch(broken.summary, /aprobar=/);
  });
});

describe('infra-plan.yml', () => {
  test('informa el veredicto: human no rompe el PR, un plan ilegible sí', () => {
    const body = script(tpl('infra-plan.yml'), 'Plan y veredicto en el resumen del job');
    assert.equal(execute(body, 4).status, 0);
    assert.equal(execute(body, 1).status, 1);
  });
});
