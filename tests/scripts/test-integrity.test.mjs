import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../../plugins/core/scripts/test-integrity.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

// develop con un test bloqueado; la rama feature lo modifica.
function repoWithLockedTest() {
  const r = tmpRepo({ files: { 'src/a.spec.ts': "it('a', () => expect(1).toBe(1));\n", '.harness/locked-tests': 'src/a.spec.ts\n' } });
  r.run('switch', '-q', '-c', 'feature/PROJ-1-x');
  r.write('src/a.spec.ts', "it('a', () => expect(2).toBe(2));\n");
  r.commit('test: cambia test bloqueado');
  return r;
}
const exec = async (r, argv, env = {}) => {
  const f = fakeCtx(r.dir, env);
  const code = await run(['--base', 'develop', ...argv], f.ctx);
  return { code, out: f.stdout };
};

describe('harness test-integrity: tests bloqueados y labels', () => {
  const repos = [];
  after(() => repos.forEach((r) => r.cleanup()));
  const repo = () => { const r = repoWithLockedTest(); repos.push(r); return r; };

  test('en CI sin label: falla', async () => {
    const r = await exec(repo(), [], { CI: 'true', HARNESS_PR: '1' });
    assert.equal(r.code, 1);
    assert.match(r.out, /\[test-bloqueado\] src\/a\.spec\.ts/);
  });

  test('en CI con label spec-changed: pasa y el test puede seguir bloqueado', async () => {
    const r = await exec(repo(), [], { CI: 'true', HARNESS_PR: '1', HARNESS_LABELS: 'spec-changed' });
    assert.equal(r.code, 0, r.out);
  });

  test('fuera de la CI: queda pendiente, no falla, e ignora HARNESS_LABELS y --labels', async () => {
    const rp = repo();
    const r = await exec(rp, [], { HARNESS_LABELS: 'spec-changed' });
    assert.equal(r.code, 0);
    assert.match(r.out, /pendiente\(s\) de aprobación en el PR/);
    const j = await exec(rp, ['--labels', 'spec-changed', '--json'], {});
    const o = JSON.parse(j.out);
    assert.equal(o.pending.length, 1);
    assert.equal(o.violations.length, 0);
  });

  test('CI por push (sin HARNESS_PR): pendiente, no falla', async () => {
    const r = await exec(repo(), [], { CI: 'true' });
    assert.equal(r.code, 0);
    assert.match(r.out, /pendiente/);
  });

  test('--strict (SubagentStop): falla fuera de la CI', async () => {
    const r = await exec(repo(), ['--strict'], { HARNESS_LABELS: 'spec-changed' });
    assert.equal(r.code, 1);
  });

  test('fuera de la CI: .only sigue fallando', async () => {
    const rp = repo();
    rp.write('src/b.spec.ts', "it.only('b', () => {});\n");
    rp.commit('test: b');
    const r = await exec(rp, [], {});
    assert.equal(r.code, 1);
    assert.match(r.out, /\[focus\]/);
  });

  test('quitar un test del bloqueo sin spec: pendiente local, falla en CI', async () => {
    const rp = tmpRepo({ files: { 'src/a.spec.ts': 'x\n', '.harness/locked-tests': 'src/a.spec.ts\n' } });
    repos.push(rp);
    rp.run('switch', '-q', '-c', 'feature/PROJ-1-x');
    rp.write('.harness/locked-tests', '');
    rp.commit('chore: desbloquea');
    assert.equal((await exec(rp, [], {})).code, 0);
    assert.equal((await exec(rp, [], { CI: '1', HARNESS_PR: '1' })).code, 1);
  });
});
