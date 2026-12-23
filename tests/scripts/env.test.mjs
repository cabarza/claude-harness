import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseVars } from '../../plugins/core/lib/vars.mjs';
import { run } from '../../plugins/core/scripts/env.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-env-'));
after(() => rmSync(root, { recursive: true, force: true }));
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (dir, p, c) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); };

const entry = (over = {}) => {
  const e = { name: 'DEPLOY_INSTANCE_ID', repos: '[acme-api]', env: 'staging', output: 'app.staging.id', ...over };
  return Object.entries(e).filter(([, v]) => v !== undefined).map(([k, v], i) => `${i ? '    ' : '  - '}${k}: ${v}`).join('\n');
};
const manifest = (...entries) => `tofu_dir: infra/tofu\nbackend: { bucket: b, region: us-east-1 }\nvars:\n${entries.join('\n')}\n`;
const MANIFEST = manifest(
  entry({ description: 'Instancia de despliegue' }),
  entry({ name: 'APP_BASE_URL', output: 'web.url', file: 'deploy/envs/staging.env' }),
  entry({ name: 'API_URL', output: 'fqdn', format: '"https://{}"' }),
  entry({ name: 'AWS_REGION', env: 'all', output: undefined, value: 'us-east-1' }),
);
const OUTPUTS = {
  app: { sensitive: false, value: { staging: { id: 'i-nuevo' } } },
  web: { sensitive: false, value: { url: 'https://d1.example.invalid' } },
  fqdn: { sensitive: false, value: 'api.staging.acme.invalid' },
  clave: { sensitive: true, value: 'no-imprimir' },
  raro: { sensitive: false, value: 'con espacios $x' },
};

let n = 0;
/** Proyecto con repo de infra y repo de app, ambos con origin local publicado en develop. */
function project({ yaml = MANIFEST, outputs = OUTPUTS, vars = {} } = {}) {
  const base = join(root, `p${n++}`);
  const mk = (name, files) => {
    const dir = join(base, name); const origin = join(base, 'origins', `${name}.git`);
    mkdirSync(dir, { recursive: true }); mkdirSync(origin, { recursive: true });
    sh(origin, 'init', '-q', '--bare', '-b', 'develop');
    sh(dir, 'init', '-q', '-b', 'develop'); sh(dir, 'config', 'user.email', 't@example.invalid'); sh(dir, 'config', 'user.name', 'T'); sh(dir, 'config', 'commit.gpgsign', 'false');
    for (const [p, c] of Object.entries(files)) put(dir, p, c);
    sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', 'chore: init');
    // El slug sale de la URL declarada; git la reescribe al bare local.
    sh(dir, 'config', `url.${origin}.insteadOf`, `https://github.com/acme/${name}.git`);
    sh(dir, 'remote', 'add', 'origin', `https://github.com/acme/${name}.git`);
    sh(dir, 'push', '-q', '-u', 'origin', 'develop');
    return dir;
  };
  const infra = mk('acme-infra', { 'deploy/vars.yaml': yaml, 'infra/tofu/backend.tf': '# backend de develop\n' });
  const api = mk('acme-api', { 'deploy/envs/staging.env': '# cfg\nAPP_BASE_URL=https://viejo.invalid\nOTRA=1\n', 'deploy/secrets.yaml': 'secrets:\n  - { name: JWT_SECRET, source: generated, envs: [staging] }\n' });

  const db = join(base, 'vars.json'); const log = join(base, 'calls.log'); const tflog = join(base, 'tofu.log');
  writeFileSync(db, JSON.stringify(vars));
  const gh = join(base, 'gh');
  writeFileSync(gh, `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
const db = JSON.parse(fs.readFileSync(${JSON.stringify(db)}, 'utf8'));
const opt = (f) => (a.includes(f) ? a[a.indexOf(f) + 1] : '');
const key = opt('-R') + '|' + opt('--env');
if (opt('--env') === 'production') { console.error('HTTP 404: Not Found'); process.exit(1); }
if (a[1] === 'list') console.log(JSON.stringify(Object.entries(db[key] || {}).map(([name, value]) => ({ name, value }))));
else if (a[1] === 'set') { (db[key] ||= {})[a[2]] = opt('--body'); fs.writeFileSync(${JSON.stringify(db)}, JSON.stringify(db)); }
`);
  const tofu = join(base, 'tofu');
  writeFileSync(tofu, `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv.slice(2);
const dir = a.find((x) => x.startsWith('-chdir=')).slice(7);
fs.appendFileSync(${JSON.stringify(tflog)}, a.join(' ') + ' | ' + fs.readFileSync(dir + '/backend.tf', 'utf8').trim() + '\\n');
if (a.includes('output')) console.log(${JSON.stringify(JSON.stringify(outputs))});
`);
  chmodSync(gh, 0o755); chmodSync(tofu, 0o755);
  const env = { HARNESS_GH_BIN: gh, HARNESS_TOFU_BIN: tofu, CLAUDE_CONFIG_DIR: join(base, 'cfg') };
  const exec = async (...argv) => {
    const f = fakeCtx(infra, env);
    const code = await run([...argv, '--repos-dir', base], f.ctx);
    return { code, out: f.stdout, err: f.stderr };
  };
  const stored = () => JSON.parse(readFileSync(db, 'utf8'));
  const sets = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('["variable","set"')).length : 0);
  return { base, infra, api, exec, stored, sets, tflog };
}

