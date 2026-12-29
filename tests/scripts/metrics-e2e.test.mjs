import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readE2eRuns } from '../../plugins/core/lib/metrics/e2e.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';

const ev = (at, seconds) => JSON.stringify({ version: 1, at, repos: { api: 'x' }, cases: [{ name: 'a', status: 'passed', seconds: 1 }], ...(seconds === undefined ? {} : { seconds }) });
const A = '2026-01-01T00:00:00.000Z';

test('lee la duración desde origin/develop, sin repetir la corrida ni inventar la que falta', () => {
  const files = { '.harness/evidence/e2e-PROJ-1-x.json': ev(A, 300), '.harness/evidence/e2e-PROJ-2-y.json': ev('2026-01-02T00:00:00.000Z'), '.harness/evidence/feature-PROJ-1-x--api.json': ev('2026-01-03T00:00:00.000Z', 9), '.harness/evidence/e2e-PROJ-3-z.json': '{roto' };
  const repos = [tmpRepo({ files }), tmpRepo({ files: { '.harness/evidence/e2e-PROJ-1-x.json': ev(A, 300) } }), tmpRepo()];
  try {
    for (const r of repos.slice(0, 2)) r.run('update-ref', 'refs/remotes/origin/develop', 'HEAD');
    for (const r of repos.slice(0, 2)) r.run('remote', 'add', 'origin', r.dir);
    const all = readE2eRuns([...repos.map((r) => r.dir), '/no-existe']);
    assert.deepEqual([all.runs, all.untimed], [[{ at: A, seconds: 300 }], 1]);
    assert.equal(all.errors.length, 3, all.errors.join('; '));
    assert.match(all.errors.join('\n'), /PROJ-3-z\.json/);
    const clean = readE2eRuns([repos[1].dir]);
    assert.deepEqual([clean.runs.length, clean.errors], [1, []]);
    repos[1].run('remote', 'set-url', 'origin', '/no-existe');
    assert.equal(readE2eRuns([repos[1].dir]).errors.length, 1, 'sin fetch, lo local puede estar viejo');
  } finally { repos.forEach((r) => r.cleanup()); }
});
