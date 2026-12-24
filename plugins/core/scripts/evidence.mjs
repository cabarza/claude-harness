// harness evidence: verifica en local y deja constancia para el merge bot (PR hijo → padre, sin CI en GitHub).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { git } from '../lib/git.mjs';
import { codeHash, evidencePath, readEvidence, isEvidence, EVIDENCE_DIR } from '../lib/evidence.mjs';
import { findReports, parseJUnit } from './spec-coverage.mjs';
import { parseCli, UsageError } from './_util.mjs';

const HELP = `Uso: harness evidence <run|check> [--branch <rama>]

  run    exige el árbol limpio, corre \`task ci\` y, si pasa, escribe ${EVIDENCE_DIR}<rama>.json con la huella
         del código y los casos JUnit de esta corrida (solo nombres y estado). Commitea ese archivo.
  check  sale 0 si la evidencia commiteada corresponde al código de HEAD; 1 si falta o está vencida.
`;

/** Cambios sin commitear, sin contar la propia evidencia. */
export const dirty = (cwd) => git(['status', '--porcelain', '--untracked-files=all', '--no-renames'], { cwd })
  .split('\n').filter(Boolean).map((l) => l.slice(3)).filter((p) => !isEvidence(p));

/** mtime de un archivo recién creado: mismo reloj que usará `task ci` al escribir los reportes. */
function now() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-evidence-mark-'));
  const f = join(dir, 'm');
  writeFileSync(f, '');
  const t = statSync(f).mtimeMs;
  rmSync(dir, { recursive: true, force: true });
  return t;
}

function record(ctx, root, branch) {
  const fail = (msg) => { ctx.stderr.write(`harness evidence: ${msg}\n`); return 1; };
  let pending = dirty(root);
  if (pending.length) return fail(`hay cambios sin commitear: ${pending.slice(0, 8).join(', ')}. La evidencia es del código commiteado.`);
  const hash = codeHash(root);
  const since = now();
  const r = spawnSync('task', ['ci'], { cwd: root, env: ctx.env, stdio: 'inherit' });
  if (r.error) return fail(`no pude ejecutar \`task ci\`: ${r.error.message}`);
  if (r.status !== 0) return fail('`task ci` falló: no se escribe evidencia.');
  pending = dirty(root);
  if (pending.length) return fail(`\`task ci\` modificó archivos: ${pending.slice(0, 8).join(', ')}. Commitéalos y repite.`);
  const testcases = findReports(root)
    .filter((f) => statSync(f).mtimeMs >= since)
    .flatMap((f) => { try { return parseJUnit(readFileSync(f, 'utf8')); } catch { return []; } });
  const path = evidencePath(branch);
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), `${JSON.stringify({ version: 1, hash, at: new Date().toISOString(), testcases }, null, 1)}\n`);
  ctx.stdout.write(`Evidencia escrita en ${path} (${testcases.length} caso(s)). Commitéala y haz push.\n`);
  return 0;
}

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, { branch: { type: 'string' } }, { allowPositionals: true });
    if (o.help) { ctx.stdout.write(HELP); return 0; }
    const [cmd, ...rest] = o._;
    if (!['run', 'check'].includes(cmd) || rest.length) throw new UsageError('Indica run o check.');
    const root = git(['rev-parse', '--show-toplevel'], { cwd: ctx.cwd }).trim();
    const branch = o.branch ?? git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root }).trim();
    if (cmd === 'run') return record(ctx, root, branch);
    const e = readEvidence(root, branch);
    if (!e) { ctx.stderr.write(`harness evidence: no hay evidencia commiteada para ${branch}.\n`); return 1; }
    if (e.hash !== codeHash(root)) { ctx.stderr.write('harness evidence: el código cambió después de la verificación; repite `harness evidence run`.\n'); return 1; }
    ctx.stdout.write(`Evidencia vigente para ${branch} (${e.at}).\n`);
    return 0;
  } catch (e) {
    ctx.stderr.write(`harness evidence: ${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}
