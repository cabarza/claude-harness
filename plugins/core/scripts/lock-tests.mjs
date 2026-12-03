// harness lock-tests: gestiona .harness/locked-tests (tests fijados por test-writer, acuerdo §19).
// Solo lo usa el orquestador; el hook PreToolUse lo deniega a los subagentes.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { git } from '../lib/git.mjs';
import { parseLockList } from './test-integrity.mjs';

const HELP = `Uso: harness lock-tests <list|add|remove> [archivos...]

  list             Muestra los tests bloqueados
  add <archivos>   Bloquea tests recién escritos por test-writer (en rojo)
  remove <arch.>   Desbloquea (solo válido junto a un cambio de spec en openspec/)
`;

const HEADER = '# Tests bloqueados por test-writer (acuerdo §19). Los gestiona `harness lock-tests`.\n# El implementer no puede editarlos; se desbloquean solo si cambia la spec.\n';

export async function run(argv, ctx) {
  const [action, ...files] = argv;
  if (!action || action === '--help') { ctx.stdout.write(HELP); return action ? 0 : 2; }
  const top = (git(['rev-parse', '--show-toplevel'], { cwd: ctx.cwd, allowFail: true }) ?? '').trim();
  if (!top) { ctx.stderr.write('harness lock-tests: no es un repositorio git.\n'); return 2; }
  const file = join(top, '.harness', 'locked-tests');
  const current = existsSync(file) ? parseLockList(readFileSync(file, 'utf8')) : [];
  const rel = (f) => relative(top, resolve(ctx.cwd, f));
  if (action === 'list') { ctx.stdout.write(current.length ? `${current.join('\n')}\n` : '(sin tests bloqueados)\n'); return 0; }
  if (!files.length) { ctx.stderr.write('Indica al menos un archivo.\n'); return 2; }
  let next;
  if (action === 'add') {
    const missing = files.filter((f) => !existsSync(resolve(ctx.cwd, f)));
    if (missing.length) { ctx.stderr.write(`No existen: ${missing.join(', ')}\n`); return 2; }
    next = [...new Set([...current, ...files.map(rel)])].sort();
  } else if (action === 'remove') {
    const targets = new Set(files.map(rel));
    next = current.filter((p) => !targets.has(p));
  } else { ctx.stderr.write(HELP); return 2; }
  mkdirSync(join(top, '.harness'), { recursive: true });
  writeFileSync(file, `${HEADER}${next.join('\n')}\n`);
  ctx.stdout.write(`lock-tests: ${next.length} test(s) bloqueado(s).\n`);
  return 0;
}
