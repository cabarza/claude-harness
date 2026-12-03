// Pruebas end-to-end de los scripts de hook: entrada JSON por stdin, salida JSON por stdout.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpRepo } from '../helpers/tmp-repo.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugins', 'core');
const hook = (name, input, env = {}) => {
  const r = spawnSync('node', [join(root, 'hooks', name)], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME, CLAUDE_PLUGIN_ROOT: root, ...env },
  });
  return { code: r.status, out: r.stdout ? (r.stdout.trim() ? JSON.parse(r.stdout) : null) : null, err: r.stderr };
};
const decisionOf = (r) => r.out?.hookSpecificOutput?.permissionDecision ?? null;

const repo = tmpRepo({ branch: 'develop', files: { 'README.md': '# x\n' } });
repo.run('remote', 'add', 'origin', 'git@github.com:acme/web.git');
const other = tmpRepo({ files: { 'a.txt': 'a' } });
other.run('remote', 'add', 'origin', 'https://github.com/otro-cliente/api.git');
const cfg = mkdtempSync(join(tmpdir(), 'harness-cfg-'));
after(() => { repo.cleanup(); other.cleanup(); rmSync(cfg, { recursive: true, force: true }); });

describe('PreToolUse', () => {
  test('bloquea push a develop desde la sesión principal', () => {
    const r = hook('pre-tool-use.mjs', { tool_name: 'Bash', tool_input: { command: 'git push origin develop' }, cwd: repo.dir });
    assert.equal(r.code, 0);
    assert.equal(decisionOf(r), 'deny');
    assert.match(r.out.hookSpecificOutput.permissionDecisionReason, /^\[harness\]/);
  });
  test('bloquea lo mismo desde un subagente (agent_id presente)', () => {
    const r = hook('pre-tool-use.mjs', { tool_name: 'Bash', tool_input: { command: 'gh pr merge 1' }, cwd: repo.dir, agent_id: 'a1', agent_type: 'implementer' });
    assert.equal(decisionOf(r), 'deny');
  });
  test('sin salida para comandos inocuos', () => {
    const r = hook('pre-tool-use.mjs', { tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: repo.dir });
    assert.equal(r.code, 0);
    assert.equal(r.out, null);
  });
  test('entrada corrupta no rompe la sesión', () => {
    const r = spawnSync('node', [join(root, 'hooks', 'pre-tool-use.mjs')], { input: 'no-json', encoding: 'utf8' });
    assert.equal(r.status, 0);
  });
});

describe('engagement: aislamiento y remote (§10)', () => {
  const profile = join(cfg, 'profile.yaml');
  writeFileSync(profile, `client: acme\nroot: ${repo.dir}\nregulated: true\ngit:\n  remotes:\n    - github.com/acme/*\n  protected_branches: [main, develop]\n`);
  const env = { HARNESS_PROFILE: profile, CLAUDE_CONFIG_DIR: cfg };

  test('permite trabajar dentro del repo del cliente', () => {
    const r = hook('pre-tool-use.mjs', { tool_name: 'Read', tool_input: { file_path: join(repo.dir, 'README.md') }, cwd: repo.dir }, env);
    assert.equal(decisionOf(r), null);
  });
  test('bloquea leer fuera de la raíz del engagement', () => {
    const r = hook('pre-tool-use.mjs', { tool_name: 'Read', tool_input: { file_path: join(other.dir, 'a.txt') }, cwd: repo.dir }, env);
    assert.equal(decisionOf(r), 'deny');
  });
  test('bloquea un repo con remote de otro cliente', () => {
    const r = hook('pre-tool-use.mjs', { tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: other.dir }, env);
    assert.equal(decisionOf(r), 'deny');
    assert.match(r.out.hookSpecificOutput.permissionDecisionReason, /otro-cliente/);
  });
  test('perfil inexistente = fail closed', () => {
    const r = hook('pre-tool-use.mjs', { tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: repo.dir }, { HARNESS_PROFILE: join(cfg, 'no-existe.yaml') });
    assert.equal(decisionOf(r), 'deny');
  });
  test('SessionStart informa el engagement y alerta remotes ajenos', () => {
    const ok = hook('session-start.mjs', { cwd: repo.dir, hook_event_name: 'SessionStart' }, env);
    assert.match(ok.out.hookSpecificOutput.additionalContext, /Engagement: acme \(REGULADO\)/);
    const bad = hook('session-start.mjs', { cwd: other.dir, hook_event_name: 'SessionStart' }, env);
    assert.match(bad.out.hookSpecificOutput.additionalContext, /ALERTA/);
  });
});

