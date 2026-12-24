import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (p) => new URL(`../../plugins/core/templates/${p}`, import.meta.url);
const tpl = (p) => readFileSync(at(p), 'utf8');

describe('minutos de Actions: la CI corre una vez por cambio', () => {
  for (const t of ['nest', 'expo', 'liquibase', 'docs', 'tofu', 'astro']) {
    test(`${t}/ci.yml: solo en PR hacia develop o main, y cancela la corrida anterior`, () => {
      const y = tpl(`${t}/.github/workflows/ci.yml`);
      const on = y.slice(y.indexOf('\non:\n'), y.indexOf('\npermissions:'));
      assert.doesNotMatch(on, /push|schedule|workflow_/);
      assert.match(on, /\n  pull_request:\n(    #.*\n)*    branches: \[develop, main\]/);
      assert.match(y, /\nconcurrency:\n  group: ci-\$\{\{ github\.ref \}\}\n  cancel-in-progress: true\n/);
    });
  }
  test('infra-plan: tampoco corre en los PR hijos', () => {
    assert.match(tpl('tofu/.github/workflows/infra-plan.yml'), /\n  pull_request:\n    branches: \[develop, main\]\n    paths:/);
  });
  test('release-please abre el PR contra main aunque la rama por defecto sea develop', () => {
    assert.match(tpl('common/.github/workflows/release-please.yml'), /\n          target-branch: main\n/);
  });
  test('expo sin job de E2E en GitHub', () => assert.doesNotMatch(tpl('expo/.github/workflows/ci.yml'), /e2e|playwright/));
  test('el título lo valida merge-gate: no hay workflow pr-title', () => assert.ok(!existsSync(fileURLToPath(at('common/.github/workflows/pr-title.yml')))));
  test('tracker-sync salta si mergeó un bot, salvo el PR de archivo', () => {
    assert.match(tpl('common/.github/workflows/tracker-sync.yml'), /if: >-\n      github\.event\.pull_request\.merged == true && \(github\.event\.pull_request\.merged_by\.type != 'Bot' \|\| startsWith\(github\.event\.pull_request\.title, 'docs\(spec\): archiva '\)\)/);
  });
});

describe('guard-direct-push: revisión diaria', () => {
  const y = tpl('common/.github/workflows/guard-direct-push.yml');
  const src = y.slice(y.indexOf('script: |\n') + 10).replace(/^ {12}/gm, '');
  const AsyncFunction = (async () => {}).constructor;

  async function guard({ commits, withPr = [], openIssues = [] }) {
    const created = [];
    const failed = [];
    const github = {
      paginate: async (fn, args) => (await fn(args)).data,
      rest: {
        repos: {
          listCommits: async ({ sha, since }) => {
            assert.ok(Date.now() - Date.parse(since) > 24 * 3600e3, 'la ventana cubre más de un día');
            if (!(sha in commits)) throw Object.assign(new Error('no existe'), { status: 404 });
            return { data: commits[sha].map((c) => ({ sha: c, commit: { message: `msg ${c}`, author: { name: 'x' } } })) };
          },
          listPullRequestsAssociatedWithCommit: async ({ commit_sha }) => ({ data: withPr.includes(commit_sha) ? [{ merged_at: '2026-01-01' }] : [] }),
        },
        issues: { listForRepo: async () => ({ data: openIssues }), create: async (i) => created.push(i) },
      },
    };
    await new AsyncFunction('github', 'context', 'core', src)(github, { repo: { owner: 'o', repo: 'r' } }, { setFailed: (m) => failed.push(m) });
    return { created, failed };
  }

  test('corre por horario y a mano, no en cada push', () => {
    assert.match(y, /on:\n  schedule:\n    - cron: '[0-9]+ [0-9]+ \* \* \*'\n  workflow_dispatch:\n/);
    assert.doesNotMatch(y, /\n  push:/);
  });
  test('un commit sin PR mergeado abre un issue; con PR, no', async () => {
    const r = await guard({ commits: { develop: ['aaaaaaa1', 'bbbbbbb2'], main: [] }, withPr: ['aaaaaaa1'] });
    assert.equal(r.created.length, 1);
    assert.match(r.created[0].body, /bbbbbbb/);
    assert.doesNotMatch(r.created[0].body, /aaaaaaa/);
    assert.equal(r.failed.length, 1);
    assert.deepEqual((await guard({ commits: { develop: ['aaaaaaa1'] }, withPr: ['aaaaaaa1'] })).created, []);
  });
  test('no repite el aviso de un commit que ya está en un issue abierto', async () => {
    const r = await guard({ commits: { develop: ['bbbbbbb2'] }, openIssues: [{ body: '- bbbbbbb msg' }] });
    assert.deepEqual(r.created, []);
  });
});
