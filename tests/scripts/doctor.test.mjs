import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, KNOWN_FAILURES } from '../../plugins/core/scripts/doctor.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-doctor-'));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const WF = (v) => `on:\n  workflow_dispatch:\njobs: {}\n# claude-harness\n          repository: \${{ github.repository_owner }}/claude-harness\n          ref: v${v}\n`;

/** gh falso: responde según un mapa { "args unidos": { ok, out } }; lo no mapeado falla. */
function fakeGh(map) {
  const data = join(root, `m${n}.json`); const bin = join(root, `gh${n++}`);
  writeFileSync(data, JSON.stringify(map));
  writeFileSync(bin, `#!/usr/bin/env node\nconst m=JSON.parse(require('fs').readFileSync(${JSON.stringify(data)},'utf8'));const k=process.argv.slice(2).join(' ');const r=m[k];if(!r){process.stderr.write('sin mapa: '+k);process.exit(1)}process.stdout.write(typeof r.out==='string'?r.out:JSON.stringify(r.out));process.exit(r.ok===false?1:0)\n`);
  chmodSync(bin, 0o755);
  return bin;
}
const RAW = ['-H', 'Accept: application/vnd.github.raw+json'].join(' ');
const R = 'acme/acme-back';
function healthy(over = {}) {
  return {
    [`api repos/${R}`]: { out: { default_branch: 'main' } },
    [`api ${RAW} repos/${R}/contents/.github/workflows/merge-bot.yml?ref=main`]: { out: WF('0.2.15') },
    'api repos/acme/claude-harness/git/ref/tags/v0.2.15': { out: '{}' },
    [`api repos/${R}/actions/variables`]: { out: { variables: [{ name: 'MERGE_BOT_ENABLED', value: 'true' }, { name: 'MERGE_APP_CLIENT_ID', value: 'Iv1' }, { name: 'HUB_REPO', value: 'acme/acme-docs' }] } },
    [`api repos/${R}/actions/secrets`]: { out: { secrets: [{ name: 'MERGE_APP_PRIVATE_KEY' }] } },
    'api repos/acme/acme-docs': { out: {} },
    [`api repos/${R}/actions/workflows/merge-bot.yml/runs?per_page=10`]: { out: { workflow_runs: [{ id: 7, conclusion: 'success' }] } },
    ...over,
  };
}
async function doctor(map, extra = []) {
  const f = fakeCtx(root, { HARNESS_GH_BIN: fakeGh(map) });
  const code = await run(['merge-bot', '--repo', R, '--json', ...extra], f.ctx);
  return { code, ...JSON.parse(f.stdout || '{}'), err: f.stderr };
}
const level = (r, id) => r.items.find((i) => i.id === id)?.level;

describe('harness doctor merge-bot', () => {
  test('todo en orden → 0 y el permiso de la App queda como manual', async () => {
    const r = await doctor(healthy());
    assert.equal(r.code, 0, JSON.stringify(r.items));
    assert.equal(level(r, 'permisos-app'), 'manual');
    assert.match(r.items.find((i) => i.id === 'permisos-app').detail, /Checks \(Read-only\)/);
  });
  test('workflow solo en develop: explica la rama por defecto', async () => {
    const m = healthy();
    delete m[`api ${RAW} repos/${R}/contents/.github/workflows/merge-bot.yml?ref=main`];
    m[`api ${RAW} repos/${R}/contents/.github/workflows/merge-bot.yml?ref=develop`] = { out: WF('0.2.15') };
    const r = await doctor(m);
    assert.equal(r.code, 1); assert.equal(level(r, 'workflow'), 'fail');
    assert.match(r.items.find((i) => i.id === 'workflow').detail, /rama por defecto/);
  });
  test('tag del pin inexistente y bot apagado', async () => {
    const m = healthy({ 'api repos/acme/claude-harness/git/ref/tags/v0.2.15': { ok: false, out: '' }, [`api repos/${R}/actions/variables`]: { out: { variables: [{ name: 'MERGE_BOT_ENABLED', value: 'false' }, { name: 'MERGE_APP_CLIENT_ID', value: 'x' }] } } });
    const r = await doctor(m);
    assert.equal(level(r, 'tag'), 'fail'); assert.equal(level(r, 'enabled'), 'fail');
    assert.match(r.items.find((i) => i.id === 'enabled').fix, /gh variable set MERGE_BOT_ENABLED -R acme\/acme-back --body true/);
    assert.equal(level(r, 'hub'), 'warn');
  });
  test('falta el secret de la clave privada', async () => {
    const r = await doctor(healthy({ [`api repos/${R}/actions/secrets`]: { out: { secrets: [] } } }));
    assert.equal(level(r, 'private-key'), 'fail'); assert.equal(r.code, 1);
  });
  test('última corrida fallida con permisos de la App → causa y arreglo', async () => {
    const m = healthy({
      [`api repos/${R}/actions/workflows/merge-bot.yml/runs?per_page=10`]: { out: { workflow_runs: [{ id: 9, conclusion: 'failure' }] } },
      [`run view 9 -R ${R} --log-failed`]: { out: 'RequestError: The permissions requested are not granted to this installation.' },
    });
    const r = await doctor(m);
    assert.equal(level(r, 'ultima-corrida'), 'fail');
    assert.match(r.items.find((i) => i.id === 'ultima-corrida').detail, /permisos/);
    assert.match(r.items.find((i) => i.id === 'ultima-corrida').fix, /Review request/);
  });
  test('corridas solo skipped → aviso, no fallo', async () => {
    const r = await doctor(healthy({ [`api repos/${R}/actions/workflows/merge-bot.yml/runs?per_page=10`]: { out: { workflow_runs: [{ id: 1, conclusion: 'skipped' }] } } }));
    assert.equal(level(r, 'ultima-corrida'), 'warn'); assert.equal(r.code, 0);
  });
  test('una corrida vieja por push no se toma como la última del bot', async () => {
    const r = await doctor(healthy({ [`api repos/${R}/actions/workflows/merge-bot.yml/runs?per_page=10`]: { out: { workflow_runs: [{ id: 3, event: 'workflow_dispatch', conclusion: 'success' }, { id: 2, event: 'push', conclusion: 'failure' }] } } }));
    assert.equal(level(r, 'ultima-corrida'), 'ok'); assert.equal(r.code, 0);
  });
  test('firmas conocidas cubren los errores vistos en el piloto', () => {
    const casos = ['The permissions requested are not granted to this installation.', 'failed to run git: fatal: not a git repository', "fatal: couldn't find remote ref refs/tags/v0.2.99"];
    for (const c of casos) assert.ok(KNOWN_FAILURES.some(([re]) => re.test(c)), c);
  });
  test('sin gh o sin repo → mensaje claro', async () => {
    const f = fakeCtx(root, { HARNESS_GH_BIN: fakeGh({}) });
    assert.equal(await run(['merge-bot', '--repo', R], f.ctx), 1);
    assert.match(f.stdout, /No puedo leer/);
    const g = fakeCtx(root, {});
    assert.equal(await run(['merge-bot'], g.ctx), 2);
  });
});
