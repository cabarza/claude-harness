import { test, describe, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, mkdirSync, chmodSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { run } from '../../plugins/core/scripts/scaffold.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-mut-tpl-'));
after(() => rmSync(root, { recursive: true, force: true }));
const dest = join(root, 'repo');
before(async () => {
  mkdirSync(dest);
  const f = fakeCtx(dest, {});
  assert.equal(await run(['nest', '--dest', dest, '--var', 'PROJECT=Acme', '--var', 'REPO=acme-back', '--var', 'DESCRIPTION=API', '--var', 'TICKET_KEY=PROJ', '--var', 'HUB_REPO=acme-docs'], f.ctx), 0, f.stderr);
});
const read = (p) => readFileSync(join(dest, p), 'utf8');

let n = 0;
/** Corre scripts/mutation.mjs con un motor de contenedores y un pnpm falsos que anotan sus llamadas. */
const REPORT = 'echo "{}" > "$HARNESS_MUTATION_REPORT"';
async function go({ up = 'exit 0', stryker = REPORT, alive = 'db minio mailpit', signal } = {}) {
  const dir = join(root, `f${n++}`); mkdirSync(dir);
  const log = join(dir, 'calls');
  const bin = (name, body) => { writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, name), 0o755); };
  bin('ctr', `echo "ctr $*" >> ${log}\ncase "$*" in *" port db "*) echo 127.0.0.1:1111;; *" port minio "*) echo 127.0.0.1:2222;; *" port mailpit 1025") echo 127.0.0.1:3333;; *" port mailpit 8025") echo 127.0.0.1:4444;; *" ps "*) printf '%s\\n' ${alive};; *" up "*) ${up};; esac`);
  bin('pnpm', `echo "pnpm $*" >> ${log}\nenv | grep -E '^(SHARED_|MUTATION_)' | sort > ${dir}/env\n${stryker}`);
  const p = spawn(process.execPath, ['scripts/mutation.mjs'], { cwd: dest, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CTR: join(dir, 'ctr'), PATH: `${dir}:${process.env.PATH}`, HARNESS_MUTATE: 'src/a.ts:1-2', HARNESS_MUTATION_REPORT: join(dir, 'r.json') } });
  p.stdout.resume(); p.stderr.resume();
  const done = new Promise((ok) => { p.on('exit', (code) => ok(code)); });
  if (signal) {
    for (let i = 0; i < 100 && !existsSync(join(dir, 'env')); i++) await sleep(50);
    // Al cerrar la terminal, además, ya no hay dónde escribir.
    if (signal === 'SIGHUP') { p.stdout.destroy(); p.stderr.destroy(); }
    process.kill(-p.pid, signal);
  }
  const code = await done;
  return { code, calls: readFileSync(log, 'utf8').trim().split('\n'), env: existsSync(join(dir, 'env')) ? readFileSync(join(dir, 'env'), 'utf8') : '' };
}
const down = (calls) => calls.filter((c) => / down -v /.test(`${c} `));

