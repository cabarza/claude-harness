#!/usr/bin/env node
// Hook SubagentStop: antes de que un subagente termine, verifica integridad de tests y
// (si existe) `task verify:changed` en su worktree. Si falla, el subagente debe seguir.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readInput, emit } from '../lib/hook-io.mjs';
import { run as testIntegrity } from '../scripts/test-integrity.mjs';
import { git } from '../lib/git.mjs';

const input = await readInput();
const cwd = input.cwd || process.cwd();
// Evita bucles: si ya bloqueamos una vez en este ciclo, dejamos terminar.
if (input.stop_hook_active) process.exit(0);

const top = (git(['rev-parse', '--show-toplevel'], { cwd, allowFail: true }) ?? '').trim();
if (!top) process.exit(0);

const problems = [];
let out = '';
const sink = { write: (s) => { out += s; } };
// --strict: fuera de la CI, un subagente no deja tests bloqueados modificados ni snapshots sin aprobar.
const code = await testIntegrity(['--strict'], { cwd: top, stdout: sink, stderr: sink, env: process.env });
if (code === 1) problems.push(out.trim());

const hasTaskfile = ['Taskfile.yml', 'Taskfile.yaml'].some((f) => existsSync(join(top, f)));
if (hasTaskfile) {
  try {
    const list = execFileSync('task', ['--list-all'], { cwd: top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    if (/\bverify:changed\b/.test(list)) {
      execFileSync('task', ['verify:changed'], { cwd: top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 55000 });
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      const tail = `${err.stdout ?? ''}${err.stderr ?? ''}`.trim().split('\n').slice(-30).join('\n');
      problems.push(`task verify:changed falló:\n${tail || err.message}`);
    }
  }
}
if (problems.length) {
  emit({ decision: 'block', reason: `[harness] Antes de terminar corrige:\n${problems.join('\n\n')}` });
}
