import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, loadManifest, ssmPath } from '../../plugins/core/scripts/secrets.mjs';
import { evaluateBash } from '../../plugins/core/lib/bash-guard.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-secrets-'));
after(() => rmSync(root, { recursive: true, force: true }));
const store = join(root, 'ssm.json');
const calls = join(root, 'calls.log');
const repo = join(root, 'repo');
mkdirSync(join(repo, 'deploy'), { recursive: true });
writeFileSync(join(repo, 'deploy', 'secrets.yaml'), `project_slug: tienda
secrets:
  - { name: JWT_SECRET, source: generated, bytes: 32, envs: [staging, prod] }
  - { name: MP_TOKEN, source: external, envs: [staging], description: Token de pagos }
`);
// aws falso: describe-parameters y put-parameter sobre un JSON; registra los argv.
const fakeAws = join(root, 'aws');
writeFileSync(fakeAws, `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(a) + '\\n');
const db = fs.existsSync(${JSON.stringify(store)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(store)}, 'utf8')) : {};
if (a[1] === 'describe-parameters') {
  const name = a[a.indexOf('--parameter-filters') + 1].split('Values=')[1];
  console.log(JSON.stringify({ Parameters: name in db ? [{ Name: name }] : [] }));
} else if (a[1] === 'put-parameter') {
  // Como AWS CLI v2: lee la ruta de --cli-input-json dos veces, así que un socket o una tubería no sirven.
  const file = a[a.indexOf('--cli-input-json') + 1].replace('file://', '');
  const st = fs.statSync(file);
  if (!st.isFile() || (st.mode & 0o077) !== 0) { console.error('Unable to load paramfile: se exige un archivo regular privado'); process.exit(252); }
  fs.readFileSync(file, 'utf8');
  const body = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.appendFileSync(${JSON.stringify(join(root, 'files.log'))}, file + '\\n');
  if (process.env.FAKE_AWS_FAIL) { console.error('AccessDenied'); process.exit(254); }
  if (body.Name in db && !body.Overwrite) { console.error('ParameterAlreadyExists'); process.exit(254); }
  db[body.Name] = { value: body.Value, type: body.Type, key: body.KeyId };
  fs.writeFileSync(${JSON.stringify(store)}, JSON.stringify(db));
} else process.exit(2);
`);
chmodSync(fakeAws, 0o755);
const env = { HARNESS_AWS_BIN: fakeAws, CLAUDE_CONFIG_DIR: join(root, 'cfg'), AWS_REGION: 'us-east-1' };
const exec = async (argv, extra = {}) => { const f = fakeCtx(repo, env); Object.assign(f.ctx, extra); const code = await run([...argv, '--repo', 'tienda-api'], f.ctx); return { code, out: f.stdout, err: f.stderr }; };
const db = () => (existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : {});