describe('plantilla nest: mutation', () => {
  test('Stryker fijado, puertos solo en 127.0.0.1 y temporales ignorados', () => {
    const dev = JSON.parse(read('package.json')).devDependencies;
    assert.equal(dev['@stryker-mutator/core'], '10.2.0'); assert.equal(dev['@stryker-mutator/jest-runner'], '10.2.0');
    const ports = [...read('compose.mutation.yaml').matchAll(/ports: \[(.+)\]/g)].flatMap((m) => m[1].split(',').map((s) => s.trim().replace(/"/g, '')));
    assert.ok(ports.length >= 4);
    for (const p of ports) assert.match(p, /^127\.0\.0\.1::\d+$/);
    assert.match(read('.gitignore'), /^\.stryker-tmp\/$/m);
    assert.match(read('Taskfile.yml'), /^ {2}mutation:$/m);
  });
  test('configuración de Stryker', async () => {
    process.env.HARNESS_MUTATION_REPORT = '/x/r.json';
    const c = (await import(pathToFileURL(join(dest, 'stryker.config.mjs')).href)).default;
    delete process.env.HARNESS_MUTATION_REPORT;
    assert.deepEqual(c.mutator.excludedMutations, ['StringLiteral']);
    assert.equal(c.jsonReporter.fileName, '/x/r.json');
    assert.equal(c.thresholds.break, null);
    assert.deepEqual(c.ignorePatterns, ['/reports', '/dist', '/coverage'], 'ancladas: src/reports también se mide');
    assert.equal(c.jest.enableFindRelatedTests, true);
    assert.ok(c.concurrency >= 1 && c.reporters.includes('json'));
  });
  test('jest.mutation.cjs junta unitarias e integración de jest.config.cjs', () => {
    writeFileSync(join(dest, 'jest.config.cjs'), `const t = { '^.+\\\\.ts$': 'swc' };
module.exports = { projects: [{ rootDir: 'src', transform: t, moduleNameMapper: { '^@/(.*)$': '<rootDir>/$1' }, setupFilesAfterEnv: ['<rootDir>/after.ts'], testRegex: '.*\\\\.spec\\\\.ts$' }, { rootDir: 'test', transform: t, setupFiles: ['<rootDir>/support/env.ts', './b.ts'], testRegex: 'x' }] };`);
    const c = createRequire(join(dest, 'x.js'))('./jest.mutation.cjs');
    assert.equal(c.projects, undefined);
    assert.deepEqual(c.moduleNameMapper, { '^@/(.*)$': '<rootDir>/src/$1' });
    assert.deepEqual(c.setupFilesAfterEnv, ['<rootDir>/src/after.ts']);
    assert.deepEqual(c.roots, ['<rootDir>/test'], 'Jest falla si una raíz no existe');
    assert.deepEqual(c.transform, { '^.+\\.ts$': 'swc' });
    assert.deepEqual(c.setupFiles, ['<rootDir>/test/support/env.ts', '<rootDir>/test/b.ts']);
    const hit = (p) => c.testRegex.some((r) => new RegExp(r).test(p));
    assert.deepEqual(['/r/src/a.spec.ts', '/r/test/b.int-spec.ts', '/r/test/b.ts'].map(hit), [true, true, false]);
  });
  test('levanta, migra, exporta las variables, corre Stryker y destruye', async () => {
    const r = await go();
    assert.equal(r.code, 0);
    const order = [/ up -d --wait /, / run --rm .*migrate/, /^pnpm exec stryker run .*--mutate src\/a\.ts:1-2/, / down -v /].map((re) => r.calls.findIndex((c) => re.test(`${c} `)));
    assert.ok(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1])), r.calls.join('\n'));
    assert.match(r.env, /SHARED_PG_ADMIN_URL=postgresql:\/\/app:[^@]+@127\.0\.0\.1:1111\/postgres/);
    assert.match(r.env, /SHARED_PG_TEMPLATE=plantilla/);
    assert.match(r.env, /SHARED_MINIO_ENDPOINT=http:\/\/127\.0\.0\.1:2222/);
    assert.match(r.env, /SHARED_MAILPIT_SMTP=127\.0\.0\.1:3333/); assert.match(r.env, /SHARED_MAILPIT_API=http:\/\/127\.0\.0\.1:4444/);
    const project = /-p (\S+)/.exec(r.calls[0])[1];
    assert.ok(r.calls.filter((c) => c.startsWith('ctr')).every((c) => c.includes(`-p ${project} `)));
  });
  test('sin pruebas relacionadas repite con todas: siempre queda un reporte', async () => {
    const r = await go({ stryker: `[ -n "$MUTATION_ALL_TESTS" ] && ${REPORT}\nexit 0` });
    assert.equal(r.code, 0); assert.equal(r.calls.filter((c) => c.startsWith('pnpm')).length, 2);
    const none = await go({ stryker: 'exit 0' });
    assert.notEqual(none.code, 0); assert.equal(down(none.calls).length, 1);
  });
  test('una medición que no vale falla: archivos ignorados o un servicio caído', async () => {
    const ignored = await go({ stryker: `echo 'WARN ProjectReader Glob pattern "src/r.ts:1-1" did not result in any files.'\n${REPORT}` });
    assert.notEqual(ignored.code, 0); assert.equal(down(ignored.calls).length, 1);
    const dead = await go({ alive: 'minio mailpit' });
    assert.notEqual(dead.code, 0); assert.equal(down(dead.calls).length, 1);
  });
  test('destruye siempre: Stryker falla, el ambiente no levanta o llega una señal', async () => {
    const bad = await go({ stryker: 'exit 7' });
    assert.equal(bad.code, 7); assert.equal(down(bad.calls).length, 1);
    const noUp = await go({ up: 'exit 3' });
    assert.notEqual(noUp.code, 0); assert.equal(down(noUp.calls).length, 1); assert.ok(!noUp.calls.some((c) => c.startsWith('pnpm')));
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      const cut = await go({ stryker: 'mkdir .stryker-tmp; trap "echo adios; exit 1" HUP INT TERM; sleep 30 & wait', signal });
      assert.equal(existsSync(join(dest, '.stryker-tmp')), false, signal);
      assert.notEqual(cut.code, 0, signal); assert.equal(down(cut.calls).length, 1, signal);
    }
  });
});
