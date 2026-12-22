// harness intent: el intent de un change (proposal + specs + threat) y su aprobación (acuerdo §32 S1).
// La aprobación es un archivo `approval.json` con el hash del intent. Solo lo escribe la CI cuando una
// persona pone el label `intent-approved`; si el intent cambia después, el hash deja de coincidir.
import { existsSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, resolve, basename } from 'node:path';
import { parseCli, UsageError, walk, toPosix, writeJson } from './_util.mjs';
import { checkPlan, ticketKey } from '../lib/plan.mjs';

const HELP = `Uso: harness intent <acción> [--change <carpeta>] [--json]

  hash                Hash SHA-256 del intent: proposal.md, threat.md y specs/**/*.md (tasks.md y approval.json no cuentan)
  check               Valida la estructura de la propuesta (secciones, tier, escenarios SC e infraestructura y configuración)
  verify              Exige approval.json y que su hash coincida con el intent actual (sale 1 si falta o está desactualizada)
  approve --by <login>  Escribe approval.json. Solo en GitHub Actions: lo hace la CI cuando una persona pone el label \`intent-approved\`

--change es la carpeta openspec/changes/<TICKET>-<slug> (por defecto, la actual).
`;

export const REQUIRED = ['Problema', 'Alcance', 'Escenarios', 'Datos personales', 'Contrato', 'Liberación', 'Infraestructura y configuración', 'Plan de hijos'];

const norm = (t) => String(t).replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').replace(/\n+$/, '\n');

/** Archivos que forman el intent, ordenados. */
export function intentFiles(dir) {
  const files = walk(dir).map((f) => toPosix(relative(dir, f))).filter((r) => r === 'proposal.md' || r === 'threat.md' || /^specs\/.+\.md$/.test(r));
  return files.sort();
}

export function intentHash(dir) {
  const h = createHash('sha256');
  for (const rel of intentFiles(dir)) {
    h.update(`${rel}\0${norm(readFileSync(join(dir, rel), 'utf8'))}\0`);
  }
  return h.digest('hex');
}

/** Devuelve los problemas de estructura de proposal.md (lista vacía = válida). */
export function checkProposal(text, { id = '' } = {}) {
  const problems = [];
  if (!/\*\*Tier:\*\*\s*(bajo|medio|alto)\b/i.test(text)) problems.push('Falta la línea `**Tier:** bajo|medio|alto`.');
  for (const h of REQUIRED) {
    const re = new RegExp(`^##\\s+${h.replace(/[()]/g, '\\$&')}\\s*$`, 'mi');
    const m = re.exec(text);
    if (!m) { problems.push(`Falta la sección "## ${h}".`); continue; }
    const rest = text.slice(m.index + m[0].length);
    const body = rest.split(/^##\s/m)[0].replace(/<!--[\s\S]*?-->/g, '').trim();
    if (!body) problems.push(`La sección "${h}" está vacía.`);
  }
  if (!/\bSC-[A-Z][A-Z0-9]+-\d+(-\d+)?\b/.test(text)) problems.push('No hay ningún escenario SC-<TICKET>-<n>.');
  const infra = /^##\s+Infraestructura y configuración\s*$/mi.exec(text);
  if (infra) {
    const body = text.slice(infra.index + infra[0].length).split(/^##\s/m)[0].replace(/<!--[\s\S]*?-->/g, '').trim();
    if (body && !/^(N\/A|ninguna?)\b/i.test(body)) {
      for (const k of ['Recursos', 'Variables', 'Secretos']) {
        if (!new RegExp(`\\b${k}\\b`, 'i').test(body)) problems.push(`Infraestructura y configuración: falta "${k}" (usa "ninguno" si no aplica).`);
      }
    }
  }
  problems.push(...checkPlan(text, ticketKey(id)));
  return problems;
}

function readApproval(dir) {
  const f = join(dir, 'approval.json');
  if (!existsSync(f)) return null;
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return { invalid: true }; }
}

export async function run(argv, ctx) {
  const out = ctx.stdout; const err = ctx.stderr;
  try {
    const [action, ...rest] = argv;
    if (!action || action === '--help' || action === '-h') { out.write(HELP); return action ? 0 : 2; }
    const o = parseCli(rest, { change: { type: 'string' }, by: { type: 'string' }, json: { type: 'boolean' } });
    if (o.help) { out.write(HELP); return 0; }
    if (!['hash', 'check', 'verify', 'approve'].includes(action)) throw new UsageError(`Acción desconocida: ${action}`);
    const dir = resolve(ctx.cwd, o.change ?? '.');
    if (!existsSync(join(dir, 'proposal.md')) || !statSync(dir).isDirectory()) throw new UsageError(`No hay proposal.md en ${dir}: usa --change <carpeta del change>.`);

    if (action === 'hash') { out.write(`${intentHash(dir)}\n`); return 0; }

    if (action === 'check') {
      const problems = checkProposal(readFileSync(join(dir, 'proposal.md'), 'utf8'), { id: basename(dir) });
      if (o.json) writeJson(out, { ok: !problems.length, problems });
      else if (problems.length) out.write(`${problems.map((p) => `✘ ${p}`).join('\n')}\n`); else out.write('✔ La propuesta tiene la estructura requerida.\n');
      return problems.length ? 1 : 0;
    }

    if (action === 'verify') {
      const a = readApproval(dir);
      const current = intentHash(dir);
      let reason = null;
      if (!a) reason = 'El intent no está aprobado: falta approval.json. Una persona pone el label `intent-approved` en el PR de la propuesta.';
      else if (a.invalid || !a.hash) reason = 'approval.json es inválido.';
      else if (a.hash !== current) reason = 'El intent cambió después de aprobarse (el hash no coincide): hay que aprobarlo de nuevo.';
      if (o.json) writeJson(out, { ok: !reason, reason, hash: current, approved_by: a?.approved_by ?? null });
      else out.write(reason ? `✘ ${reason}\n` : `✔ Intent aprobado por ${a.approved_by} (${a.approved_at}).\n`);
      return reason ? 1 : 0;
    }

    // approve: solo la CI
    if (ctx.env?.GITHUB_ACTIONS !== 'true') throw new UsageError('`approve` solo se ejecuta en GitHub Actions, tras el label `intent-approved` de una persona.');
    if (!o.by || !/^[A-Za-z0-9-]{1,39}$/.test(o.by) || /\[bot\]$/.test(o.by)) throw new UsageError('Falta --by <login de una persona>.');
    const problems = checkProposal(readFileSync(join(dir, 'proposal.md'), 'utf8'), { id: basename(dir) });
    if (problems.length) throw new UsageError(`No se puede aprobar una propuesta incompleta:\n${problems.join('\n')}`);
    const hash = intentHash(dir);
    writeFileSync(join(dir, 'approval.json'), `${JSON.stringify({ hash, approved_by: o.by, approved_at: new Date().toISOString(), files: intentFiles(dir) }, null, 2)}\n`);
    out.write(`aprobado\t${hash}\n`);
    return 0;
  } catch (e) {
    err.write(`harness intent: ${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}
