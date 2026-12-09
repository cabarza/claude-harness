import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { run, summarize } from '../../plugins/core/scripts/ci-logs.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';

const exec = async (argv, gh) => {
  const f = fakeCtx(process.cwd(), {});
  f.ctx.gh = gh;
  const code = await run(argv, f.ctx);
  return { code, out: f.stdout, err: f.stderr };
};

describe('harness ci-logs', () => {
  test('summarize conserva errores con contexto y la cola', () => {
    const log = Array.from({ length: 1000 }, (_, i) => (i === 500 ? 'FAIL src/a.test.ts' : `línea ${i}`)).join('\n');
    const s = summarize(log, 60);
    assert.ok(s.truncated);
    assert.ok(s.lines.length <= 62);
    assert.ok(s.lines.includes('FAIL src/a.test.ts'));
    assert.ok(s.lines.includes('línea 497') && s.lines.includes('línea 999'));
    assert.ok(s.lines.includes('…'));
  });

  test('busca la última ejecución fallida de la rama y redacta tokens', async () => {
    const calls = [];
    const gh = (args) => {
      calls.push(args.join(' '));
      if (args[1] === 'list') return JSON.stringify([{ databaseId: 7, status: 'completed', conclusion: 'success' }, { databaseId: 5, status: 'completed', conclusion: 'failure', workflowName: 'ci', url: 'https://x' }]);
      return 'build\tTest\t2026-12-08T10:00:00.0000000Z Error: expected 1 got 2 token ghp_abcdefghijklmnopqrstuvwxyz0123\n';
    };
    const r = await exec(['--branch', 'feature/PROJ-1-x'], gh);
    assert.equal(r.code, 0);
    assert.match(calls[1], /run view 5 --log-failed/);
    assert.match(r.out, /Error: expected 1 got 2/);
    assert.doesNotMatch(r.out, /ghp_abcdef/);
  });

  test('sin fallos no descarga logs', async () => {
    const r = await exec(['--branch', 'develop'], () => JSON.stringify([{ databaseId: 1, status: 'completed', conclusion: 'success' }]));
    assert.equal(r.code, 0);
    assert.match(r.out, /Sin ejecuciones fallidas/);
  });
});
