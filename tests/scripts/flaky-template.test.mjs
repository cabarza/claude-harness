import { test, describe, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../plugins/core/scripts/scaffold.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const root = mkdtempSync(join(tmpdir(), 'harness-flaky-tpl-'));
after(() => rmSync(root, { recursive: true, force: true }));
const dest = join(root, 'repo');
before(async () => {
  mkdirSync(dest);
  const f = fakeCtx(dest, {});
  assert.equal(await run(['nest', '--dest', dest, '--var', 'PROJECT=Acme', '--var', 'REPO=acme-back', '--var', 'DESCRIPTION=API', '--var', 'TICKET_KEY=PROJ', '--var', 'HUB_REPO=acme-docs'], f.ctx), 0, f.stderr);
  writeFileSync(join(root, 'pnpm'), '#!/bin/sh\nprintf "%s\\n" "$@"\necho "dir=$JEST_JUNIT_OUTPUT_DIR"\nexit ${FAKE_EXIT:-0}\n');
  chmodSync(join(root, 'pnpm'), 0o755);
});
const go = (env) => {
  const r = spawnSync(process.execPath, ['scripts/test-repeat.mjs'], { cwd: dest, encoding: 'utf8', env: { PATH: `${root}:${process.env.PATH}`, ...env } });
  return { code: r.status, lines: r.stdout.trim().split('\n') };
};

describe('test:repeat en la plantilla nest', () => {
  test('la tarea existe y jest-junit está en las dependencias', () => {
    assert.match(readFileSync(join(dest, 'Taskfile.yml'), 'utf8'), /\n {2}test:repeat:\n[\s\S]*?node scripts\/test-repeat\.mjs/);
    assert.ok(JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8')).devDependencies['jest-junit']);
  });
  test('una prueba: archivo y nombre literal, con el JUnit en la carpeta pedida', () => {
    const { code, lines } = go({ HARNESS_TEST_FILE: 'src/a.spec.ts', HARNESS_TEST_NAME: 'SC-PROJ-1-5 suma (a+b)', HARNESS_TEST_RANDOM: '', HARNESS_TEST_REPORTS: '/tmp/x' });
    assert.equal(code, 0);
    assert.ok(lines.includes('--testNamePattern=SC-PROJ-1-5 suma \\(a\\+b\\)'));
    assert.deepEqual(lines.slice(-3), ['--runTestsByPath', 'src/a.spec.ts', 'dir=/tmp/x']);
    assert.ok(lines.includes('--reporters=jest-junit') && !lines.includes('--randomize'));
  });
  test('todas, en orden aleatorio; devuelve la salida de Jest', () => {
    const { code, lines } = go({ HARNESS_TEST_FILE: '', HARNESS_TEST_NAME: '', HARNESS_TEST_RANDOM: '1', HARNESS_TEST_REPORTS: '/tmp/x', FAKE_EXIT: '1' });
    assert.equal(code, 1);
    assert.ok(lines.includes('--randomize'));
    assert.ok(!lines.some((l) => /testNamePattern|runTestsByPath/.test(l)));
  });
  test('sin HARNESS_TEST_REPORTS no corre', () => assert.equal(go({}).code, 2));
});

test('flaky-investigator solo lee y corre pruebas', () => {
  const head = readFileSync(join(import.meta.dirname, '../../plugins/core/agents/flaky-investigator.md'), 'utf8').split('---')[1];
  const tools = /^tools: (.*)$/m.exec(head)[1].split(', ');
  assert.deepEqual(tools, ['Read', 'Grep', 'Glob', 'Bash']);
});
