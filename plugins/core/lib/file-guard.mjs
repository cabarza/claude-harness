// Reglas para herramientas de archivos (Read, Edit, MultiEdit, Write, NotebookEdit, Grep, Glob).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve, isAbsolute } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  isSecretPath, protectedFileReason, sensitiveEditReason, isLiquibaseChangelog, destructiveDbOps,
  isContractFile, isTestFile, isThresholdConfig, focusViolations, loweredThresholds, packageVersionChanged,
} from './policy.mjs';
import { skipViolations } from './quarantine.mjs';
import { combine } from './bash-guard.mjs';
import { currentBranch } from './git.mjs';
import { checkBranch } from '../scripts/branch-check.mjs';

const WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
export const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'NotebookRead']);

export function targetPath(toolName, toolInput = {}) {
  if (toolName === 'NotebookEdit' || toolName === 'NotebookRead') return toolInput.notebook_path;
  if (toolName === 'Grep' || toolName === 'Glob') return toolInput.path;
  return toolInput.file_path;
}

/** Contenido antes/después del cambio propuesto. */
export function proposedChange(toolName, toolInput, absPath) {
  const before = absPath && existsSync(absPath) ? safeRead(absPath) : null;
  if (toolName === 'Write') return { before, after: toolInput.content ?? '', created: before === null };
  if (toolName === 'NotebookEdit') return { before, after: toolInput.new_source ?? '', created: false, partial: true, oldPart: '' };
  const edits = toolName === 'MultiEdit' ? (toolInput.edits ?? []) : [toolInput];
  let after = before ?? '';
  for (const e of edits) {
    if (typeof e.old_string !== 'string') continue;
    after = e.replace_all ? after.split(e.old_string).join(e.new_string ?? '') : after.replace(e.old_string, () => e.new_string ?? '');
  }
  return {
    before, after, created: before === null,
    oldPart: edits.map((e) => e.old_string ?? '').join('\n'),
    newPart: edits.map((e) => e.new_string ?? '').join('\n'),
  };
}

function safeRead(p) { try { return readFileSync(p, 'utf8'); } catch { return null; } }

/** Líneas añadidas: presentes en `after` y no en `before` (comparación por multiconjunto). */
export function addedLines(before, after) {
  const counts = new Map();
  for (const l of String(before ?? '').split('\n')) counts.set(l, (counts.get(l) ?? 0) + 1);
  const out = [];
  for (const l of String(after ?? '').split('\n')) {
    const n = counts.get(l) ?? 0;
    if (n > 0) counts.set(l, n - 1); else out.push(l);
  }
  return out;
}

export function repoRoot(absPath) {
  let dir = absPath;
  while (dir && !existsSync(dir)) dir = dirname(dir);
  try { if (!statSync(dir).isDirectory()) dir = dirname(dir); } catch { return null; }
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
}

