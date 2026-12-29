import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../plugins/core/scripts/e2e.mjs';
import { codeHash, e2eEvidencePath } from '../../plugins/core/lib/evidence.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-e2e-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
const ID = 'X-1-a';
const PARENT = `feature/${ID}`;

// docker falso: registra argumentos, anota qué código recibió y escribe el JUnit.
const DOCKER = join(root, 'docker');
writeFileSync(DOCKER, `#!/bin/sh
echo "$*" >> "$FAKE_LOG"
case "$*" in
  "compose version"*) exit \${FAKE_VERSION_EXIT:-0} ;;
  info*) exit \${FAKE_INFO_EXIT:-0} ;;
  *" build"*) exit \${FAKE_BUILD_EXIT:-0} ;;
  *" run "*)
    echo "reports=$E2E_REPORTS_DIR" >> "$FAKE_LOG"
    echo "api=$(cat "$E2E_API_DIR/marca") app=$(cat "$E2E_APP_DIR/marca") schema=$(cat "$E2E_SCHEMA_DIR/marca")" >> "$FAKE_LOG"
    [ -n "$FAKE_JUNIT" ] && printf '%s' "$FAKE_JUNIT" > "$E2E_REPORTS_DIR/junit.xml"
    exit \${FAKE_RUN_EXIT:-0} ;;
  *" logs"*) echo "LOG DEL SERVICIO" ;;
esac
`);
chmodSync(DOCKER, 0o755);

const JUNIT = '<testsuite><testcase classname="registro.spec.ts" name="SC-X-1-1 registro" time="2.5"/></testsuite>';
let n = 0;

/** Repo con develop (marca "develop") y, si parent, la rama padre activa (marca "padre"). */
function repo(name, { parent = false } = {}) {
  const r = tmpRepo({ files: { marca: 'develop', '.harness/client.yaml': `repo:\n  name: ${name}\n`, 'compose.e2e.yaml': 'services: {}\n' } });
  if (parent) { r.run('switch', '-q', '-c', PARENT); r.write('marca', 'padre'); r.commit('feat: padre'); }
  return r;
}
const repos = (opts = { api: true, app: true }) => ({ api: repo('p-back', { parent: opts.api }), app: repo('p-front', { parent: opts.app }), schema: repo('p-liquibase', { parent: opts.schema }) });

async function e2e(rs, extraEnv = {}, argv) {
  const log = join(root, `log${n++}`);
  writeFileSync(log, '');
  const env = { ...process.env, HARNESS_DOCKER_BIN: DOCKER, FAKE_LOG: log, FAKE_JUNIT: JUNIT, HARNESS_PROFILE: '', CLAUDE_CONFIG_DIR: join(root, 'nada'), XDG_CACHE_HOME: join(root, 'cache'), ...extraEnv };
  const f = fakeCtx(rs.app.dir, env);
  const code = await run(argv ?? ['run', '--change', ID, '--api', rs.api.dir, '--schema', rs.schema.dir, '--app', rs.app.dir], f.ctx);
  return { code, out: f.stdout, err: f.stderr, log: readFileSync(log, 'utf8') };
}
const evidence = (dir) => (existsSync(join(dir, e2eEvidencePath(ID))) ? JSON.parse(readFileSync(join(dir, e2eEvidencePath(ID)), 'utf8')) : null);

