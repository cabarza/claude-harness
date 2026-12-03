// Crea repos git temporales para pruebas.
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';

export function tmpRepo({ branch = 'develop', files = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-test-'));
  const run = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  run('init', '-q', '-b', branch);
  run('config', 'user.email', 'test@example.invalid');
  run('config', 'user.name', 'Test');
  run('config', 'commit.gpgsign', 'false');
  const write = (rel, content) => {
    const p = join(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  };
  for (const [rel, content] of Object.entries(files)) write(rel, content);
  if (Object.keys(files).length) { run('add', '-A'); run('commit', '-q', '-m', 'chore: init'); }
  else run('commit', '-q', '--allow-empty', '-m', 'chore: init');
  return {
    dir,
    run,
    write,
    commit(msg = 'chore: change') { run('add', '-A'); run('commit', '-q', '-m', msg); },
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}
