import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../plugins/core/scripts/project.mjs';
import { run as scaffold } from '../../plugins/core/scripts/scaffold.mjs';
import { run as coverage } from '../../plugins/core/scripts/spec-coverage.mjs';
import { resolveProject } from '../../plugins/core/lib/project.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-project-'));
after(() => rmSync(root, { recursive: true, force: true }));
const profile = join(root, 'profile.yaml');
writeFileSync(profile, `client: cliente-x
root: ${root}
project:
  name: Tienda
  key: TND
  repos:
    - name: tienda-especificaciones
      role: specs
      stack: docs
    - name: tienda-api
      role: api
      stack: nest
    - name: tienda-movil
      role: app
      stack: expo
      path: ${join(root, 'apps', 'movil')}
`);
const env = { HARNESS_PROFILE: profile };
const exec = async (fn, argv, cwd = root) => { const f = fakeCtx(cwd, env); const code = await fn(argv, f.ctx); return { code, out: f.stdout, err: f.stderr }; };

describe('harness project (repos y clave configurables)', () => {
  test('resuelve clave, nombres reales, roles y rutas', async () => {
    const r = await exec(run, ['show', '--json']);
    assert.equal(r.code, 0, r.err);
    const p = JSON.parse(r.out);
    assert.equal(p.key, 'TND');
    assert.deepEqual(p.repos.map((x) => x.name), ['tienda-especificaciones', 'tienda-api', 'tienda-movil']);
    assert.equal(p.repos[0].path, join(root, 'tienda-especificaciones'));
    assert.equal(p.repos[2].path, join(root, 'apps', 'movil'));
  });
  test('filtra por rol y devuelve la clave', async () => {
    assert.match((await exec(run, ['repos', '--role', 'api'])).out, /^tienda-api\tapi\tnest/);
    assert.equal((await exec(run, ['key'])).out.trim(), 'TND');
    assert.equal((await exec(run, ['specs'])).out.trim(), join(root, 'tienda-especificaciones', 'openspec'));
  });
  test('current detecta el repo por ruta', async () => {
    mkdirSync(join(root, 'tienda-api', 'src'), { recursive: true });
    const r = await exec(run, ['current'], join(root, 'tienda-api', 'src'));
    assert.match(r.out, /^tienda-api/);
  });
  test('check exige clave válida y roles conocidos', () => {
    const bad = resolveProject({ root, raw: { project: { key: 'proj', repos: [{ name: 'a', role: 'frontend' }, { role: 'api' }] } } });
    assert.equal(bad.errors.length, 3);
    const none = resolveProject({ root, raw: {} });
    assert.match(none.errors[0], /Falta project.key/);
  });
  test('compatibilidad: tracker.project sirve como clave', () => {
    assert.equal(resolveProject({ raw: { tracker: { project: 'OLD' } } }).key, 'OLD');
  });
  test('scaffold toma clave, repo, tipo y hub del perfil', async () => {
    const dest = join(root, 'tienda-api');
    const r = await exec(scaffold, ['--dest', dest, '--var', 'DESCRIPTION=API de la tienda', '--json']);
    assert.equal(r.code, 0, r.out + r.err);
    const claude = readFileSync(join(dest, 'CLAUDE.md'), 'utf8');
    assert.match(claude, /^# tienda-api/);
    assert.match(claude, /Jira `TND`/);
    assert.match(claude, /`tienda-especificaciones`/);
    assert.match(readFileSync(join(dest, 'Taskfile.yml'), 'utf8'), /contract:diff/); // tipo nest por stack
  });
  test('--var gana sobre el perfil', async () => {
    const dest = join(root, 'apps', 'movil');
    await exec(scaffold, ['expo', '--dest', dest, '--var', 'DESCRIPTION=App', '--var', 'REPO=otro-nombre']);
    assert.match(readFileSync(join(dest, 'README.md'), 'utf8'), /^# otro-nombre/);
  });
  test('spec-coverage usa el hub de specs del perfil por defecto', async () => {
    const ch = join(root, 'tienda-especificaciones', 'openspec', 'changes', 'TND-1-x');
    mkdirSync(ch, { recursive: true });
    writeFileSync(join(ch, 'proposal.md'), '- SC-TND-1-1 WHEN a THEN b\n');
    mkdirSync(join(root, 'tienda-api', 'reports'), { recursive: true });
    writeFileSync(join(root, 'tienda-api', 'reports', 'junit.xml'), '<testsuite><testcase name="SC-TND-1-1 ok"/></testsuite>');
    const r = await exec(coverage, ['--change', 'TND-1-x', '--reports', 'reports'], join(root, 'tienda-api'));
    assert.equal(r.code, 0, r.out + r.err);
  });
});

describe('perfil con mapas de flujo y rutas relativas', () => {
  test('yaml-lite entiende { k: v } en listas, anidado y con comillas', async () => {
    const { parseYaml } = await import('../../plugins/core/lib/yaml-lite.mjs');
    const y = parseYaml(`repos:
  - { name: a-docs, role: specs, stack: docs }
  - { name: "b, c", tags: [x, y], meta: { k: 1 } }   # comentario
`);
    assert.deepEqual(y.repos[0], { name: 'a-docs', role: 'specs', stack: 'docs' });
    assert.deepEqual(y.repos[1], { name: 'b, c', tags: ['x', 'y'], meta: { k: 1 } });
  });
  test('path relativo se resuelve contra root, no contra el cwd', () => {
    const p = resolveProject({ root: '/w/acme', raw: { project: { key: 'ACME', repos: [
      { name: 'acme-api', role: 'api', path: 'repo/acme-api' },
      { name: 'acme-app', role: 'app', path: '/otro/acme-app' },
    ] } } });
    assert.deepEqual(p.errors, []);
    assert.equal(p.repos[0].path, '/w/acme/repo/acme-api');
    assert.equal(p.repos[1].path, '/otro/acme-app');
  });
});
