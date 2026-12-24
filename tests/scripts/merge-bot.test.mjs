import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, chmodSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const YML = readFileSync(new URL('../../plugins/core/templates/common/.github/workflows/merge-bot.yml', import.meta.url), 'utf8');
const root = mkdtempSync(join(tmpdir(), 'harness-bot-'));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

/** Bloque `run: |` del paso cuyo `name:` o `id:` es `key`. */
function script(key) {
  const step = YML.split(/\n      - /).find((s) => new RegExp(`(^|\\n)\\s*(id|name): ${key.replace(/[.*+?()]/g, '\\$&')}\\n`).test(s));
  assert.ok(step, `no existe el paso ${key}`);
  const lines = step.slice(step.indexOf('run: |\n') + 7).split('\n');
  const indent = /^ */.exec(lines[0])[0];
  const out = [];
  for (const l of lines) { if (l.trim() && !l.startsWith(indent)) break; out.push(l.slice(indent.length)); }
  return out.join('\n');
}

/** Corre un paso con `gh` y `curl` falsos; devuelve las salidas de GITHUB_OUTPUT y lo que se llamó. */
function runStep(key, { pr, env = {} }) {
  const dir = join(root, `s${n++}`);
  mkdirSync(join(dir, 'bin'), { recursive: true });
  writeFileSync(join(dir, 'pr.fixture.json'), JSON.stringify(pr ?? {}));
  writeFileSync(join(dir, 'bin', 'gh'), '#!/bin/sh\ncat pr.fixture.json\n');
  writeFileSync(join(dir, 'bin', 'curl'), '#!/bin/sh\necho "$@" >> curl.log\n');
  for (const b of ['gh', 'curl']) chmodSync(join(dir, 'bin', b), 0o755);
  const r = spawnSync('bash', ['-e', '-c', script(key)], { cwd: dir, encoding: 'utf8', env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, GITHUB_OUTPUT: join(dir, 'out'), GITHUB_STEP_SUMMARY: join(dir, 'sum'), ...env } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const read = (f) => { try { return readFileSync(join(dir, f), 'utf8'); } catch { return ''; } };
  return { out: Object.fromEntries(read('out').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])), curl: read('curl.log') };
}

const check = (workflowName, conclusion) => ({ __typename: 'CheckRun', workflowName, status: 'COMPLETED', conclusion });
const pr = (checks) => ({ number: 7, state: 'OPEN', headRefName: 'feature/ABC-1-x', baseRefName: 'develop', headRefOid: 'abc', isDraft: false, reviewDecision: '', labels: [], statusCheckRollup: checks, title: 'feat: x', body: '' });