describe('parseVars: rechazos', () => {
  const bad = (over) => parseVars(manifest(entry(over))).errors.join(' ');
  test('un manifiesto válido no tiene errores', () => assert.deepEqual(parseVars(MANIFEST).errors, []));
  test('frenos e identidades', () => {
    for (const name of ['MERGE_BOT_ENABLED', 'INFRA_ALLOW_DESTROY', 'DEPLOY_ENABLED', 'HUB_REPO', 'MERGE_APP_CLIENT_ID', 'HARNESS_LABELS']) assert.match(bad({ name }), /reservad/, name);
  });
  test('nombres de secreto', () => {
    for (const name of ['JWT_SECRET', 'GHCR_TOKEN', 'DB_PASSWORD', 'APP_PRIVATE_KEY']) assert.match(bad({ name }), /secreto/, name);
  });
  test('origen, ambiente y destino', () => {
    assert.match(bad({ value: 'x' }), /output o value/);
    assert.match(bad({ output: undefined }), /output o value/);
    assert.match(bad({ env: 'qa' }), /env/);
    assert.match(bad({ repos: '[]' }), /repos/);
    assert.match(bad({ file: 'deploy/envs/prod.env' }), /deploy\/envs\/staging\.env/);
    assert.match(bad({ file: '../x.env' }), /deploy\/envs/);
    assert.match(parseVars(manifest(entry(), entry())).errors.join(' '), /duplicada/);
    assert.match(parseVars('tofu_dir: ../fuera\nvars: []\n').errors.join(' '), /tofu_dir/);
  });
});

describe('harness env', () => {
  test('status lista lo que falta, difiere o sobra, y sale con 3', async () => {
    const p = project({ vars: { 'acme/acme-api|staging': { DEPLOY_INSTANCE_ID: 'i-viejo' }, 'acme/acme-api|': { SOBRANTE: '1' } } });
    const r = await p.exec('status');
    assert.equal(r.code, 3, r.err);
    assert.match(r.out, /difiere\tstaging\tacme-api\tDEPLOY_INSTANCE_ID/);
    assert.match(r.out, /falta\tall\tacme-api\tAWS_REGION/);
    assert.match(r.out, /sin declarar.*SOBRANTE/);
    assert.equal(p.sets(), 0);
  });
  test('apply --env staging carga solo staging, actualiza el .env y es idempotente', async () => {
    const p = project();
    const r = await p.exec('apply', '--env', 'staging');
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(p.stored(), { 'acme/acme-api|staging': { DEPLOY_INSTANCE_ID: 'i-nuevo', API_URL: 'https://api.staging.acme.invalid' } });
    assert.equal(readFileSync(join(p.api, 'deploy/envs/staging.env'), 'utf8'), '# cfg\nAPP_BASE_URL=https://d1.example.invalid\nOTRA=1\n');
    assert.match(r.out, /PR/);
    const again = await p.exec('apply', '--env', 'staging');
    assert.match(again.out, /Nada que aplicar/);
    assert.equal(p.sets(), 2);
  });
  test('apply usa el manifiesto y el backend.tf de origin/develop, no los locales', async () => {
    const p = project();
    put(p.infra, 'deploy/vars.yaml', manifest(entry({ name: 'INYECTADA', output: undefined, value: 'x' })));
    put(p.infra, 'infra/tofu/backend.tf', '# backend local manipulado\n');
    assert.equal((await p.exec('apply', '--env', 'staging')).code, 0);
    assert.equal(p.stored()['acme/acme-api|staging'].INYECTADA, undefined);
    const log = readFileSync(p.tflog, 'utf8');
    assert.match(log, /backend de develop/);
    assert.doesNotMatch(log, /manipulado/);
  });
  test('si un valor falla no se escribe nada', async () => {
    for (const [over, motivo] of [
      [{ output: 'no.existe' }, /no existe el output/],
      [{ output: 'clave' }, /sensitive/],
      [{ output: 'raro', file: 'deploy/envs/staging.env' }, /no se puede escribir/],
      [{ output: 'app' }, /no es un valor simple/],
      [{ env: 'prod' }, /production/],
    ]) {
      const p = project({ yaml: manifest(entry(), entry({ name: 'OTRA_COSA', ...over })) });
      const r = await p.exec('apply');
      assert.equal(r.code, 1, r.out);
      assert.match(r.err, motivo);
      assert.equal(p.sets(), 0);
      assert.ok(!(r.out + r.err).includes('no-imprimir'));
    }
  });
  test('docs es determinista, sin valores de secretos, y --check detecta cambios', async () => {
    const p = project();
    assert.equal((await p.exec('docs', '--check')).code, 1);
    assert.equal((await p.exec('docs')).code, 0);
    const md = readFileSync(join(p.infra, 'docs/variables.md'), 'utf8');
    assert.match(md, /\| `DEPLOY_INSTANCE_ID` \| acme-api \| staging \| output `app\.staging\.id` \|.*Instancia de despliegue/);
    assert.match(md, /JWT_SECRET/);
    assert.ok(!md.includes('i-nuevo'));
    assert.equal((await p.exec('docs', '--check')).code, 0);
    assert.equal(existsSync(p.tflog), false);
  });
});
