// Plan de hijos de una propuesta: lo leen `harness intent check` (al proponer) y `harness merge-gate` (al mergear).
// Vive aparte para que las dos validaciones usen exactamente el mismo parser.

/** Clave del ticket a partir del id del change: PBK-117-registro-link-magico → PBK-117. */
export const ticketKey = (id = '') => /^([A-Z][A-Z0-9]+-\d+)/.exec(id)?.[1] ?? '';

/**
 * Escenarios de una celda del plan. Acepta IDs completos (SC-PBK-117-6) y abreviados: SC-6, 22 · SC-1 a 17 · -2, -3.
 * Los abreviados se completan con la clave del ticket; sin clave solo valen los completos.
 */
export function expandScenarios(cell = '', key = '') {
  cell = cell.replace(/(\d)\s*\/\s*(?=\d)/g, '$1, '); // SC-7/8/9 ≡ SC-7, 8, 9
  const out = new Set(cell.match(/SC-[A-Z0-9]+-\d+(-\d+)?/g) ?? []);
  if (!key) return [...out];
  const range = (a, b, k) => { const x = Number(a); const y = b === undefined ? x : Number(b); if (y >= x && y - x <= 500) for (let i = x; i <= y; i++) out.add(`SC-${k}-${i}`); };
  for (const part of cell.split(/[,;]/).map((t) => t.trim())) {
    // SC-6 · SC-1 a 17 · SC-PBK-117-6 a SC-PBK-117-9
    let m = /^SC-(?:([A-Z][A-Z0-9]+-\d+)-)?(\d+)(?:\s+a\s+(?:SC-(?:[A-Z][A-Z0-9]+-\d+-)?)?(\d+))?$/.exec(part);
    if (m) { range(m[2], m[3], m[1] ?? key); continue; }
    // 22 · -2 · 21 a 24 (continúan la lista anterior)
    m = /^-?(\d+)(?:\s+a\s+(\d+))?$/.exec(part);
    if (m) range(m[1], m[2], key);
  }
  return [...out];
}

/** Filas de la tabla "Plan de hijos": [{hijo, capa, rutas[], escenarios[]}]. `key` completa los escenarios abreviados. */
export function planRows(proposal, key = '') {
  const sec = /^##\s+Plan de hijos\s*$/mi.exec(proposal);
  if (!sec) return [];
  const lines = proposal.slice(sec.index + sec[0].length).split(/^##\s/m)[0].split('\n').filter((l) => l.trim().startsWith('|'));
  if (lines.length < 3) return [];
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const head = cells(lines[0]).map((c) => c.toLowerCase());
  const iR = head.findIndex((c) => c.startsWith('ruta'));
  const iE = head.findIndex((c) => c.startsWith('escenario'));
  if (iR === -1) return [];
  const list = (c) => (c ? [...(c.match(/`([^`]+)`/g) ?? []).map((t) => t.slice(1, -1)), ...(/`/.test(c) ? [] : c.split(/[,;]/).map((t) => t.trim()))] : []).filter((t) => t && t !== '—' && t !== '-');
  return lines.slice(2).map((l) => {
    const c = cells(l);
    return { hijo: c[0] ?? '', capa: c[1] ?? '', rutas: list(c[iR]), escenarios: iE === -1 ? [] : expandScenarios(c[iE] ?? '', key) };
  });
}

const section = (text, title) => {
  const m = new RegExp(`^##\\s+${title}\\s*$`, 'mi').exec(text);
  return m ? text.slice(m.index + m[0].length).split(/^##\s/m)[0].replace(/<!--[\s\S]*?-->/g, '') : null;
};

/**
 * Problemas del plan de hijos que el merge bot descubriría recién en el primer PR: filas ilegibles, rutas
 * inválidas, escenarios que no existen o que ningún hijo cubre. `key` es la clave del ticket (p. ej. PBK-117).
 */
export function checkPlan(text, key = '') {
  const body = section(text, 'Plan de hijos');
  if (body === null || !body.trim() || /^\s*(N\/A|ninguno|ninguna)\b/i.test(body)) return [];
  const k = key || /\*\*Ticket:\*\*\s*([A-Z][A-Z0-9]+-\d+)/.exec(text)?.[1] || /^#\s+([A-Z][A-Z0-9]+-\d+)\b/m.exec(text)?.[1] || '';
  const rows = planRows(text, k);
  if (!rows.length) return ['Plan de hijos: no hay una tabla legible (columnas Hijo, Repo / capa, Rutas, Escenarios). Si no hay hijos, escribe "ninguno".'];
  const problems = [];
  const seen = new Set();
  for (const r of rows) {
    const part = /--([a-z0-9-]+)/.exec(r.hijo)?.[1];
    if (!part) { problems.push(`Plan de hijos: la fila "${r.hijo}" no nombra su rama como \`--<parte>\`.`); continue; }
    if (seen.has(part)) problems.push(`Plan de hijos: el hijo --${part} aparece más de una vez.`);
    seen.add(part);
    if (!r.capa) problems.push(`Plan de hijos: --${part} no dice su repo o capa (el bot lo usa para saber qué escenarios le tocan).`);
    if (!r.rutas.length) problems.push(`Plan de hijos: --${part} no declara rutas; el bot no podría comprobar el alcance.`);
    for (const ruta of r.rutas) if (ruta.startsWith('/') || ruta.split('/').includes('..')) problems.push(`Plan de hijos: --${part} tiene una ruta inválida (${ruta}); usa rutas relativas al repo.`);
  }
  // En la sección de escenarios el agente agrupa: SC-PBK-117-7/8/9.
  const declared = new Set([...(section(text, 'Escenarios') ?? '').matchAll(/SC-([A-Z][A-Z0-9]+-\d+)-(\d+(?:\/\d+)*)/g)].flatMap((m) => m[2].split('/').map((n) => `SC-${m[1]}-${n}`)));
  const planned = new Set(rows.flatMap((r) => r.escenarios));
  const unknown = [...planned].filter((id) => declared.size && !declared.has(id));
  if (unknown.length) problems.push(`Plan de hijos: escenarios que la propuesta no declara: ${unknown.slice(0, 6).join(', ')}${unknown.length > 6 ? '…' : ''}.`);
  const uncovered = [...declared].filter((id) => !planned.has(id));
  if (uncovered.length) problems.push(`Plan de hijos: escenarios que ningún hijo cubre: ${uncovered.slice(0, 6).join(', ')}${uncovered.length > 6 ? '…' : ''}.`);
  return problems;
}
