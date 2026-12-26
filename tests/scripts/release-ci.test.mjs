// La CI del harness no deja pasar a main una versión que ya tiene tag: evita publicar un tag sin el cambio de versión.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'harness-relci-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('un PR hacia main exige una versión sin tag', () => {
  const m = /- name: La versión no está publicada\n\s+if: github\.base_ref == 'main'\n\s+run: \|\n((?: {10}.*\n)+)/.exec(ci);
  assert.ok(m, 'falta el paso');
  const body = m[1].replace(/^ {10}/gm, '');
  writeFileSync(join(dir, 'package.json'), '{"version":"9.9.9"}');
  const go = (code) => {
    writeFileSync(join(dir, 'git'), `#!/bin/sh\ncase "$*" in *refs/tags/v9.9.9) exit ${code};; esac\nexit 99\n`); chmodSync(join(dir, 'git'), 0o755);
    const r = spawnSync('bash', ['-e', '-c', body], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    return [r.status, r.stdout + r.stderr];
  };
  assert.equal(go(2)[0], 0, 'sin tag pasa');
  const [status, out] = go(0);
  assert.equal(status, 1); assert.match(out, /v9\.9\.9 ya está publicada/);
  assert.notEqual(go(128)[0], 0, 'un error de red no se toma como «sin tag»');
});
