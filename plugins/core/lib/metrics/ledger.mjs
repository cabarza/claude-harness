// Registro acumulado de `harness metrics`, fuera de los repos. Claude Code borra las sesiones antiguas:
// lo ya leído se conserva aquí.
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { auditDir } from '../audit.mjs';
import { UsageError } from '../../scripts/_util.mjs';

export const KINDS = ['secreto', 'pii', 'contrato', 'migracion', 'defecto'];
const COUNTERS = ['input', 'output', 'cacheRead', 'cacheWrite', 'ms'];

export const ledgerDir = (env, client) => join(auditDir(env), '..', 'metrics', String(client).replace(/[^\w.-]/g, '_'));

function ensure(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

function readRows(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const rows = [];
  const bad = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { bad.push(line); }
  }
  if (bad.length) appendFileSync(`${file}.bad`, `${bad.join('\n')}\n`, { mode: 0o600 });
  return rows;
}

function mergeFile(file, incoming) {
  const byId = new Map(readRows(file).map((r) => [r.id, r]));
  for (const next of incoming) {
    const prev = byId.get(next.id);
    if (!prev) { byId.set(next.id, next); continue; }
    const merged = { ...prev, ...next, change: next.change ?? prev.change };
    for (const c of COUNTERS) if (c in merged) merged[c] = Math.max(prev[c] ?? 0, next[c] ?? 0);
    byId.set(next.id, merged);
  }
  const all = [...byId.values()];
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, all.map((r) => `${JSON.stringify(r)}\n`).join(''), { mode: 0o600 });
  renameSync(tmp, file);
  return all;
}

export function mergeLedger(dir, { usage, waits, blocks = [] }) {
  ensure(dir);
  return { usage: mergeFile(join(dir, 'usage.jsonl'), usage), waits: mergeFile(join(dir, 'waits.jsonl'), waits), blocks: mergeFile(join(dir, 'blocks.jsonl'), blocks) };
}

/** Veredicto de una persona sobre un bloqueo: 'falso' (no debió bloquear) o 'correcto'. */
export function markBlocks(dir, ids, verdict) {
  const file = join(dir, 'blocks.jsonl');
  const known = new Map(readRows(file).map((r) => [r.id, r]));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) throw new UsageError(`Bloqueo desconocido: ${unknown.join(', ')}. Mira los ids con \`harness metrics blocks\`.`);
  mergeFile(file, ids.map((id) => ({ ...known.get(id), verdict })));
}

export function addEscape(dir, { kind, note, change = null }) {
  if (!KINDS.includes(kind)) throw new UsageError(`--kind debe ser ${KINDS.join('|')}.`);
  if (!note?.trim()) throw new UsageError('Falta --note.');
  ensure(dir);
  const entry = { ts: new Date().toISOString(), kind, note: note.trim(), change };
  appendFileSync(join(dir, 'escapes.jsonl'), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  return entry;
}

export const readEscapes = (dir) => readRows(join(dir, 'escapes.jsonl'));

const phaseFile = (dir) => join(dir, 'phase.json');

export function readPhase(dir) {
  try { return JSON.parse(readFileSync(phaseFile(dir), 'utf8')); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new UsageError(`No se puede leer ${phaseFile(dir)}: ${err.message}`);
  }
}

/** Inicio y línea base de la fase. Reemplazarla cambia con qué se compara: exige `force`. */
export function savePhase(dir, phase, { force = false } = {}) {
  ensure(dir);
  const prev = force ? null : readPhase(dir);
  if (prev) throw new UsageError(`Ya hay una fase iniciada (${prev.name}, desde ${prev.since}); usa --force para reemplazarla.`);
  const tmp = `${phaseFile(dir)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(phase, null, 1)}\n`, { mode: 0o600 });
  renameSync(tmp, phaseFile(dir));
}