describe('harness secrets', () => {
  test('el manifiesto se valida', () => {
    assert.equal(loadManifest(repo).errors.length, 0);
    const bad = join(root, 'bad'); mkdirSync(join(bad, 'deploy'), { recursive: true });
    writeFileSync(join(bad, 'deploy', 'secrets.yaml'), 'secrets:\n  - { name: x, source: otra, envs: [] }\n');
    assert.ok(loadManifest(bad).errors.length >= 3);
  });
  test('status marca lo que falta y sale con 3', async () => {
    const r = await exec(['status']);
    assert.equal(r.code, 3);
    assert.match(r.out, /✘\tstaging\tJWT_SECRET\tgenerated\t\/tienda\/staging\/tienda-api\/JWT_SECRET/);
  });
  test('request indica el comando que ejecuta la persona', async () => {
    const r = await exec(['request']);
    assert.equal(r.code, 3);
    assert.match(r.out, /harness secrets set MP_TOKEN --env staging/);
    assert.doesNotMatch(r.out, /JWT_SECRET@?.*harness secrets set/);
  });
  test('generate crea los generables en SSM sin imprimir el valor y no pisa los existentes', async () => {
    const r = await exec(['generate']);
    assert.equal(r.code, 0, r.err);
    const d = db();
    const v = d[ssmPath({ slug: 'tienda', env: 'prod', repo: 'tienda-api', name: 'JWT_SECRET' })];
    assert.equal(v.type, 'SecureString');
    assert.equal(v.key, 'alias/tienda-prod');
    assert.ok(v.value.length >= 40);
    assert.ok(!r.out.includes(v.value) && !r.err.includes(v.value));
    const before = JSON.stringify(d);
    const again = await exec(['generate']);
    assert.match(again.out, /Nada que generar/);
    assert.equal(JSON.stringify(db()), before);
  });
  test('el valor nunca viaja por argv', () => {
    const lines = readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const v = Object.values(db())[0].value;
    assert.ok(lines.every((a) => !a.join(' ').includes(v)));
  });
  test('el archivo temporal con el valor se borra, también si aws falla', async () => {
    const f = fakeCtx(repo, { ...env, FAKE_AWS_FAIL: '1' });
    f.ctx.readSecret = async () => 'otro-valor';
    assert.equal(await run(['set', 'MP_TOKEN', '--env', 'staging', '--repo', 'tienda-api'], f.ctx), 1);
    const files = readFileSync(join(root, 'files.log'), 'utf8').trim().split('\n');
    assert.ok(files.length >= 3);
    assert.ok(files.every((p) => !existsSync(p)));
  });
  test('set guarda el valor de una persona, sin imprimirlo', async () => {
    const r = await exec(['set', 'MP_TOKEN', '--env', 'staging'], { readSecret: async () => 'tok-super-secreto\n' });
    assert.equal(r.code, 0, r.err);
    assert.equal(db()['/tienda/staging/tienda-api/MP_TOKEN'].value, 'tok-super-secreto');
    assert.ok(!r.out.includes('tok-super-secreto'));
    assert.equal((await exec(['status', '--env', 'staging'])).code, 0);
  });
  test('set sin terminal falla (así el agente no puede usarlo)', async () => {
    const r = await exec(['set', 'MP_TOKEN', '--env', 'staging']);
    assert.equal(r.code, 2);
    assert.match(r.err, /terminal interactiva/);
  });
  test('set rechaza un secreto generated', async () => {
    const r = await exec(['set', 'JWT_SECRET', '--env', 'prod'], { readSecret: async () => 'x' });
    assert.equal(r.code, 2);
  });
  test('rotate sobreescribe', async () => {
    const k = '/tienda/staging/tienda-api/JWT_SECRET';
    const antes = db()[k].value;
    const r = await exec(['generate', '--env', 'staging', '--rotate']);
    assert.match(r.out, /^rotado/);
    assert.notEqual(db()[k].value, antes);
  });
});

describe('bash-guard: harness secrets (§32)', () => {
  const d = (c) => evaluateBash(c, { currentBranch: 'feature/X-1-a', protectedBranches: ['main', 'develop'] }).decision;
  test('el agente no usa set ni rota', () => {
    assert.equal(d('harness secrets set MP_TOKEN --env staging'), 'deny');
    assert.equal(d('harness secrets generate --env staging --rotate'), 'deny');
  });
  test('generate en prod o sin ambiente pide confirmación; en staging pasa', () => {
    assert.equal(d('harness secrets generate --env prod'), 'ask');
    assert.equal(d('harness secrets generate'), 'ask');
    assert.equal(d('harness secrets generate --env staging'), null);
  });
  test('status y request pasan', () => {
    assert.equal(d('harness secrets status --env prod'), null);
    assert.equal(d('harness secrets request'), null);
  });
  test('sigue prohibido descifrar y escribir SSM directo', () => {
    assert.equal(d('aws ssm get-parameter --name /x --with-decryption'), 'deny');
    assert.equal(d('aws ssm put-parameter --name /x --value y --type SecureString'), 'deny');
  });
});
