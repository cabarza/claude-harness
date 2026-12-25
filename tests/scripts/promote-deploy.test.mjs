// Despliegue en orden y corrección del lock cuando algo falla.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deployAll, correctionLock } from '../../plugins/core/lib/promote/deploy.mjs';
import { renderLock, parseLock } from '../../plugins/core/lib/promote/lock.mjs';
import { run as promote } from '../../plugins/core/scripts/promote.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const REL = 'c'.repeat(40);
const components = ['esquema', 'api', 'web'].map((name) => ({ name, repo: `acme-${name}`, staging: 'cd-staging.yml', prod: 'cd-prod.yml' }));
const lockOf = (version, names = ['esquema', 'api', 'web']) => ({ version: 1, components: Object.fromEntries(names.map((n) => [n, { version, commit: 'b'.repeat(40), digest: `sha256:${'a'.repeat(64)}`, run: 1 }])) });
const done = (conclusion = 'success') => ({ status: 'completed', conclusion, html_url: 'u' });

/** Corre deployAll con un reloj falso. `result[repo]` es la lista de respuestas de findRun (la última se repite). */
async function go(result, over = {}) {
  const log = []; const seen = {}; let clock = 0;
  const r = await deployAll({
    components, lock: lockOf('v2'), release: REL, env: 'prod', request: '9-1', limitMs: 180_000,
    dispatch: (c, inputs) => { log.push(`dispatch ${c.name}`); assert.deepEqual(inputs, { release: REL, env: 'prod', request: '9-1' }); },
    findRun: (c, title) => {
      assert.equal(title, `cd-prod prod ${REL} 9-1`);
      const list = result[c.name] ?? [done()]; const i = seen[c.name] = (seen[c.name] ?? -1) + 1;
      const v = list[Math.min(i, list.length - 1)];
      if (v instanceof Error) throw v;
      if (v?.status === 'completed') log.push(`${v.conclusion} ${c.name}`);
      return v;
    },
    sleep: async (ms) => { clock += ms; }, now: () => clock, log: () => {}, ...over,
  });
  return { ...r, log };
}

describe('promote deploy', () => {
  test('despliega en orden y espera a cada uno', async () => {
    const r = await go({ esquema: [null, { status: 'in_progress', conclusion: null }, done()] });
    assert.deepEqual([r.status, r.done, r.failed], ['ok', ['esquema', 'api', 'web'], null]);
    assert.deepEqual(r.log, ['dispatch esquema', 'success esquema', 'dispatch api', 'success api', 'dispatch web', 'success web']);
  });
  test('si falla la API, no lanza la web', async () => {
    const r = await go({ api: [done('failure')] });
    assert.deepEqual([r.status, r.done, r.failed], ['failed', ['esquema'], 'api']);
    assert.ok(!r.log.includes('dispatch web'));
  });
  test('una corrida cancelada u omitida cuenta como falla', async () => {
    for (const c of ['cancelled', 'skipped', 'timed_out']) assert.equal((await go({ api: [done(c)] })).status, 'failed');
  });
  test('tiempo agotado no es falla', async () => {
    const r = await go({ api: [{ status: 'in_progress', conclusion: null }] });
    assert.deepEqual([r.status, r.failed], ['timeout', 'api']);
    assert.ok(!r.log.includes('dispatch web'));
  });
  test('un error al consultar se reintenta', async () => {
    assert.equal((await go({ api: [new Error('502'), done()] })).status, 'ok');
  });
  test('un dispatch rechazado cuenta como falla', async () => {
    const r = await go({}, { dispatch: (c) => { if (c.name === 'api') throw new Error('422'); } });
    assert.deepEqual([r.status, r.failed], ['failed', 'api']);
  });
  test('un componente que falta en el lock se omite', async () => {
    assert.deepEqual((await go({}, { lock: lockOf('v2', ['api']) })).done, ['api']);
  });
  test('correctionLock conserva lo ya desplegado', () => {
    const c = correctionLock(lockOf('v2'), lockOf('v1'), components, 'api');
    assert.deepEqual(Object.entries(c.components).map(([k, v]) => [k, v.version]), [['esquema', 'v2'], ['api', 'v1'], ['web', 'v1']]);
  });
  test('correctionLock quita lo que no llegó y no tenía versión anterior', () => {
    assert.deepEqual(Object.keys(correctionLock(lockOf('v2'), lockOf('v1', ['esquema', 'api']), components, 'api').components), ['esquema', 'api']);
    assert.deepEqual(Object.keys(correctionLock(lockOf('v2'), null, components, 'api').components), ['esquema']);
  });
});

