// Cada repo decide por su cuenta si el release está aprobado (release-promotion §4).
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify, parseApprovers } from '../../plugins/core/lib/promote/verify.mjs';
import { renderLock } from '../../plugins/core/lib/promote/lock.mjs';
import { run } from '../../plugins/core/scripts/promote.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const HEX = 'a'.repeat(64);
const REL = 'c'.repeat(40);
const LAST = 'd'.repeat(40);
const R = 'acme/acme-infra';
const LOCK = renderLock({ version: 1, components: { api: { version: 'v1.0.0', commit: 'b'.repeat(40), digest: `sha256:${HEX}`, run: 7 } } });
const YAML = 'components:\n  - { name: api, repo: acme-api, staging: cd-staging.yml, prod: cd-prod.yml }\n  - { name: web, repo: acme-app, staging: cd-staging.yml, prod: cd-prod.yml }\n';
const file = (text, sha) => ({ sha, encoding: 'base64', content: Buffer.from(text).toString('base64') });
const PR = { number: 5, head: { ref: 'release/prod' }, merged_at: '2026-01-01T00:00:00Z', base: { ref: 'main', repo: { full_name: R } } };

/** Respuestas de GitHub para un release vigente; `over` reemplaza o quita (undefined = 404). */
const responses = (env = 'prod', over = {}) => ({
  [`repos/${R}/contents/releases/${env}.lock?ref=${REL}`]: file(LOCK, 'blob1'),
  [`repos/${R}/contents/releases/${env}.lock?ref=main`]: file(LOCK, 'blob1'),
  [`repos/${R}/commits?sha=main&path=releases/${env}.lock&per_page=1`]: [{ sha: LAST }],
  [`repos/${R}/commits/${LAST}/pulls`]: [PR],
  [`repos/${R}/pulls/5`]: { ...PR, merged_by: { login: 'ana', type: 'User' } },
  [`repos/${R}/contents/deploy/release.yaml?ref=main`]: file(YAML, 'blob2'),
  ...over,
});
const api = (table) => (path) => { if (table[path] === undefined) throw new Error(`404 ${path}`); return table[path]; };
const check = (over, opts = {}) => () => verify({ api: api(responses('prod', over)), releaseRepo: R, release: REL, env: 'prod', repo: 'acme-api', approvers: ['ana'], ...opts });
const mergedBy = (login, type) => ({ [`repos/${R}/pulls/5`]: { ...PR, merged_by: { login, type } } });

describe('promote verify', () => {
  test('release vigente mergeado por una persona autorizada', () => {
    const r = check({}, { approvers: ['Ana'] })();
    assert.equal(r.name, 'api');
    assert.equal(r.entry.digest, `sha256:${HEX}`);
  });
  test('un release viejo se rechaza', () => {
    assert.throws(check({ [`repos/${R}/contents/releases/prod.lock?ref=${REL}`]: file(LOCK, 'viejo') }), /no es el release vigente/);
  });
  test('un push directo al lock se rechaza', () => {
    assert.throws(check({ [`repos/${R}/commits/${LAST}/pulls`]: [] }), /no viene de un PR mergeado/);
  });
  test('un PR abierto, hacia otra rama o de otro repo no basta', () => {
    for (const pr of [{ ...PR, merged_at: null }, { ...PR, base: { ...PR.base, ref: 'develop' } }, { ...PR, base: { ref: 'main', repo: { full_name: 'otro/fork' } } }]) {
      assert.throws(check({ [`repos/${R}/commits/${LAST}/pulls`]: [pr] }), /no viene de un PR mergeado/);
    }
  });
  test('una promoción develop → main que arrastra el lock no aprueba un release; un revert sí', () => {
    assert.throws(check({ [`repos/${R}/commits/${LAST}/pulls`]: [{ ...PR, head: { ref: 'develop' } }] }), /no viene de un PR mergeado/);
    assert.equal(check({ [`repos/${R}/commits/${LAST}/pulls`]: [{ ...PR, head: { ref: 'revert-5-release/prod' } }] })().name, 'api');
  });
  test('mergeado por un bot se rechaza aunque esté en la lista', () => {
    assert.throws(check(mergedBy('acme-bot[bot]', 'Bot'), { approvers: ['acme-bot[bot]'] }), /lo mergeó un bot/);
  });
  test('mergeado por alguien sin autorización, o sin lista, se rechaza', () => {
    assert.throws(check(mergedBy('luis', 'User')), /no está en prod-approvers/);
    assert.throws(check({}, { approvers: [] }), /no está en prod-approvers/);
    assert.throws(check({ [`repos/${R}/pulls/5`]: PR }), /no se sabe quién/);
  });
  test('repo que no está en el release se rechaza', () => {
    assert.throws(check({}, { repo: 'acme-otro' }), /no tiene entrada/);
    assert.throws(check({}, { repo: 'acme-app' }), /no tiene entrada/);
  });
  test('datos de entrada inválidos se rechazan sin consultar', () => {
    const never = () => { throw new Error('no debía consultar'); };
    assert.throws(check({}, { api: never, release: 'main' }), /release/);
    assert.throws(check({}, { api: never, env: 'dev' }), /ambiente/);
    assert.throws(check({}, { api: never, releaseRepo: 'acme' }), /repo/);
  });
  test('parseApprovers ignora comentarios y líneas vacías', () => {
    assert.deepEqual(parseApprovers('# prod\nana\n\n luis  # respaldo\n'), ['ana', 'luis']);
  });
});

describe('harness promote verify', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-promote-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'approvers'), 'ana\n');
  /** gh falso: responde `gh api <path>` desde un JSON; 404 si no está. */
  const fakeGh = (name, table) => {
    const f = join(dir, name);
    writeFileSync(`${f}.json`, JSON.stringify(table));
    writeFileSync(f, `#!${process.execPath}\nconst t = JSON.parse(require('fs').readFileSync(${JSON.stringify(`${f}.json`)}, 'utf8'));\nconst r = t[process.argv[3]];\nif (r === undefined) { console.error('HTTP 404'); process.exit(1); }\nprocess.stdout.write(JSON.stringify(r));\n`);
    chmodSync(f, 0o755);
    return f;
  };
  const cli = async (gh, out, extra = []) => {
    const f = fakeCtx(dir, { HARNESS_GH_BIN: gh });
    const code = await run(['verify', '--release-repo', R, '--release', REL, '--env', 'prod', '--repo', 'acme-api', '--approvers', 'approvers', '--out', out, ...extra], f.ctx);
    return { code, out: f.stdout, err: f.stderr };
  };
  test('aprobado: escribe el lock para el despliegue', async () => {
    const r = await cli(fakeGh('gh-ok', responses()), 'ok.lock');
    assert.equal(r.code, 0, r.err);
    assert.equal(readFileSync(join(dir, 'ok.lock'), 'utf8'), `RELEASE_TAG=v1.0.0\nIMAGE_DIGEST=sha256:${HEX}\n`);
  });
  test('GitHub no responde: rechaza y no escribe nada', async () => {
    const r = await cli(fakeGh('gh-404', {}), 'no.lock');
    assert.equal(r.code, 1);
    assert.ok(!existsSync(join(dir, 'no.lock')));
  });
  test('uso incorrecto sale con 2', async () => {
    const f = fakeCtx(dir, {});
    assert.equal(await run(['verify', '--env', 'prod'], f.ctx), 2);
    assert.equal(await run(['otra'], fakeCtx(dir, {}).ctx), 2);
  });
});
