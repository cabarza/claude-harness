// Lee las sesiones de Claude Code (JSONL) para `harness metrics`. Solo extrae ids, fechas, modelo,
// contadores y clave del cambio: el texto de los mensajes nunca sale de aquí.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { walk, toPosix } from '../../scripts/_util.mjs';

/** Nombre de la carpeta que Claude Code usa para las sesiones de una ruta. */
export const projectSlug = (path) => path.replace(/[^a-zA-Z0-9]/g, '-');

const blocks = (content) => (Array.isArray(content) ? content : []);
const textOf = (content) => (typeof content === 'string' ? content : blocks(content).map((b) => b.text ?? '').join(' '));

export function parseSession(text, { key, session, subagent }) {
  const keyRe = new RegExp(`\\b${key}-\\d+\\b`, 'g');
  const usage = new Map();
  const waits = [];
  const pending = []; // registros vistos antes de la primera clave
  const questions = new Map();
  let change = null;
  let lastAssistant = null;
  let bad = 0;
  let lines = 0;
  let userText = 0;
  let withOrigin = 0;
  let branch;

  const signal = (value) => {
    const found = new Set(String(value ?? '').match(keyRe) ?? []);
    if (found.size !== 1) return;
    [change] = found;
    for (const record of pending.splice(0)) record.change = change;
  };
  const tag = (record) => {
    record.change = change;
    if (!change) pending.push(record);
    return record;
  };
  const wait = (id, kind, from, to) => {
    const ms = Date.parse(to) - Date.parse(from);
    if (ms >= 0) waits.push(tag({ id, session, ts: from, ms, kind }));
  };

  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    lines += 1;
    let row;
    try { row = JSON.parse(line); } catch { bad += 1; continue; }
    // La rama viene en cada línea: solo es una señal cuando cambia.
    if (row.gitBranch && row.gitBranch !== branch) {
      branch = row.gitBranch;
      signal(branch);
    }
    const content = row.message?.content;
    if (row.type === 'assistant' && row.message?.id) {
      lastAssistant = row.timestamp;
      for (const b of blocks(content)) {
        if (b.type !== 'tool_use') continue;
        signal(JSON.stringify(b.input));
        if (b.name === 'AskUserQuestion') questions.set(b.id, row.timestamp);
      }
      const u = row.message.usage;
      if (!u) continue;
      const { id, model } = row.message;
      const record = usage.get(id) ?? tag({ id, session, ts: row.timestamp, model, subagent, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      record.input = Math.max(record.input, u.input_tokens ?? 0);
      record.output = Math.max(record.output, u.output_tokens ?? 0);
      record.cacheRead = Math.max(record.cacheRead, u.cache_read_input_tokens ?? 0);
      record.cacheWrite = Math.max(record.cacheWrite, u.cache_creation_input_tokens ?? 0);
      usage.set(id, record);
    } else if (row.type === 'user') {
      const results = blocks(content).filter((b) => b.type === 'tool_result');
      for (const r of results) {
        if (questions.has(r.tool_use_id)) wait(r.tool_use_id, 'pregunta', questions.get(r.tool_use_id), row.timestamp);
        questions.delete(r.tool_use_id);
      }
      if (results.length || row.toolUseResult !== undefined) continue;
      userText += 1;
      if (row.origin) withOrigin += 1;
      if (row.origin?.kind !== 'human') continue;
      signal(textOf(content));
      if (!subagent && lastAssistant && row.promptSource !== 'queued') wait(row.uuid, 'turno', lastAssistant, row.timestamp);
      lastAssistant = null;
    }
  }
  const noOrigin = !subagent && userText > 0 && withOrigin === 0;
  const records = [...usage.values()];
  if (noOrigin) for (const record of records) record.noOrigin = true;
  return { usage: records, waits, bad, lines, noOrigin };
}

export function readSessions(configDir, roots, key) {
  const out = { usage: [], waits: [], bad: 0, lines: 0, noOrigin: 0 };
  for (const slug of new Set(roots.map(projectSlug))) {
    const dir = join(configDir, 'projects', slug);
    for (const file of walk(dir)) {
      if (!file.endsWith('.jsonl')) continue;
      let text;
      try { text = readFileSync(file, 'utf8'); } catch { continue; }
      const r = parseSession(text, { key, session: basename(file, '.jsonl'), subagent: toPosix(file).includes('/subagents/') });
      out.usage.push(...r.usage);
      out.waits.push(...r.waits);
      out.bad += r.bad;
      out.lines += r.lines;
      out.noOrigin += r.noOrigin ? 1 : 0;
    }
  }
  return out;
}
