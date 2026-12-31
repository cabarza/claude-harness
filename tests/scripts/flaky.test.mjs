import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { run, judge } from '../../plugins/core/scripts/flaky.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-flaky-'));
const repo = tmpRepo({ files: { 'src/a.spec.ts': "describe('x', () => {\nit('SC-PROJ-1-5 cierra', f);\nit('otra', f);\nit.each([1])('SC-PROJ-1-6 caso %s fin', f);\n});\n" } });
after(() => { rmSync(root, { recursive: true, force: true }); repo.cleanup(); });

const xml = (cases) => `<testsuite>${cases.map(([name, error]) => `<testcase classname="x ${name}" name="x ${name}">${error ? `<failure>${error}</failure>` : ''}</testcase>`).join('')}</testsuite>`;
const OK = xml([['SC-PROJ-1-5 cierra'], ['otra']]);
const BAD = xml([['SC-PROJ-1-5 cierra', 'Error: Expected: 1&#10;Received: 2'], ['otra']]);
const put = (s) => `echo '${s}' > "$HARNESS_TEST_REPORTS/junit.xml"`;
// Solo la carga de esta medición: puede haber otra corriendo en la máquina.
const LOAD = 'ps -o args= --ppid $PPID | grep -q "[h]arness-carga"';
let n = 0;
/** PATH con un `task` falso: $N es el número de corrida. */
function env(script, { list = '* test:repeat:', docker = 'exit 1' } = {}) {
  const dir = join(root, `e${n++}`);
  mkdirSync(join(dir, 'tmp'), { recursive: true });
  const bin = (name, body) => { writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, name), 0o755); };
  bin('task', `[ "$1" = --list-all ] && { echo '${list}'; exit 0; }\necho "$1|$HARNESS_TEST_FILE|$HARNESS_TEST_NAME|$HARNESS_TEST_RANDOM" >> ${dir}/calls\nN=$(wc -l < ${dir}/calls)\n${script}`);
  bin('docker', docker); bin('podman', 'exit 1');
  return { dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TMPDIR: join(dir, 'tmp'), HARNESS_KILL_GRACE_MS: '500' } };
}
const ARGS = ['check', '--file', 'src/a.spec.ts', '--name', 'SC-PROJ-1-5', '--times', '4'];
async function go(script, { argv = ARGS, ...o } = {}) {
  const e = env(script, o);
  const f = fakeCtx(repo.dir, e.env);
  const code = await run(argv, f.ctx);
  const calls = existsSync(join(e.dir, 'calls')) ? readFileSync(join(e.dir, 'calls'), 'utf8').trim().split('\n') : [];
  return { code, out: f.stdout, err: f.stderr, calls, left: readdirSync(join(e.dir, 'tmp')) };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('judge', () => {
  const r = (...s) => judge(s.map((status) => ({ condition: 'sola', status })));
  assert.equal(r('passed', 'failed'), 'inestable');
  assert.equal(r('failed', 'failed', 'missing'), 'falla-siempre');
  assert.equal(r('passed', 'passed', 'missing'), 'no-reproducida');
  assert.equal(r('passed', 'missing', 'missing'), 'sin-medicion');
  assert.equal(r('missing'), 'sin-medicion');
  assert.equal(r(), 'sin-medicion');
});

describe('harness flaky check', () => {
  test('estable: corre las tres condiciones y sale 0', async () => {
    const r = await go(put(OK));
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /No se reprodujo/);
    assert.equal(r.calls.length, 4 + 4 + 4);
    assert.equal(r.calls[0], 'test:repeat|src/a.spec.ts|SC-PROJ-1-5 cierra|');
    assert.equal(r.calls.at(-1), 'test:repeat|||1');
    assert.deepEqual(r.left, []);
  });
  test('alternada: inestable, con condición, conteo y primer error', async () => {
    const r = await go(`if [ $((N % 2)) = 0 ]; then ${put(BAD)}; exit 1; else ${put(OK)}; fi`);
    assert.equal(r.code, 1);
    assert.match(r.out, /Inestable/);
    assert.match(r.out, /sola: falló 2 de 4/i);
    assert.match(r.out, /Expected: 1\n\s*Received: 2/);
  });
  test('siempre roja: falla siempre, y no repite las demás condiciones', async () => {
    const r = await go(`${put(BAD)}; exit 1`);
    assert.equal(r.code, 1);
    assert.match(r.out, /Falla siempre/);
    assert.equal(r.calls.length, 4);
  });
  test('falla solo con las demás, o solo con carga', async () => {
    const rnd = await go(`if [ -n "$HARNESS_TEST_RANDOM" ]; then ${put(BAD)}; else ${put(OK)}; fi`);
    assert.equal(rnd.code, 1);
    assert.match(rnd.out, /con las demás, en orden aleatorio: falló 4 de 4/i);
    const load = await go(`if ${LOAD}; then ${put(BAD)}; else ${put(OK)}; fi`);
    assert.equal(load.code, 1);
    assert.match(load.out, /con la máquina cargada: falló 4 de 4/i);
    assert.match(load.out, /con las demás, en orden aleatorio: falló 0 de 4/i);
  });
  test('sin JUnit o sin la prueba: sin medición, con la salida de la tarea, y no insiste', async () => {
    for (const s of ['echo "no arranca la base"; exit 1', put(xml([['otra']]))]) {
      const r = await go(s);
      assert.equal(r.code, 2);
      assert.match(r.err, /Sin medición/);
      assert.equal(r.calls.length, 2);
    }
    assert.match((await go('echo "no arranca la base"; exit 1')).err, /no arranca la base/);
  });
  test('una corrida sin JUnit entre otras buenas se informa y no cuenta como aprobada', async () => {
    const r = await go(`[ $N = 3 ] || ${put(OK)}`);
    assert.equal(r.code, 0);
    assert.match(r.out, /sola: falló 0 de 3.*1 sin medir/i);
  });
  test('falla otra prueba: no cuenta como falla de la pedida, pero se menciona', async () => {
    const r = await go(`${put(xml([['SC-PROJ-1-5 cierra'], ['otra', 'x']]))}; exit 1`);
    assert.equal(r.code, 0);
    assert.match(r.out, /También fallaron: x otra/);
  });
  test('falla del ambiente (muchas pruebas con el mismo error): no cuenta como falla de la prueba', async () => {
    const all = (error) => xml([['SC-PROJ-1-5 cierra', error(0)], ...[1, 2, 3, 4, 5].map((i) => [`otra ${i}`, error(i)])]);
    const only3 = (s) => go(`if [ -n "$HARNESS_TEST_RANDOM" ] && [ $N = 9 ]; then ${put(s)}; exit 1; else ${put(OK)}; fi`);
    const env = await only3(all((i) => `Error: (HTTP code 400) sin redes en 127.0.0.1:300${i}`));
    assert.equal(env.code, 0);
    assert.match(env.out, /orden aleatorio: falló 0 de 3 \(1 sin medir\)/);
    assert.match(env.out, /ambiente.*sin redes/);
    // Datos compartidos: el mismo tipo de comprobación falla en varias, y eso sí es un hallazgo.
    assert.equal((await only3(all(() => 'Error: expect(received).toBe(expected)&#10;Expected: 1'))).code, 1);
    assert.equal((await only3(all((i) => `Error: ${'abcdef'[i]}`))).code, 1);
  });
  test('si no se reproduce, dice qué tan seguido podría fallar igual', async () => {
    assert.match((await go(put(OK), { argv: [...ARGS.slice(0, 5), '--times', '12'] })).out, /menos de 1 de cada 4 corridas/);
  });
  test('solo cuenta la prueba pedida, no otras con un nombre parecido', async () => {
    const no = await go(put(xml([['no SC-PROJ-1-5 cierra nunca'], ['SC-PROJ-1-5 cierra más']])));
    assert.equal(no.code, 2);
    const other = await go(`if [ $N = 9 ]; then ${put(xml([['SC-PROJ-1-5 cierra'], ['SC-PROJ-1-5 cierra en otro archivo', 'x']]))}; exit 1; else ${put(OK)}; fi`);
    assert.equal(other.code, 0, other.out);
  });
  test('la prueba pasa pero la tarea falla sin otra explicación: no cuenta como aprobada', async () => {
    const r = await go(`${put(OK)}; echo "falló afterAll"; exit 1`);
    assert.equal(r.code, 2);
    assert.match(r.err, /falló afterAll/);
  });
  test('it.each: busca por la parte fija del nombre', async () => {
    const r = await go(put(xml([['SC-PROJ-1-6 caso 1 fin']])), { argv: [...ARGS.slice(0, 4), 'SC-PROJ-1-6', '--times', '1'] });
    assert.equal(r.code, 0, r.err);
    assert.match(r.calls[0], /\|SC-PROJ-1-6 caso\|/);
  });
  test('uso incorrecto, prueba inexistente o repo sin test:repeat → 2 sin correr nada', async () => {
    for (const argv of [[], ['check'], ['check', '--file', 'src/no.spec.ts', '--name', 'x'], [...ARGS.slice(0, 4), 'no existe'], [...ARGS.slice(0, 6), '0'], [...ARGS, '--max-minutes', 'x']]) {
      const r = await go(put(OK), { argv });
      assert.equal(r.code, 2, argv.join(' '));
      assert.deepEqual(r.calls, []);
    }
    const no = await go(put(OK), { list: '* test:' });
    assert.equal(no.code, 2);
    assert.match(no.err, /test:repeat.*GUIA/s);
  });
  test('avisa si quedaron contenedores nuevos', async () => {
    const docker = `case "$*" in "context ls"*) echo default;; *ps*) echo viejo; [ -f ${root}/ya ] && echo nuevo; touch ${root}/ya;; esac`;
    const r = await go(put(OK), { docker });
    assert.match(r.err, /1 contenedor.*nuevo/);
    assert.doesNotMatch(r.err, /viejo/);
  });
  test('límite de tiempo: informa lo medido, sin procesos vivos', async () => {
    const pid = join(root, 'pid');
    const slow = (first) => `if [ $N -le 2 ]; then ${first}; else sleep 60 & echo $! > ${pid}; wait; fi`;
    const argv = [...ARGS, '--max-minutes', '0.02'];
    const stable = await go(slow(put(OK)), { argv });
    assert.equal(stable.code, 2);
    assert.match(stable.out, /Se acabó el tiempo/);
    assert.match(stable.out, /sola: falló 0 de 2/i);
    await sleep(100);
    assert.equal(alive(Number(readFileSync(pid, 'utf8'))), false);
    assert.equal((await go(slow(`if [ $N = 1 ]; then ${put(BAD)}; else ${put(OK)}; fi`), { argv })).code, 1);
  });
  test('Ctrl-C con carga: no quedan procesos de carga ni de pruebas', async () => {
    const pid = join(root, 'pid2');
    const e = env(`if ${LOAD}; then sleep 60 & echo $! > ${pid}; wait; else ${put(OK)}; fi`);
    const p = spawn(process.execPath, [join(import.meta.dirname, '../../plugins/core/bin/harness.mjs'), 'flaky', ...ARGS], { cwd: repo.dir, env: e.env, stdio: 'ignore' });
    const done = new Promise((ok) => { p.on('exit', (code) => ok(code)); });
    for (let i = 0; i < 100 && !existsSync(pid); i++) await sleep(100);
    const load = () => spawnPs(p.pid);
    const burning = await load();
    assert.ok(burning.length > 0);
    p.kill('SIGINT');
    assert.equal(await done, 2);
    await sleep(200);
    for (const x of [...burning, Number(readFileSync(pid, 'utf8'))]) assert.equal(alive(x), false, String(x));
    assert.deepEqual(readdirSync(join(e.dir, 'tmp')), []);
  });
});

/** Procesos de carga hijos de `ppid`. */
const spawnPs = (ppid) => new Promise((ok) => {
  const c = spawn('ps', ['-eo', 'pid,ppid,args']);
  let out = '';
  c.stdout.on('data', (d) => { out += d; });
  c.on('close', () => ok(out.split('\n').map((l) => l.trim().split(/\s+/)).filter((w) => Number(w[1]) === ppid && w.join(' ').includes('harness-carga')).map((w) => Number(w[0]))));
});
