// Formato del release del producto: componentes, lock aprobado y lock de staging.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseRelease, parseLock, renderLock, parseStagingLock, toEnvLock } from '../../plugins/core/lib/promote/lock.mjs';

const HEX = 'a'.repeat(64);
const SHA = 'b'.repeat(40);
const entry = (o = {}) => ({ version: 'v1.0.0', commit: SHA, digest: `sha256:${HEX}`, run: 7, ...o });
const YAML = `# orden de despliegue
components:
  - { name: esquema, repo: acme-db, staging: cd-staging.yml, prod: cd-prod.yml }
  - { name: api, repo: acme-api, staging: cd-staging.yml, prod: cd-prod.yml }
`;

describe('promote: formatos', () => {
  test('parseRelease conserva el orden y rechaza repetidos', () => {
    assert.deepEqual(parseRelease(YAML)[0], { name: 'esquema', repo: 'acme-db', staging: 'cd-staging.yml', prod: 'cd-prod.yml' });
    assert.deepEqual(parseRelease(YAML).map((c) => c.name), ['esquema', 'api']);
    assert.throws(() => parseRelease(YAML.replace('name: api', 'name: esquema')), /repetido/);
    assert.throws(() => parseRelease(YAML.replace('acme-api', 'acme-db')), /repetido/);
  });
  test('parseRelease rechaza lo vacío, lo incompleto y lo que no es un nombre', () => {
    assert.throws(() => parseRelease('components: []\n'), /componentes/);
    assert.throws(() => parseRelease('# solo comentarios\n'), /componentes/);
    assert.throws(() => parseRelease(YAML.replace(', prod: cd-prod.yml }', ' }')), /prod/);
    assert.throws(() => parseRelease(YAML.replace('acme-db', '../otro')), /repo/);
    assert.throws(() => parseRelease(YAML.replace('name: api', 'name: __proto__')), /name/);
  });
  test('parseLock ida y vuelta', () => {
    const ok = { version: 1, components: { esquema: entry(), api: entry({ digest: HEX }) } };
    assert.deepEqual(parseLock(renderLock(ok)), ok);
    assert.match(renderLock(ok), /\n$/);
  });
  test('un ensayo lleva su número y se conserva', () => {
    const r = { version: 1, rehearsal: 99, components: { api: entry() } };
    assert.deepEqual(parseLock(renderLock(r)), r);
    assert.throws(() => parseLock(JSON.stringify({ ...r, rehearsal: '$(id)' })), /rehearsal/);
  });
  test('parseLock rechaza valores que podrían inyectar texto', () => {
    for (const bad of [{ version: 'v1\nX=1' }, { version: '$(id)' }, { version: undefined }, { digest: 'latest' }, { digest: `sha256:${HEX}\n` }, { commit: 'main' }, { run: 'x' }]) {
      assert.throws(() => parseLock(JSON.stringify({ version: 1, components: { api: entry(bad) } })), undefined, JSON.stringify(bad));
    }
    assert.throws(() => parseLock('{"version":2,"components":{}}'), /formato/);
    assert.throws(() => parseLock('no json'), /JSON/);
  });
  test('parseStagingLock y toEnvLock distinguen imagen y bundle', () => {
    assert.deepEqual(parseStagingLock(`RELEASE_TAG=v1\nCOMMIT=${SHA}\nIMAGE_DIGEST=sha256:${HEX}\n`), { version: 'v1', commit: SHA, digest: `sha256:${HEX}` });
    assert.equal(parseStagingLock(`RELEASE_TAG=v1\nCOMMIT=${SHA}\nARTIFACT_SHA256=${HEX}\n`).digest, HEX);
    assert.equal(toEnvLock(entry()), `RELEASE_TAG=v1.0.0\nIMAGE_DIGEST=sha256:${HEX}\n`);
    assert.equal(toEnvLock(entry({ digest: HEX })), `RELEASE_TAG=v1.0.0\nARTIFACT_SHA256=${HEX}\n`);
    assert.throws(() => parseStagingLock(`RELEASE_TAG=v1\nCOMMIT=${SHA}\n`), /IMAGE_DIGEST o ARTIFACT_SHA256/);
    assert.throws(() => parseStagingLock(`RELEASE_TAG=v1\nCOMMIT=${SHA}\nIMAGE_DIGEST=sha256:${HEX}\nARTIFACT_SHA256=${HEX}\n`), /IMAGE_DIGEST o ARTIFACT_SHA256/);
  });
});
