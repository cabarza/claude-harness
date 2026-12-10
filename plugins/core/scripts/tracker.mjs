// harness tracker: adaptador determinista del tracker (acuerdo §20, §28 U6). MVP: Jira Cloud (API REST v3).
// El agente invoca este script; nunca lee el token. Las credenciales se leen de un archivo bajo
// `<config>/harness/secrets/` (los hooks impiden al agente leer esa ruta) o de variables de entorno.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { loadProfile, expandHome } from '../lib/engagement.mjs';
import { resolveProject } from '../lib/project.mjs';

const HELP = `Uso: harness tracker <acción> [args] [--json]

  get <KEY>                       Resumen, estado, tipo, labels, padre y descripción (PII redactada)
  related <KEY>                   Tickets relacionados: hijos, hermanos (mismo padre) y enlazados, con tipo, estado y labels (PII redactada)
  transition <KEY> "<estado>"     Mueve el ticket al estado con ese nombre en el tablero (p. ej. "In Progress" o "En curso"); si no existe, lista los disponibles
  comment <KEY> "<texto>"         Agrega un comentario
  link <KEY> <url> [--title t]    Agrega un enlace remoto (p. ej. el PR)

Configuración (perfil del engagement):
  project:
    key: <CLAVE>              # clave del proyecto en Jira, propia de cada proyecto
  tracker:
    type: jira
    url: https://<sitio>.atlassian.net
Credenciales: <config>/harness/secrets/jira.json {"email": "...", "token": "..."}
              (o JIRA_EMAIL y JIRA_API_TOKEN). <config> = $CLAUDE_CONFIG_DIR o ~/.claude
`;

export const KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/;

/** Redacta PII típica antes de entregar texto al agente: emails, teléfonos, RUT chileno, tarjetas. */
export function redactPii(text) {
  return String(text ?? '')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/\b\d{1,2}\.?\d{3}\.?\d{3}-[\dkK]\b/g, '[rut]')
    .replace(/\b(?:\d[ -]?){12,18}\d\b/g, '[tarjeta]')
    .replace(/(\+?56\s?)?\b9\s?\d{4}\s?\d{4}\b/g, '[teléfono]')
    .replace(/\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g, '[teléfono]');
}

/** Convierte Atlassian Document Format a texto plano (párrafos, listas, encabezados, código). */
export function adfToText(node, depth = 0) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  const kids = (node.content ?? []).map((c) => adfToText(c, depth + (node.type?.endsWith('List') ? 1 : 0)));
  switch (node.type) {
    case 'text': return node.text ?? '';
    case 'hardBreak': return '\n';
    case 'paragraph': return `${kids.join('')}\n`;
    case 'heading': return `${'#'.repeat(node.attrs?.level ?? 2)} ${kids.join('')}\n`;
    case 'bulletList': case 'orderedList': return kids.join('');
    case 'listItem': return `${'  '.repeat(Math.max(0, depth - 1))}- ${kids.join('').trim()}\n`;
    case 'codeBlock': return `\`\`\`\n${kids.join('')}\n\`\`\`\n`;
    case 'mention': return '[mención]';
    default: return kids.join('');
  }
}

export const textToAdf = (text) => ({
  type: 'doc', version: 1,
  content: String(text).split(/\n{2,}/).map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p }] })),
});

export function loadConfig(env) {
  const profile = loadProfile(env);
  const t = profile.raw?.tracker ?? {};
  const url = (env.HARNESS_JIRA_URL ?? t.url ?? '').replace(/\/+$/, '');
  const base = env.CLAUDE_CONFIG_DIR ? expandHome(env.CLAUDE_CONFIG_DIR) : join(homedir(), '.claude');
  const credFile = join(base, 'harness', 'secrets', 'jira.json');
  let email = env.JIRA_EMAIL; let token = env.JIRA_API_TOKEN;
  if ((!email || !token) && existsSync(credFile)) {
    try { ({ email, token } = JSON.parse(readFileSync(credFile, 'utf8'))); } catch { /* se informa abajo */ }
  }
  return { type: t.type ?? 'jira', url, project: resolveProject(profile).key, email, token, credFile };
}