describe('bitácora (PostToolUse)', () => {
  const env = { CLAUDE_CONFIG_DIR: cfg, HARNESS_PROFILE: join(cfg, 'profile.yaml') };
  test('registra comandos con efecto externo y redacta secretos', () => {
    hook('audit-log.mjs', { tool_name: 'Bash', tool_input: { command: 'GH_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz123456 git push origin feature/PROJ-1-x' }, tool_response: { exit_code: 0 }, cwd: repo.dir, session_id: 's1' }, env);
    const file = join(cfg, 'harness', 'audit', 'acme.jsonl');
    assert.ok(existsSync(file));
    const last = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').pop());
    assert.equal(last.client, 'acme');
    assert.doesNotMatch(last.command, /ghp_abcdef/);
    assert.match(last.command, /git push origin feature/);
  });
  test('ignora comandos sin efecto externo', () => {
    const file = join(cfg, 'harness', 'audit', 'acme.jsonl');
    const before = readFileSync(file, 'utf8');
    hook('audit-log.mjs', { tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: repo.dir }, env);
    assert.equal(readFileSync(file, 'utf8'), before);
  });
});

describe('SubagentStop', () => {
  test('bloquea el cierre si el subagente editó un test bloqueado', () => {
    const r2 = tmpRepo({ branch: 'develop', files: { 'src/a.test.ts': "it('SC-P-1-1', () => {});\n", '.harness/locked-tests': 'src/a.test.ts\n' } });
    r2.run('checkout', '-q', '-b', 'feature/P-1-x');
    r2.write('src/a.test.ts', "it('SC-P-1-1', () => { /* debilitado */ });\n");
    const r = hook('subagent-stop.mjs', { cwd: r2.dir, hook_event_name: 'SubagentStop', stop_hook_active: false }, { HARNESS_BASE: 'develop' });
    assert.equal(r.out?.decision, 'block');
    assert.match(r.out.reason, /test-bloqueado/);
    r2.cleanup();
  });
  test('no vuelve a bloquear si stop_hook_active', () => {
    const r = hook('subagent-stop.mjs', { cwd: repo.dir, stop_hook_active: true });
    assert.equal(r.out, null);
  });
});

void writeFileSync;

describe('pnpm por defecto (§16)', () => {
  const npmCmd = (cwd) => hook('pre-tool-use.mjs', { tool_name: 'Bash', tool_input: { command: 'npm install lodash' }, cwd });
  test('pide confirmación en un repo sin package.json', () => {
    const r = tmpRepo({ files: { 'README.md': '# docs\n' } });
    assert.equal(decisionOf(npmCmd(r.dir)), 'ask');
    r.cleanup();
  });
  test('pide confirmación en un repo pnpm', () => {
    const r = tmpRepo({ files: { 'package.json': '{"packageManager":"pnpm@9.0.0"}' } });
    assert.equal(decisionOf(npmCmd(r.dir)), 'ask');
    r.cleanup();
  });
  test('permite npm si el repo usa npm explícitamente', () => {
    const r = tmpRepo({ files: { 'package.json': '{}', 'package-lock.json': '{}' } });
    assert.equal(decisionOf(npmCmd(r.dir)), null);
    r.cleanup();
  });
});
