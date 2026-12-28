import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { run } from '../../plugins/core/scripts/mutation.mjs';
import { codeHash, mutationEvidencePath } from '../../plugins/core/lib/evidence.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-mutation-'));
after(() => rmSync(root, { recursive: true, force: true }));
const ID = 'PROJ-1-a';
let n = 0;
/** PATH con un `task` falso, y TMPDIR propio para comprobar que no queda nada. */
function env(script) {
  const dir = join(root, `e${n++}`);
  mkdirSync(join(dir, 'tmp'), { recursive: true });
  writeFileSync(join(dir, 'task'), `#!/bin/sh\necho "$@" >> ${dir}/calls\n${script}\n`);
  chmodSync(join(dir, 'task'), 0o755);
  return { dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TMPDIR: join(dir, 'tmp'), HARNESS_KILL_GRACE_MS: '500' } };
}
const mutant = (status, line = 2, extra = {}) => ({ status, mutatorName: 'BooleanLiteral', location: { start: { line } }, ...extra });
const writes = (mutants) => `cat > "$HARNESS_MUTATION_REPORT" <<'JSON'\n${JSON.stringify({ files: { 'src/a.ts': { source: '// Stryker disable next-line BooleanLiteral: equivalente a | b', mutants } } })}\nJSON`;
const LOW = Array.from({ length: 12 }, (_, i) => mutant(i % 2 ? 'Survived' : 'Killed', 3));

function repo({ change = { 'src/a.ts': 'a\nb\nc\n' }, branch = `feature/${ID}` } = {}) {
  const r = tmpRepo({ files: { 'src/a.ts': 'a\n' } });
  r.run('update-ref', 'refs/remotes/origin/develop', 'HEAD');
  r.run('switch', '-q', '-c', branch);
  for (const [p, c] of Object.entries(change)) r.write(p, c);
  r.commit();
  return r;
}
const evidence = (r) => join(r.dir, mutationEvidencePath(ID));
async function go(r, script, argv = ['run', '--change', ID]) {
  const e = env(script);
  const f = fakeCtx(r.dir, e.env);
  const code = await run(argv, f.ctx);
  return { code, out: f.stdout, err: f.stderr, calls: existsSync(join(e.dir, 'calls')) ? readFileSync(join(e.dir, 'calls'), 'utf8').trim() : '', left: readdirSync(join(e.dir, 'tmp')) };
}