export function jiraClient({ url, email, token }, fetchImpl = globalThis.fetch) {
  const auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
  return async (method, path, body) => {
    const res = await fetchImpl(`${url}/rest/api/3${path}`, {
      method,
      headers: { Authorization: auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      // Nunca se devuelve el cuerpo crudo completo: puede traer datos del ticket.
      const msg = (() => { try { const j = JSON.parse(text); return [...(j.errorMessages ?? []), ...Object.values(j.errors ?? {})].join('; '); } catch { return ''; } })();
      const err = new Error(`Jira ${method} ${path} → HTTP ${res.status}${msg ? `: ${msg}` : ''}`);
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : null;
  };
}

export async function getIssue(call, key) {
  const i = await call('GET', `/issue/${key}?fields=summary,status,issuetype,labels,parent,description,priority`);
  const f = i.fields ?? {};
  return {
    key: i.key,
    type: f.issuetype?.name ?? null,
    status: f.status?.name ?? null,
    priority: f.priority?.name ?? null,
    summary: redactPii(f.summary),
    labels: f.labels ?? [],
    parent: f.parent ? { key: f.parent.key, summary: redactPii(f.parent.fields?.summary) } : null,
    description: redactPii(adfToText(f.description)).trim(),
  };
}

/** Hijos, hermanos (mismo padre) y tickets enlazados de `key`, en una sola búsqueda JQL. */
export async function relatedIssues(call, key) {
  const base = await call('GET', `/issue/${key}?fields=parent`);
  const parentKey = base.fields?.parent?.key ?? null;
  const jql = [`parent = ${key}`, ...(parentKey ? [`parent = ${parentKey}`] : []), `issue in linkedIssues(${key})`].join(' OR ');
  const q = new URLSearchParams({ jql: `(${jql}) ORDER BY key ASC`, fields: 'summary,status,issuetype,labels,parent', maxResults: '100' });
  const res = await call('GET', `/search/jql?${q}`);
  const out = { key, parent: parentKey, children: [], siblings: [], linked: [] };
  for (const i of res.issues ?? []) {
    if (i.key === key) continue;
    const f = i.fields ?? {};
    const item = { key: i.key, type: f.issuetype?.name ?? null, status: f.status?.name ?? null, summary: redactPii(f.summary), labels: f.labels ?? [] };
    const p = f.parent?.key;
    if (p === key) out.children.push(item);
    else if (parentKey && p === parentKey) out.siblings.push(item);
    else out.linked.push(item);
  }
  return out;
}

export async function transition(call, key, target) {
  const { transitions = [] } = await call('GET', `/issue/${key}/transitions`);
  const norm = (s) => String(s).trim().toLowerCase();
  const t = transitions.find((x) => norm(x.name) === norm(target) || norm(x.to?.name) === norm(target));
  if (!t) {
    const err = new Error(`Transición "${target}" no disponible para ${key}. Disponibles: ${transitions.map((x) => x.to?.name ?? x.name).join(', ') || 'ninguna'}`);
    err.usage = true;
    throw err;
  }
  await call('POST', `/issue/${key}/transitions`, { transition: { id: t.id } });
  return { key, status: t.to?.name ?? t.name };
}

export async function run(argv, ctx) {
  const json = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const [action, key, ...rest] = args;
  if (!action || action === '--help' || action === '-h') { ctx.stdout.write(HELP); return action ? 0 : 2; }
  if (!['get', 'related', 'transition', 'comment', 'link'].includes(action)) { ctx.stderr.write(`Acción desconocida: ${action}\n\n${HELP}`); return 2; }
  if (!KEY_RE.test(key ?? '')) { ctx.stderr.write(`Clave de ticket inválida: ${key ?? '(vacía)'} (formato PROJ-123)\n`); return 2; }

  const cfg = loadConfig(ctx.env);
  if (cfg.type !== 'jira') { ctx.stderr.write(`Tracker "${cfg.type}" no implementado en el MVP (solo jira).\n`); return 2; }
  if (!cfg.url) { ctx.stderr.write('Falta tracker.url en el perfil del engagement (o HARNESS_JIRA_URL).\n'); return 2; }
  if (!cfg.email || !cfg.token) { ctx.stderr.write(`Faltan credenciales de Jira. Crea ${cfg.credFile} con {"email","token"} (lo hace una persona; el agente no puede leerlo).\n`); return 2; }
  if (cfg.project && !key.startsWith(`${cfg.project}-`)) { ctx.stderr.write(`${key} no pertenece al proyecto del engagement (${cfg.project}).\n`); return 2; }

  const call = jiraClient(cfg, ctx.fetch);
  try {
    let out;
    if (action === 'get') out = await getIssue(call, key);
    else if (action === 'related') out = await relatedIssues(call, key);
    else if (action === 'transition') {
      if (!rest[0]) { ctx.stderr.write('Indica el estado destino.\n'); return 2; }
      out = await transition(call, key, rest.join(' '));
    } else if (action === 'comment') {
      if (!rest.length) { ctx.stderr.write('Indica el texto del comentario.\n'); return 2; }
      await call('POST', `/issue/${key}/comment`, { body: textToAdf(rest.join(' ')) });
      out = { key, commented: true };
    } else {
      const ti = rest.indexOf('--title');
      const title = ti !== -1 ? rest.splice(ti, 2)[1] : undefined;
      const url = rest[0];
      if (!/^https:\/\//.test(url ?? '')) { ctx.stderr.write('Indica una URL https.\n'); return 2; }
      await call('POST', `/issue/${key}/remotelink`, { object: { url, title: title ?? url } });
      out = { key, linked: url };
    }
    if (json) ctx.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    else if (action === 'get') {
      ctx.stdout.write(`${out.key} [${out.type}] ${out.summary}\nEstado: ${out.status}${out.parent ? ` · Padre: ${out.parent.key} ${out.parent.summary}` : ''}\nLabels: ${out.labels.join(', ') || '-'}\n\n${out.description}\n`);
    } else if (action === 'related') {
      const fmt = (i) => `  ${i.key} [${i.type}] ${i.status} · ${i.summary}${i.labels.length ? ` (${i.labels.join(', ')})` : ''}\n`;
      ctx.stdout.write(`${out.key}${out.parent ? ` · Padre: ${out.parent}` : ''}\n`);
      for (const [title, list] of [['Hijos', out.children], ['Hermanos', out.siblings], ['Enlazados', out.linked]]) {
        if (list.length) ctx.stdout.write(`${title}:\n${list.map(fmt).join('')}`);
      }
    } else ctx.stdout.write(`${JSON.stringify(out)}\n`);
    return 0;
  } catch (err) {
    ctx.stderr.write(`harness tracker: ${err.message}\n`);
    return err.usage ? 2 : 1;
  }
}