describe('merge-bot.yml', () => {
  const PLUGIN_TPL = new URL('../../plugins/core/templates/common/.github/workflows/', import.meta.url);
  test('ningún workflow del harness usa pull_request_target (lo prohíben los proyectos)', () => {
    for (const f of readdirSync(PLUGIN_TPL)) assert.doesNotMatch(readFileSync(new URL(f, PLUGIN_TPL), 'utf8'), /pull_request_target/, f);
  });
  test('pr-signal: avisa los PR sobre ramas de change sin gastar minutos ni usar secretos', () => {
    const y = readFileSync(new URL('pr-signal.yml', PLUGIN_TPL), 'utf8');
    assert.match(y, /\nname: pr-signal\non:\n  pull_request:\n    types: \[opened, synchronize, reopened, ready_for_review, edited, labeled, unlabeled\]\n    branches: \['feature\/\*\*'\]\n/);
    assert.match(y, /if: github\.event_name != 'pull_request'\n/); // siempre falso: el job se salta y no usa runner
    assert.match(y, /timeout-minutes: \d+/);
    assert.doesNotMatch(y, /secrets\.|uses:/);
  });
  test('el bot escucha a ci, image, web e infra-plan cuando terminan y a pr-signal cuando se pide, solo de este repo', () => {
    // Si image termina después de ci, nadie más avisa: el PR padre quedaba en «esperando checks» para siempre.
    assert.match(YML, /workflow_run:\n    workflows: \[ci, image, web, infra-plan, pr-signal\]\n(    #.*\n)*    types: \[requested, completed\]/);
    const cond = /github\.event\.workflow_run\.head_repository\.full_name == github\.repository && \(\(github\.event\.workflow_run\.name != 'pr-signal' && github\.event\.action == 'completed'\) \|\| \(github\.event\.workflow_run\.name == 'pr-signal' && github\.event\.action == 'requested'\)\)/g;
    assert.equal([...YML.matchAll(cond)].length, 2, 'en apagado y en evaluate');
  });
  describe('un check repetido en otra corrida', () => {
    const env = { INPUT_PR: '7', RUN_PR: '', RUN_SHA: '' };
    const at = (run, startedAt, conclusion, extra = {}) => ({ ...check('ci', conclusion), name: 'verify', startedAt, detailsUrl: `https://github.com/o/r/actions/runs/${run}/job/${run}9`, ...extra });
    const checks = (...c) => runStep('Hechos del PR', { pr: pr(c), env }).out.checks;
    const OLD = '2026-01-01T10:00:00Z', NEW = '2026-01-01T11:00:00Z';
    test('una falla ya superada por una corrida posterior en verde no bloquea', () => {
      assert.equal(checks(at(1, OLD, 'FAILURE'), at(2, NEW, 'SUCCESS')), 'green');
      assert.equal(checks(at(2, NEW, 'SUCCESS'), at(1, OLD, 'FAILURE')), 'green', 'sin depender del orden');
    });
    test('una falla posterior a un verde bloquea, aunque sea un reintento de la corrida antigua', () => {
      assert.equal(checks(at(1, OLD, 'SUCCESS'), at(2, NEW, 'FAILURE')), 'red');
      assert.equal(checks(at(1, NEW, 'FAILURE'), at(2, OLD, 'SUCCESS')), 'red');
    });
    test('solo un verde del mismo check y workflow en otra corrida supera la falla', () => {
      assert.equal(checks(at(1, OLD, 'FAILURE'), at(2, NEW, 'SKIPPED')), 'red');
      assert.equal(checks(at(1, OLD, 'FAILURE'), at(2, NEW, 'SUCCESS', { name: 'lint' })), 'red');
      assert.equal(checks(at(1, OLD, 'FAILURE'), at(2, NEW, 'SUCCESS', { workflowName: 'web' })), 'red');
      assert.equal(checks(at(1, OLD, 'FAILURE'), at(1, NEW, 'SUCCESS')), 'red', 'misma corrida: son dos jobs');
    });
    test('con la corrida nueva aún en curso no se mergea', () => {
      const running = at(2, NEW, '', { status: 'IN_PROGRESS' });
      assert.equal(checks(at(1, OLD, 'SUCCESS'), running), 'pending');
      assert.notEqual(checks(at(1, OLD, 'FAILURE'), running), 'green');
    });
    test('un estado externo en rojo o un check sin URL de corrida nunca se da por superado', () => {
      assert.equal(checks({ __typename: 'StatusContext', context: 'x', state: 'FAILURE', startedAt: OLD }, at(2, NEW, 'SUCCESS')), 'red');
      assert.equal(checks(at(1, OLD, 'FAILURE', { detailsUrl: 'https://ext.invalid/1' }), at(2, NEW, 'SUCCESS')), 'red');
    });
  });
  test('solo compiten las corridas que evalúan: una corrida saltada no cancela la evaluación en curso', () => {
    // pr-signal dispara requested y, al instante, completed; con concurrency del workflow, la segunda cancelaba la primera.
    assert.doesNotMatch(YML, /^concurrency:/m);
    const evaluate = /\n  evaluate:\n([\s\S]*)$/.exec(YML)[1];
    assert.match(evaluate, /^    concurrency:\n      group: merge-bot-\$\{\{ github\.event\.workflow_run\.head_branch \|\| inputs\.pr \}\}\n      cancel-in-progress: true$/m);
  });
  test('sin caché de paquetes y sin ejecutar nada del PR', () => {
    assert.match(YML, /package-manager-cache: false/);
    assert.match(YML, /rm -rf \.harness-cli \.hub/);
    assert.doesNotMatch(YML, /(pnpm|npm|yarn|task) (install|ci|run)\b/);
  });
  test('el check de pr-signal, aún en cola, no deja el PR esperando', () => {
    const env = { INPUT_PR: '7', RUN_PR: '', RUN_SHA: '' };
    const queued = { __typename: 'CheckRun', workflowName: 'pr-signal', status: 'QUEUED', conclusion: '' };
    assert.equal(runStep('Hechos del PR', { pr: pr([queued]), env }).out.checks, 'green');
  });
  test('ci_ran exige un check verde del workflow ci', () => {
    const env = { INPUT_PR: '7', RUN_PR: '', RUN_SHA: '' };
    assert.equal(runStep('Hechos del PR', { pr: pr([check('ci', 'SUCCESS')]), env }).out.ci_ran, 'true');
    assert.equal(runStep('Hechos del PR', { pr: pr([]), env }).out.ci_ran, 'false');
    assert.equal(runStep('Hechos del PR', { pr: pr([check('ci', 'SKIPPED'), check('web', 'SUCCESS')]), env }).out.ci_ran, 'false');
    assert.equal(runStep('Hechos del PR', { pr: pr([]), env }).out.title, 'feat: x');
  });
  test('una rama que no es de un change (release, promoción, chore) se salta sin buscarla en el hub', () => {
    const env = { INPUT_PR: '7', RUN_PR: '', RUN_SHA: '' };
    const res = runStep('Hechos del PR', { pr: { ...pr([]), headRefName: 'release-please--branches--develop--components--x' }, env });
    assert.equal(res.out.skip, 'true');
    assert.equal(runStep('Hechos del PR', { pr: pr([]), env }).out.skip, 'false');
  });
  test('harness merge-gate recibe --title y --ci-ran', () => {
    const s = script('harness merge-gate');
    assert.match(s, /--title "\$TITLE"/);
    assert.match(s, /\[ "\$CI_RAN" = "true" \] && args\+=\(--ci-ran\)/);
  });
  test('tras mergear comenta en los tickets del proyecto de la rama', () => {
    const env = { JIRA_BASE_URL: 'https://jira.invalid', JIRA_EMAIL: 'a@example.invalid', JIRA_API_TOKEN: 't', HEAD: 'feature/ABC-1-x--api', BASE: 'feature/ABC-1-x', TITLE: 'feat: x', PR_BODY: 'Refs: ABC-1, ABC-2. ISO-8601', PR_URL: 'https://example.invalid/pr/7' };
    const { curl } = runStep('Comentar en Jira', { env });
    assert.match(curl, /issue\/ABC-1\/comment/);
    assert.match(curl, /issue\/ABC-2\/comment/);
    assert.doesNotMatch(curl, /ISO-8601/);
    assert.equal(runStep('Comentar en Jira', { env: { ...env, JIRA_API_TOKEN: '' } }).curl, '');
    assert.equal(runStep('Comentar en Jira', { env: { ...env, TITLE: 'docs(spec): archiva ABC-1' } }).curl, '', 'el archivo lo comenta tracker-sync');
  });
});