describe('harness mutation run', () => {
  test('puntaje bajo: escribe la evidencia, avisa y sale 0', async () => {
    const r = repo();
    const res = await go(r, `echo "$HARNESS_MUTATE" > ${root}/mutate\n${writes(LOW)}`);
    assert.equal(res.code, 0, res.err);
    assert.equal(res.calls, 'mutation');
    assert.equal(readFileSync(join(root, 'mutate'), 'utf8').trim(), 'src/a.ts:2-3');
    const e = JSON.parse(readFileSync(evidence(r), 'utf8'));
    assert.deepEqual([e.version, e.hash, e.ranges, e.total, e.detected, e.score], [1, codeHash(r.dir), ['src/a.ts:2-3'], 12, 6, 50]);
    assert.ok(Number.isInteger(e.seconds) && !Number.isNaN(Date.parse(e.at)));
    assert.match(res.out, /50 %/); assert.match(res.out, /60 %/);
    assert.deepEqual(res.left, []);
  });
  test('sin líneas de lógica no corre task ni deja una evidencia vieja', async () => {
    const r = repo({ change: { 'README.md': 'x' } });
    const res = await go(r, writes(LOW));
    assert.equal(res.code, 0); assert.match(res.out, /no necesita evidencia/); assert.equal(res.calls, '');
    assert.equal(existsSync(evidence(r)), false);
  });
  test('avisa si cambió código fuera de src/, que no se mide', async () => {
    const res = await go(repo({ change: { 'apps/api/src/x.ts': 'x\n' } }), writes(LOW));
    assert.equal(res.code, 0); assert.match(res.err, /apps\/api\/src\/x\.ts/);
  });
  test('la evidencia es del código commiteado y de la rama del change', async () => {
    const r = repo();
    r.write('src/a.ts', 'z\n');
    let res = await go(r, writes(LOW));
    assert.equal(res.code, 1); assert.match(res.err, /sin commitear/); assert.equal(res.calls, '');
    res = await go(repo({ branch: `feature/${ID}--api` }), writes(LOW));
    assert.equal(res.code, 1); assert.match(res.err, /feature\/PROJ-1-a/); assert.equal(res.calls, '');
  });
  test('corridas que no sirven → 1 y sin evidencia', async () => {
    const cases = {
      falla: [`${writes(LOW)}\nexit 1`, /task mutation/],
      'sin reporte': ['true', /reporte/],
      cortado: ['printf \'{"files":{\' > "$HARNESS_MUTATION_REPORT"', /reporte/],
      'otras líneas': [writes([mutant('Killed', 9)]), /src\/a\.ts:9/],
      incompleto: [writes([mutant('Pending')]), /incompleto/],
      'deja archivos': [`${writes(LOW)}\necho x > basura.txt`, /basura\.txt/],
      'commitea a mitad de camino': [`${writes(LOW)}\necho x > otro.txt && git add -A && git commit -qm x`, /cambió/],
    };
    for (const [name, [script, re]] of Object.entries(cases)) {
      const r = repo();
      const res = await go(r, script);
      assert.equal(res.code, 1, name); assert.match(res.err, re, name);
      assert.equal(existsSync(evidence(r)), false, name);
      assert.deepEqual(res.left, [], name);
    }
  });
  test('sin `task` instalado lo dice', async () => {
    const r = repo();
    const git = join(root, 'solo-git'); mkdirSync(git);
    writeFileSync(join(git, 'git'), `#!/bin/sh\nPATH='${process.env.PATH}' exec git "$@"\n`); chmodSync(join(git, 'git'), 0o755);
    const f = fakeCtx(r.dir, { ...process.env, PATH: git });
    assert.equal(await run(['run', '--change', ID], f.ctx), 1);
    assert.match(f.stderr, /task mutation/);
  });
  test('al llegar al límite avisa a la tarea para que limpie y no deja procesos', async () => {
    const r = repo();
    const pids = join(root, 'pids'); const clean = join(root, 'limpio');
    const res = await go(r, `trap 'echo si > ${clean}; exit 130' INT\nsleep 60 &\necho $$ $! > ${pids}\nwait`, ['run', '--change', ID, '--max-minutes', '0.01']);
    assert.equal(res.code, 1); assert.match(res.err, /límite/); assert.match(res.err, /--max-minutes/);
    assert.equal(existsSync(clean), true);
    assert.equal(existsSync(evidence(r)), false);
    await sleep(200);
    for (const pid of readFileSync(pids, 'utf8').trim().split(' ')) assert.throws(() => process.kill(Number(pid), 0), /ESRCH/, pid);
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) test(`${signal} llega a la tarea y no escribe evidencia`, async () => {
    const r = repo();
    for (const f of ['int', 'listo']) rmSync(join(root, f), { force: true });
    const e = env(`trap 'echo si > ${root}/int; exit 130' INT\ntouch ${root}/listo\nsleep 60 &\nwait`);
    const bin = join(import.meta.dirname, '../../plugins/core/bin/harness.mjs');
    const p = spawn(process.execPath, [bin, 'mutation', 'run', '--change', ID], { cwd: r.dir, env: e.env, stdio: 'ignore' });
    for (let i = 0; i < 100 && !existsSync(join(root, 'listo')); i++) await sleep(50);
    p.kill(signal);
    const code = await new Promise((ok) => { p.on('exit', ok); });
    assert.equal(code, 1);
    assert.equal(existsSync(join(root, 'int')), true);
    assert.equal(existsSync(evidence(r)), false);
  });
  test('sin develop con qué comparar es un error, no «sin cambios»', async () => {
    const r = tmpRepo({ branch: `feature/${ID}`, files: { 'src/a.ts': 'a\n' } });
    const res = await go(r, writes(LOW));
    assert.equal(res.code, 1); assert.match(res.err, /base/);
  });
  test('argumentos inválidos → 2', async () => {
    const r = repo();
    for (const argv of [['run'], ['run', '--change', 'a/b'], ['run', '--change', ID, '--max-minutes', '0'], ['run', '--change', ID, '--max-minutes', 'x'], ['otro', '--change', ID]]) {
      assert.equal((await go(r, 'true', argv)).code, 2, argv.join(' '));
    }
  });
});

describe('harness mutation report', () => {
  test('puntaje, no detectados, excluidos con motivo y archivos sin mutantes; vencida → 1', async () => {
    const r = repo({ change: { 'src/a.ts': 'a\nb\nc\n', 'src/tipos.ts': 'export type A = 1;\n' } });
    assert.equal((await go(r, '', ['report', '--change', ID])).code, 1);
    await go(r, writes([...LOW, mutant('Ignored', 3, { statusReason: 'equivalente a | b' })]));
    r.commit();
    const res = await go(r, '', ['report', '--change', ID]);
    assert.equal(res.code, 0, res.err);
    assert.match(res.out, /50 %/);
    assert.match(res.out, /\| src\/a\.ts:3 \| BooleanLiteral \|/);
    assert.match(res.out, /equivalente a \\\| b/);
    assert.match(res.out, /src\/tipos\.ts/);
    r.write('src/a.ts', 'z\n'); r.commit();
    const old = await go(r, '', ['report', '--change', ID]);
    assert.equal(old.code, 1); assert.match(old.err, /cambió/);
  });
});
