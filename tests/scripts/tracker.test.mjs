import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, redactPii, adfToText } from '../../plugins/core/scripts/tracker.mjs';
import { fakeCtx } from '../helpers/fake-ctx.mjs';
import { evaluateBash } from '../../plugins/core/lib/bash-guard.mjs';
import { evaluateFileTool } from '../../plugins/core/lib/file-guard.mjs';

const cfg = mkdtempSync(join(tmpdir(), 'harness-tracker-'));
mkdirSync(join(cfg, 'harness', 'secrets'), { recursive: true });
writeFileSync(join(cfg, 'harness', 'secrets', 'jira.json'), JSON.stringify({ email: 'bot@example.com', token: 'tok-123' }));
writeFileSync(join(cfg, 'profile.yaml'), 'client: acme\nroot: /tmp\ntracker:\n  type: jira\n  url: https://acme.atlassian.net/\n  project: PROJ\n');
after(() => rmSync(cfg, { recursive: true, force: true }));
const env = { CLAUDE_CONFIG_DIR: cfg, HARNESS_PROFILE: join(cfg, 'profile.yaml') };

/** fetch falso: registra llamadas y responde según la ruta. */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null, auth: init.headers.Authorization });
    const path = url.replace('https://acme.atlassian.net/rest/api/3', '');
    const r = routes[`${init.method} ${path.split('?')[0]}`] ?? { status: 404, body: { errorMessages: ['no existe'] } };
    return { ok: r.status < 300, status: r.status, text: async () => (r.body ? JSON.stringify(r.body) : '') };
  };
  fn.calls = calls;
  return fn;
}
const exec = async (argv, routes) => {
  const f = fakeCtx(cfg, env);
  const fetch = fakeFetch(routes);
  f.ctx.fetch = fetch;
  const code = await run(argv, f.ctx);
  return { code, out: f.stdout, err: f.stderr, calls: fetch.calls };
};

