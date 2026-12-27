// Plantillas de infra (§32 S6): el apply no puede saltarse harness plan-gate.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { repoInfo } from '../../plugins/core/scripts/merge-gate.mjs';
import { run as scaffold } from '../../plugins/core/scripts/scaffold.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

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

describe('repo de infra: escenarios visibles para el merge bot', () => {
  const file = (n) => readFileSync(new URL(`../../plugins/core/templates/tofu/${n}`, import.meta.url), 'utf8');

  test('la CI trae el CLI fijado al tag antes de task ci y publica el JUnit aunque falle', () => {
    const ci = tpl('ci.yml');
    assert.match(ci, /ref: v@@HARNESS_VERSION@@/);
    assert.ok(ci.indexOf('.harness-cli/plugins/core/bin" >> "$GITHUB_PATH"') > 0);
    assert.ok(ci.indexOf('GITHUB_PATH') < ci.indexOf('run: task ci'));
    const upload = ci.slice(ci.indexOf('run: task ci'));
    assert.match(upload, /if: always\(\)[\s\S]*name: junit[\s\S]*reports\/\*\*\/\*\.xml/);
  });

  test('verify corre las pruebas; en CI sin el CLI falla y en local avisa', () => {
    const tasks = file('Taskfile.yml');
    assert.match(tasks, /\n  verify:\n    cmds:\n(      - task: \w+\n)*      - task: test\n/);
    const cmd = /- '(if command -v harness.*)'$/m.exec(tasks)[1].replace('{{.TOFU}}', 'tofu');
    assert.match(tasks, /markdownlint-cli2 .*"#\*\*\/\.terraform" "#\.harness-cli"/, 'el lint no revisa lo que la CI descarga');
    assert.match(cmd, /harness tofu-test --tofu "tofu"/);
    const sh = (env) => spawnSync('/bin/sh', ['-c', cmd], { env: { PATH: '/no-existe', ...env }, encoding: 'utf8' }).status;
    assert.deepEqual([sh({ CI: 'true' }), sh({})], [1, 0]);
  });

  test('client.yaml identifica el repo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-infra-')); dirs.push(dir);
    const vars = ['PROJECT=Acme', 'REPO=acme-infra', 'DESCRIPTION=x', 'TICKET_KEY=PROJ'].flatMap((v) => ['--var', v]);
    assert.equal(await scaffold(['tofu', '--dest', dir, ...vars], fakeCtx(dir, {}).ctx), 0);
    assert.match(readFileSync(join(dir, '.gitignore'), 'utf8'), /^infra\/tofu\/modules\/\*\*\/\.terraform\.lock\.hcl$/m, 'las pruebas de módulos no ensucian el árbol');
    assert.deepEqual(repoInfo(dir), { name: 'acme-infra', role: 'infra' });
  });
});