describe('harness promote deploy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-dep-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'deploy')); mkdirSync(join(dir, 'releases'));
  writeFileSync(join(dir, 'deploy', 'release.yaml'), `components:\n${components.map((c) => `  - { name: ${c.name}, repo: ${c.repo}, staging: cd-staging.yml, prod: cd-prod.yml }`).join('\n')}\n`);
  writeFileSync(join(dir, 'releases', 'prod.lock'), renderLock(lockOf('v2')));
  writeFileSync(join(dir, 'prev.lock'), renderLock(lockOf('v1')));
  const gh = join(dir, 'gh');
  writeFileSync(gh, `#!${process.execPath}
const fs = require('fs'); const a = process.argv.slice(2);
if (process.env.GH_TOKEN !== 'acciones') process.exit(1);
if (a.includes('POST')) { fs.appendFileSync('${dir}/posts.log', a[1] + ' ' + fs.readFileSync(0, 'utf8') + '\\n'); process.exit(0); }
const failing = a[1].includes('/' + process.env.FAIL + '/');
process.stdout.write(JSON.stringify({ workflow_runs: [{ display_title: 'cd-prod prod ${REL} 9-1', status: 'completed', conclusion: failing ? 'failure' : 'success', html_url: 'u' }] }));
`);
  chmodSync(gh, 0o755);
  const cli = async (fail, previous = 'prev.lock') => {
    rmSync(join(dir, 'fix.lock'), { force: true });
    const f = fakeCtx(dir, { HARNESS_GH_BIN: gh, HARNESS_ACTIONS_TOKEN: 'acciones', GITHUB_REPOSITORY: 'acme/acme-infra', FAIL: fail });
    f.ctx.sleep = async () => {};
    const code = await promote(['deploy', '--env', 'prod', '--release', REL, '--request', '9-1', '--previous', previous, '--correction', 'fix.lock'], f.ctx);
    return { code, err: f.stderr };
  };
  test('lanza cada repo en main con el commit del release', async () => {
    const r = await cli('');
    assert.equal(r.code, 0, r.err);
    const posts = readFileSync(join(dir, 'posts.log'), 'utf8').trim().split('\n');
    assert.equal(posts.length, 3);
    assert.match(posts[0], /^repos\/acme\/acme-esquema\/actions\/workflows\/cd-prod\.yml\/dispatches /);
    assert.deepEqual(JSON.parse(posts[0].slice(posts[0].indexOf('{'))), { ref: 'main', inputs: { release: REL, env: 'prod', request: '9-1' } });
    assert.ok(!existsSync(join(dir, 'fix.lock')));
  });
  test('si falla escribe la corrección y sale con 1', async () => {
    assert.equal((await cli('acme-api')).code, 1);
    assert.equal(parseLock(readFileSync(join(dir, 'fix.lock'), 'utf8')).components.web.version, 'v1');
  });
  test('sin lock anterior la corrección quita lo que no llegó', async () => {
    assert.equal((await cli('acme-api', 'no-existe.lock')).code, 1);
    assert.deepEqual(Object.keys(parseLock(readFileSync(join(dir, 'fix.lock'), 'utf8')).components), ['esquema']);
  });
});