describe('harness tracker (Jira)', () => {
  const issue = {
    key: 'PROJ-12',
    fields: {
      summary: 'Registro con correo ana@example.com', status: { name: 'To Do' }, issuetype: { name: 'Story' }, labels: ['repo-back'],
      parent: { key: 'PROJ-3', fields: { summary: 'Registro y acceso' } },
      description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Criterios: llamar al +56 9 1234 5678, RUT 12.345.678-9' }] }] },
    },
  };

  test('get devuelve resumen con PII redactada y usa Basic auth', async () => {
    const r = await exec(['get', 'PROJ-12', '--json'], { 'GET /issue/PROJ-12': { status: 200, body: issue } });
    assert.equal(r.code, 0);
    const o = JSON.parse(r.out);
    assert.equal(o.parent.key, 'PROJ-3');
    assert.match(o.summary, /\[email\]/);
    assert.match(o.description, /\[teléfono\].*\[rut\]/);
    assert.equal(r.calls[0].auth, `Basic ${Buffer.from('bot@example.com:tok-123').toString('base64')}`);
    assert.doesNotMatch(r.out + r.err, /tok-123/);
  });

  test('related clasifica hijos, hermanos y enlazados con PII redactada', async () => {
    const it = (key, parent, summary, labels = []) => ({ key, fields: { summary, status: { name: 'Por hacer' }, issuetype: { name: 'Subtarea' }, labels, ...(parent ? { parent: { key: parent } } : {}) } });
    const r = await exec(['related', 'PROJ-12', '--json'], {
      'GET /issue/PROJ-12': { status: 200, body: { key: 'PROJ-12', fields: { parent: { key: 'PROJ-3' } } } },
      'GET /search/jql': { status: 200, body: { issues: [
        it('PROJ-12', 'PROJ-3', 'yo mismo'),
        it('PROJ-20', 'PROJ-12', '[back] Endpoint', ['repo-back']),
        it('PROJ-13', 'PROJ-3', 'Pantalla de registro de ana@example.com', ['repo-front']),
        it('PROJ-40', 'PROJ-9', 'Tabla de usuarios', ['repo-liquibase']),
      ] } },
    });
    assert.equal(r.code, 0);
    const o = JSON.parse(r.out);
    assert.equal(o.parent, 'PROJ-3');
    assert.deepEqual(o.children.map((i) => i.key), ['PROJ-20']);
    assert.deepEqual(o.siblings.map((i) => i.key), ['PROJ-13']);
    assert.deepEqual(o.linked.map((i) => i.key), ['PROJ-40']);
    assert.match(o.siblings[0].summary, /\[email\]/);
    const jql = new URL(r.calls[1].url).searchParams.get('jql');
    assert.match(jql, /parent = PROJ-12 OR parent = PROJ-3 OR issue in linkedIssues\(PROJ-12\)/);
  });

  test('transition busca la transición por nombre de destino', async () => {
    const r = await exec(['transition', 'PROJ-12', 'in progress'], {
      'GET /issue/PROJ-12/transitions': { status: 200, body: { transitions: [{ id: '21', name: 'Start', to: { name: 'In Progress' } }] } },
      'POST /issue/PROJ-12/transitions': { status: 204 },
    });
    assert.equal(r.code, 0);
    assert.deepEqual(r.calls[1].body, { transition: { id: '21' } });
  });

  test('transition inexistente lista las disponibles y sale con 2', async () => {
    const r = await exec(['transition', 'PROJ-12', 'Done'], { 'GET /issue/PROJ-12/transitions': { status: 200, body: { transitions: [{ id: '1', name: 'Start', to: { name: 'In Progress' } }] } } });
    assert.equal(r.code, 2);
    assert.match(r.err, /Disponibles: In Progress/);
  });

  test('comment envía ADF y link exige https', async () => {
    const c = await exec(['comment', 'PROJ-12', 'PR abierto'], { 'POST /issue/PROJ-12/comment': { status: 201, body: { id: '1' } } });
    assert.equal(c.code, 0);
    assert.equal(c.calls[0].body.body.type, 'doc');
    const bad = await exec(['link', 'PROJ-12', 'http://x'], {});
    assert.equal(bad.code, 2);
    const ok = await exec(['link', 'PROJ-12', 'https://github.com/o/r/pull/1', '--title', 'PR #1'], { 'POST /issue/PROJ-12/remotelink': { status: 201, body: {} } });
    assert.deepEqual(ok.calls[0].body, { object: { url: 'https://github.com/o/r/pull/1', title: 'PR #1' } });
  });

  test('rechaza claves inválidas y de otro proyecto', async () => {
    assert.equal((await exec(['get', 'proj-1'], {})).code, 2);
    const other = await exec(['get', 'ABC-1'], {});
    assert.equal(other.code, 2);
    assert.match(other.err, /no pertenece/);
  });

  test('errores HTTP no filtran el cuerpo completo', async () => {
    const r = await exec(['get', 'PROJ-99'], {});
    assert.equal(r.code, 1);
    assert.match(r.err, /HTTP 404: no existe/);
  });

  test('sin credenciales explica dónde crearlas', async () => {
    const f = fakeCtx(cfg, { HARNESS_PROFILE: join(cfg, 'profile.yaml'), CLAUDE_CONFIG_DIR: join(cfg, 'vacío') });
    assert.equal(await run(['get', 'PROJ-1'], f.ctx), 2);
    assert.match(f.stderr, /secrets\/jira\.json/);
  });

  test('el agente no puede leer el archivo de credenciales', () => {
    const p = join(cfg, 'harness', 'secrets', 'jira.json');
    assert.equal(evaluateBash(`cat ${p}`, { currentBranch: 'feature/x' }).decision, 'deny');
    assert.equal(evaluateFileTool('Read', { file_path: p }).decision, 'deny');
  });

  test('utilidades', () => {
    assert.equal(redactPii('x 4111 1111 1111 1111 y'), 'x [tarjeta] y');
    assert.equal(adfToText({ type: 'doc', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] }] }] }), '- a\n');
  });
});