describe('harness e2e run', () => {
  test('usa la rama padre si existe y develop si no', async () => {
    const rs = repos();
    const res = await e2e(rs);
    assert.equal(res.code, 0, res.err);
    assert.match(res.log, /api=padre app=padre schema=develop/);
  });
  test('verde: escribe evidencia con la huella de cada repo en los repos con rama padre', async () => {
    const rs = repos();
    const res = await e2e(rs);
    assert.equal(res.code, 0, res.err);
    const ev = evidence(rs.app.dir);
    assert.deepEqual(ev.repos, { 'p-back': codeHash(rs.api.dir), 'p-front': codeHash(rs.app.dir), 'p-liquibase': codeHash(rs.schema.dir) });
    assert.deepEqual(ev.cases, [{ name: 'SC-X-1-1 registro', status: 'passed', seconds: 2.5 }]);
    assert.ok(Number.isInteger(ev.seconds) && ev.seconds >= 0, 'duración total de la corrida');
    assert.deepEqual(evidence(rs.api.dir), ev);
    assert.equal(evidence(rs.schema.dir), null);
    const lines = res.log.split('\n');
    const project = `-p e2e-x-1-a-${process.pid}`;
    assert.ok(lines.some((l) => l.includes(project) && / build$/.test(l)), res.log);
    assert.ok(lines.some((l) => l.includes(project) && / run --rm -T e2e$/.test(l)), res.log);
    assert.ok(lines.some((l) => l.includes(project) && l.endsWith('down -v --remove-orphans --rmi local')), res.log);
  });
  test('el volumen de reportes va en la caché del usuario: Docker Desktop no comparte /tmp', async () => {
    const res = await e2e(repos());
    assert.match(res.log, new RegExp(`reports=${join(root, 'cache', 'harness', 'e2e')}/`));
  });
  test('borra las trazas de corridas con más de 7 días y conserva las recientes', async () => {
    const cache = join(root, 'cache', 'harness', 'e2e');
    const old = join(cache, 'vieja'); const recent = join(cache, 'reciente');
    for (const d of [old, recent]) mkdirSync(d, { recursive: true });
    const days = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
    utimesSync(old, days(8), days(8));
    utimesSync(recent, days(6), days(6));
    assert.equal((await e2e(repos())).code, 0);
    assert.ok(!existsSync(old));
    assert.ok(existsSync(recent));
  });
  test('árbol sucio en una rama padre: sale 1 sin levantar nada', async () => {
    const rs = repos();
    rs.api.write('sucio.txt', 'x');
    const res = await e2e(rs);
    assert.equal(res.code, 1);
    assert.match(res.err, /sucio\.txt/);
    assert.doesNotMatch(res.log, / build/);
  });
  test('un caso fallado, cero casos o sin junit: sale 1 y no escribe evidencia', async () => {
    const bad = [
      '<testsuite><testcase name="SC-X-1-1" time="1"><failure/></testcase></testsuite>',
      '<testsuite></testsuite>',
      '<testsuite><testcase name="SC-X-1-1"><skipped/></testcase></testsuite>',
      '',
    ];
    for (const junit of bad) {
      const rs = repos();
      const res = await e2e(rs, { FAKE_JUNIT: junit });
      assert.equal(res.code, 1, junit);
      assert.equal(evidence(rs.app.dir), null, junit);
      assert.match(res.log, /down -v/);
    }
  });
  test('down -v corre aunque falle el build o la corrida, y se muestran los logs', async () => {
    for (const env of [{ FAKE_BUILD_EXIT: '1' }, { FAKE_RUN_EXIT: '1' }]) {
      const rs = repos();
      const res = await e2e(rs, env);
      assert.equal(res.code, 1);
      assert.match(res.log, /logs --no-color/);
      assert.match(res.log, /down -v/);
      assert.equal(evidence(rs.app.dir), null);
    }
  });
  test('--keep no baja el ambiente', async () => {
    const rs = repos();
    const res = await e2e(rs, {}, ['run', '--change', ID, '--api', rs.api.dir, '--schema', rs.schema.dir, '--app', rs.app.dir, '--keep']);
    assert.equal(res.code, 0, res.err);
    assert.doesNotMatch(res.log, /down -v/);
  });
  test('rama padre en otro worktree: la evidencia va a ese worktree', async () => {
    const rs = repos();
    rs.api.run('switch', '-q', 'develop');
    const wt = join(root, `wt${n++}`);
    rs.api.run('worktree', 'add', '-q', wt, PARENT);
    const res = await e2e(rs);
    assert.equal(res.code, 0, res.err);
    assert.ok(evidence(wt));
    assert.equal(evidence(rs.api.dir), null);
  });
  test('rama padre sin abrir en ningún worktree, o sin rama padre en ningún repo: sale 1', async () => {
    const rs = repos();
    rs.api.run('switch', '-q', 'develop');
    const res = await e2e(rs);
    assert.equal(res.code, 1);
    assert.match(res.err, /switch feature\/X-1-a/);
    const none = repos({});
    const res2 = await e2e(none);
    assert.equal(res2.code, 1);
    assert.match(res2.err, /ningún repo tiene la rama/);
  });
  test('rama local atrasada respecto de origin: sale 1', async () => {
    const rs = repos();
    rs.api.run('update-ref', `refs/remotes/origin/${PARENT}`, 'HEAD');
    rs.api.run('reset', '-q', '--hard', 'HEAD~1');
    const res = await e2e(rs);
    assert.equal(res.code, 1);
    assert.match(res.err, /atrasada/);
  });
  test('sin docker: mensaje claro', async () => {
    const rs = repos();
    for (const env of [{ FAKE_VERSION_EXIT: '1' }, { HARNESS_DOCKER_BIN: join(root, 'no-existe') }]) {
      const res = await e2e(rs, env);
      assert.equal(res.code, 1);
      assert.match(res.err, /Docker/);
      assert.equal(evidence(rs.app.dir), null);
    }
  });
  test('Docker apagado (compose responde, el daemon no): lo dice y no construye nada', async () => {
    const res = await e2e(repos(), { FAKE_INFO_EXIT: '1' });
    assert.equal(res.code, 1);
    assert.match(res.err, /encendido/);
    assert.doesNotMatch(res.log, / build/);
  });
  test('rama padre ya integrada en develop: se prueba develop y no recibe evidencia', async () => {
    const rs = repos();
    rs.api.run('switch', '-q', 'develop');
    rs.api.run('merge', '-q', '--no-ff', '-m', 'merge', PARENT);
    rs.api.write('marca', 'develop-nuevo'); rs.api.commit('feat: después');
    const res = await e2e(rs);
    assert.equal(res.code, 0, res.err);
    assert.match(res.log, /api=develop-nuevo app=padre/);
    assert.equal(evidence(rs.api.dir), null);
  });
  test('uso: falta --change o el subcomando', async () => {
    const rs = repos();
    assert.equal((await e2e(rs, {}, ['run'])).code, 2);
    assert.equal((await e2e(rs, {}, [])).code, 2);
    assert.equal((await e2e(rs, {}, ['run', '--change', '../x', '--app', rs.app.dir])).code, 2);
  });
});

describe('harness e2e report', () => {
  test('tabla desde la evidencia; vencida si cambió el código', async () => {
    const rs = repos();
    const junit = '<testsuite><testcase name="SC-X-1-1 a|b" time="2.5"/><testcase name="SC-X-1-2 otro" time="1"/></testsuite>';
    assert.equal((await e2e(rs, { FAKE_JUNIT: junit })).code, 0);
    const report = () => e2e(rs, {}, ['report', '--change', ID]);
    assert.equal((await report()).code, 1, 'sin commit no hay evidencia');
    rs.app.commit('chore: evidencia');
    const res = await report();
    assert.equal(res.code, 0, res.err);
    assert.match(res.out, /\| Escenario\/caso \| Resultado \| Segundos \|/);
    assert.match(res.out, /\| SC-X-1-1 a\\\|b \| ✅ pasó \| 2\.5 \|/);
    assert.match(res.out, /SC-X-1-2 otro/);
    assert.match(res.out, /\d{4}-\d\d-\d\dT/);
    rs.app.write('marca', 'cambió'); rs.app.commit();
    const old = await report();
    assert.equal(old.code, 1);
    assert.match(old.err, /cambió/);
  });
});
