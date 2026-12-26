// Armado del candidato a release desde lo que está en staging.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickRun, buildCandidate, lastDeployProblem } from '../../plugins/core/lib/promote/candidate.mjs';
import { renderLock, parseLock } from '../../plugins/core/lib/promote/lock.mjs';
import { run as promote } from '../../plugins/core/scripts/promote.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const hex = (c) => c.repeat(64);
const sha = (c) => c.repeat(40);
const run = (o = {}) => ({ id: 1, event: 'push', status: 'completed', conclusion: 'success', html_url: 'https://example.invalid/run/1', ...o });
const components = [
  { name: 'esquema', repo: 'acme-db', staging: 'cd-staging.yml', prod: 'cd-prod.yml' },
  { name: 'api', repo: 'acme-api', staging: 'cd-staging.yml', prod: 'cd-prod.yml' },
];
const prev = () => ({ version: 1, components: {
  esquema: { version: 'v1', commit: sha('1'), digest: `sha256:${hex('1')}`, run: 11 },
  api: { version: 'v1', commit: sha('2'), digest: `sha256:${hex('2')}`, run: 12 },
} });
/** Staging: esquema igual que antes; api en v2. `over` cambia corridas o artefactos por repo. */
const input = (over = {}) => ({
  env: 'prod', owner: 'acme', components, previous: prev(),
  runs: (c) => over.runs?.[c.repo] ?? [run({ id: c.repo === 'acme-db' ? 11 : 22 })],
  artifact: (c) => (over.artifact && c.repo in over.artifact ? over.artifact[c.repo]
    : { lock: c.repo === 'acme-db' ? { version: 'v1', commit: sha('1'), digest: `sha256:${hex('1')}` } : { version: 'v2', commit: sha('3'), digest: `sha256:${hex('3')}` } }),
  commits: () => ({ messages: ['feat: x\n\nRefs: PROJ-7, PROJ-3', 'fix: y\n\nRefs: PROJ-7'], truncated: false }),
  ...over.input,
});

describe('promote candidate', () => {
  test('pickRun ignora corridas de PR y omitidas', () => {
    assert.equal(pickRun([run({ id: 3, event: 'pull_request' }), run({ id: 2, conclusion: 'skipped' }), run({ id: 1 })]).id, 1);
    assert.equal(pickRun([run({ id: 3, status: 'in_progress', conclusion: null }), run({ id: 1 })]).id, 3);
    assert.equal(pickRun([]), null);
  });
  test('arma lock y tabla con anterior, nuevo y tickets', () => {
    const r = buildCandidate(input());
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.changed, ['api']);
    assert.deepEqual(r.lock.components.api, { version: 'v2', commit: sha('3'), digest: `sha256:${hex('3')}`, run: 22 });
    assert.match(r.body, /\| api \| `v2` \| `v1` \| PROJ-3, PROJ-7 \|/);
    assert.match(r.body, /\| esquema \| `v1` \| sin cambios \|/);
    assert.match(r.body, /esquema → api/);
    assert.doesNotMatch(r.body, /no retrocede/);
  });
  test('si cambia más de uno avisa que lo ya desplegado no retrocede', () => {
    const r = buildCandidate(input({ input: { previous: null, commits: () => assert.fail('sin anterior no se compara') } }));
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.changed, ['esquema', 'api']);
    assert.match(r.body, /\| api \| `v2` \| — \|/);
    assert.match(r.body, /no retrocede/);
  });
  test('comparación truncada o fallida se dice en el PR', () => {
    assert.match(buildCandidate(input({ input: { commits: () => ({ messages: [], truncated: true }) } })).body, /lista de tickets.*incompleta/i);
    assert.match(buildCandidate(input({ input: { commits: () => { throw new Error('404'); } } })).body, /lista de tickets.*incompleta/i);
  });
  test('staging fallido, en curso, cancelado o inexistente es un problema y no hay lock', () => {
    for (const [runs, msg] of [[[run({ conclusion: 'failure' }), run()], /falló/], [[run({ conclusion: 'cancelled' })], /falló/], [[run({ status: 'in_progress', conclusion: null })], /en curso/], [[], /nunca/]]) {
      const r = buildCandidate(input({ runs: { 'acme-api': runs } }));
      assert.equal(r.lock, null);
      assert.match(r.problems.join('\n'), msg);
      assert.match(r.problems.join('\n'), /^api/);
    }
  });
  test('artefacto expirado de la misma corrida conserva la versión', () => {
    const r = buildCandidate(input({ artifact: { 'acme-db': { expired: true } } }));
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.lock.components.esquema, prev().components.esquema);
  });
  test('artefacto expirado de otra corrida, o ausente, es un problema', () => {
    assert.match(buildCandidate(input({ artifact: { 'acme-api': { expired: true } } })).problems[0], /expiró/);
    assert.match(buildCandidate(input({ artifact: { 'acme-api': null } })).problems[0], /no publicó/);
  });
  test('sin cambios: changed vacío en prod y todos en un ensayo', () => {
    const same = { runs: { 'acme-api': [run({ id: 12 })] }, artifact: { 'acme-api': { lock: { version: 'v1', commit: sha('2'), digest: `sha256:${hex('2')}` } } } };
    assert.deepEqual(buildCandidate(input(same)).changed, []);
    assert.deepEqual(buildCandidate(input({ ...same, input: { env: 'staging' } })).changed, ['esquema', 'api']);
  });
  test('cada ensayo cambia el lock aunque las versiones sean las mismas', () => {
    assert.equal(buildCandidate(input({ input: { env: 'staging', rehearsal: 5 } })).lock.rehearsal, 5);
    assert.equal('rehearsal' in buildCandidate(input()).lock, false);
  });
  test('continuar tras una falla queda dicho en el PR', () => {
    assert.match(buildCandidate(input({ input: { forced: true } })).body, /El despliegue anterior no terminó bien/);
  });
  test('último despliegue fallido o en curso bloquea; el de otro ambiente no', () => {
    const files = { a: ['releases/staging.lock'], b: ['releases/prod.lock'] };
    const runs = (o) => [run({ id: 9, head_sha: 'a', conclusion: 'failure' }), run({ id: 8, head_sha: 'b', ...o })];
    const problem = (o) => lastDeployProblem({ env: 'prod', runs: runs(o), files: (s) => files[s] });
    assert.equal(problem({}), null);
    assert.match(problem({ conclusion: 'failure' }), /--force/);
    assert.match(problem({ status: 'in_progress', conclusion: null }), /en curso/);
    const forced = (o, correction) => lastDeployProblem({ env: 'prod', runs: runs(o), files: (s) => files[s], force: true, correction });
    assert.equal(forced({ conclusion: 'failure' }, null), null);
    assert.match(forced({ conclusion: 'failure' }, 12), /#12/, 'con una corrección abierta no se fuerza: el lock miente');
    assert.match(forced({ status: 'in_progress', conclusion: null }, null), /en curso/);
    assert.equal(lastDeployProblem({ env: 'prod', runs: [], files: () => [] }), null);
  });
});

