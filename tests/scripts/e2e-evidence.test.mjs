import { test } from 'node:test';
import assert from 'node:assert/strict';
import { e2eEvidencePath, readE2eEvidence, isEvidence } from '../../plugins/core/lib/evidence.mjs';
import { tmpRepo } from '../helpers/tmp-repo.mjs';

test('lee la evidencia commiteada; null si falta, está corrupta o sin casos', () => {
  const r = tmpRepo();
  const p = e2eEvidencePath('X-1-a');
  assert.equal(p, '.harness/evidence/e2e-X-1-a.json');
  assert.ok(isEvidence(p));
  assert.equal(readE2eEvidence(r.dir, 'X-1-a'), null);
  const good = { version: 1, at: '2026-01-01T00:00:00Z', repos: { front: 'sha256:1' }, cases: [{ name: 'SC-X-1-1 ok', status: 'passed', seconds: 1.5 }] };
  r.write(p, JSON.stringify(good));
  assert.equal(readE2eEvidence(r.dir, 'X-1-a'), null, 'sin commit no cuenta');
  r.commit();
  assert.deepEqual(readE2eEvidence(r.dir, 'X-1-a'), good);
  for (const bad of ['{', JSON.stringify({ ...good, cases: [] }), JSON.stringify({ ...good, repos: null }), JSON.stringify({ ...good, version: 2 })]) {
    r.write(p, bad); r.commit();
    assert.equal(readE2eEvidence(r.dir, 'X-1-a'), null, bad);
  }
  r.cleanup();
});