export function lockedTests(root) {
  if (!root) return [];
  const p = resolve(root, '.harness', 'locked-tests');
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

/**
 * Evalúa una herramienta de archivos. ctx: {cwd}
 * Devuelve {decision: 'deny'|'ask'|null, reasons[]}.
 */
export function evaluateFileTool(toolName, toolInput, ctx = {}) {
  const raw = targetPath(toolName, toolInput);
  if (toolName === 'Grep' && (isSecretPath(toolInput?.glob ?? '') || isSecretPath(toolInput?.path ?? ''))) {
    return { decision: 'deny', reasons: ['Búsqueda dirigida a archivos de secretos.'] };
  }
  if (!raw) {
    // Grep/Glob sin path: revisar el patrón de glob por si apunta a secretos.
    if (toolName === 'Glob' && isSecretPath(toolInput?.pattern ?? '')) return { decision: 'deny', reasons: ['Búsqueda dirigida a archivos de secretos.'] };
    return { decision: null, reasons: [] };
  }
  const abs = isAbsolute(raw) ? raw : resolve(ctx.cwd ?? process.cwd(), raw);
  const findings = [];

  if (isSecretPath(abs) || (toolName === 'Grep' && isSecretPath(toolInput.glob ?? ''))) {
    findings.push({ decision: 'deny', reason: `Acceso a un archivo de secretos (${raw}) prohibido (§10, §11).` });
    return combine(findings);
  }
  if (READ_TOOLS.has(toolName) || !WRITE_TOOLS.has(toolName)) return combine(findings);

  if (/(^|\/)\.harness\/evidence\//.test(abs)) {
    return combine([{ decision: 'deny', reason: 'La evidencia de verificación solo la escriben `harness evidence run`, `harness e2e run` y `harness mutation run`.' }]);
  }
  const change = proposedChange(toolName, toolInput, abs);
  const prot = protectedFileReason(abs);
  if (prot) {
    if (change.created && /CHANGELOG\.md$/.test(abs)) {
      // El scaffold crea el CHANGELOG inicial; después lo mantiene release-please.
    } else if (change.created) {
      findings.push({ decision: 'ask', reason: `Creación de un archivo controlado: ${prot}` });
    } else {
      findings.push({ decision: 'deny', reason: prot });
    }
  }
  const sens = sensitiveEditReason(abs);
  if (sens) findings.push({ decision: 'ask', reason: `${sens} Requiere confirmación (tier alto).` });

  if (/(^|\/)package\.json$/.test(abs) && !change.created) {
    const v = packageVersionChanged(change.before, change.after);
    if (v) findings.push({ decision: 'deny', reason: `La versión (${v}) la gestiona release-please (§16).` });
  }

  if (isLiquibaseChangelog(abs)) {
    const ops = destructiveDbOps(addedLines(change.before, change.after).join('\n'));
    if (ops.length) findings.push({ decision: 'ask', reason: 'Migración destructiva detectada (drop/rename/modifyDataType/DELETE sin WHERE): usa expand/contract y rollback (§4, tier alto).' });
  }

  // Integridad de tests (§19)
  const root = repoRoot(abs);
  const rel = root ? relative(root, abs) : raw;
  // Un cambio del contrato nace de un change (§7): la rama lleva su ticket.
  if (root && isContractFile(rel)) {
    const branch = currentBranch(root);
    if (!['padre', 'hijo', 'fix'].includes(checkBranch({ branch }).kind)) {
      findings.push({ decision: 'ask', reason: `Cambia el contrato de la API en la rama «${branch}», que no es de un change: usa una rama feature/<TICKET>-<slug> (\`/propose\`). La CI del PR lo rechaza (§7).` });
    }
  }
  if (lockedTests(root).includes(rel)) {
    findings.push({ decision: 'deny', reason: `\`${rel}\` está bloqueado por test-writer: solo se desbloquea si cambia la spec (harness lock-tests, §19).` });
  }
  if (isTestFile(abs)) {
    const added = addedLines(change.before, change.after);
    const focus = focusViolations(added);
    if (focus.length) findings.push({ decision: 'deny', reason: `Tests enfocados (.only/fit) no se commitean: ${focus[0].trim()}` });
    const skips = skipViolations(rel, change.after, added);
    if (skips.length) findings.push({ decision: 'deny', reason: skips[0].quarantine
      ? `Una prueba no se desactiva a mano. Si es inestable y no hay arreglo todavía: \`harness quarantine add --file ${rel} --name "<prueba>" --issue <ticket>\` (§19): ${skips[0].line.trim()}`
      : `Test omitido sin issue enlazado (añade p. ej. "// PROJ-123" en la misma línea): ${skips[0].line.trim()}` });
  }
  if (isThresholdConfig(abs) && change.before !== null) {
    const lowered = loweredThresholds(change.before, change.after);
    if (lowered.length) findings.push({ decision: 'deny', reason: `No se bajan umbrales de cobertura/mutation (${lowered.join('; ')}) (§19).` });
  }
  return combine(findings);
}