describe('harness promote candidate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-cand-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'deploy')); mkdirSync(join(dir, 'releases'));
  writeFileSync(join(dir, 'deploy', 'release.yaml'), 'components:\n  - { name: api, repo: acme-api, staging: cd-staging.yml, prod: cd-prod.yml }\n');
  const stagingLock = `RELEASE_TAG=v2\nCOMMIT=${sha('3')}\nIMAGE_DIGEST=sha256:${hex('3')}\n`;
  const gh = join(dir, 'gh');
  // Cada token solo sirve para lo suyo: si el CLI usa el equivocado, el gh falso falla.
  writeFileSync(gh, `#!${process.execPath}
const { writeFileSync, mkdirSync } = require('fs');
const [cmd, a, b] = process.argv.slice(2); const token = process.env.GH_TOKEN;
const out = (t, v) => { if (token !== t) { console.error('token equivocado para ' + a); process.exit(1); } process.stdout.write(JSON.stringify(v)); };
if (cmd === 'run') { if (token !== 'acciones') process.exit(1); const d = process.argv[process.argv.indexOf('-D') + 1]; mkdirSync(d, { recursive: true }); writeFileSync(d + '/release.lock', ${JSON.stringify(stagingLock)}); process.exit(0); }
if (a.startsWith('repos/acme/acme-api/actions/workflows/cd-staging.yml/runs')) out('acciones', { workflow_runs: [{ id: 22, event: 'push', status: 'completed', conclusion: 'success', html_url: 'u' }] });
else if (a.startsWith('repos/acme/acme-api/actions/runs/22/artifacts')) out('acciones', { artifacts: [{ name: 'release-lock', expired: false }] });
else if (a.startsWith('repos/acme/acme-infra/actions/workflows/release-deploy.yml/runs')) out('propio', { workflow_runs: [] });
else if (/^repos\\/acme\\/acme-infra\\/pulls\\?state=open&head=acme:release\\/correccion-(prod|staging)$/.test(a)) out('propio', []);
else if (a.startsWith('repos/acme/acme-api/compare/')) out('lectura', { total_commits: 1, commits: [{ commit: { message: 'feat: x\\n\\nRefs: PROJ-9' } }] });
else { console.error('HTTP 404 ' + a); process.exit(1); }
`);
  chmodSync(gh, 0o755);
  const env = { HARNESS_GH_BIN: gh, HARNESS_ACTIONS_TOKEN: 'acciones', GITHUB_TOKEN: 'propio', GH_TOKEN: 'lectura', GITHUB_REPOSITORY: 'acme/acme-infra' };
  const args = ['candidate', '--env', 'prod', '--out', 'releases/prod.lock', '--body', 'body.md'];

  test('escribe el lock y el cuerpo; repetido sale con 3', async () => {
    writeFileSync(join(dir, 'releases', 'prod.lock'), renderLock({ version: 1, components: { api: prev().components.api } }));
    let f = fakeCtx(dir, env);
    assert.equal(await promote(args, f.ctx), 0, f.stderr);
    assert.equal(parseLock(readFileSync(join(dir, 'releases', 'prod.lock'), 'utf8')).components.api.version, 'v2');
    assert.match(readFileSync(join(dir, 'body.md'), 'utf8'), /PROJ-9/);
    f = fakeCtx(dir, env);
    assert.equal(await promote(args, f.ctx), 3, f.stderr);
  });
  test('un ensayo repetido vuelve a tener algo que mergear', async () => {
    const go = async (id) => {
      const f = fakeCtx(dir, { ...env, GITHUB_RUN_ID: id });
      assert.equal(await promote(['candidate', '--env', 'staging', '--out', 'releases/staging.lock', '--body', 'body.md'], f.ctx), 0, f.stderr);
      return readFileSync(join(dir, 'releases', 'staging.lock'), 'utf8');
    };
    assert.notEqual(await go('100'), await go('101'));
  });
  test('con problemas sale con 1 y no toca el lock', async () => {
    rmSync(join(dir, 'releases', 'prod.lock'));
    const f = fakeCtx(dir, { ...env, HARNESS_ACTIONS_TOKEN: 'otro' });
    assert.equal(await promote(args, f.ctx), 1);
    assert.ok(!existsSync(join(dir, 'releases', 'prod.lock')));
  });
});
