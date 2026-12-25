// Candidato a release: lo que cada repo dejó en staging, comparado con el último release aprobado.
const TICKET = /\b[A-Z][A-Z0-9]+-\d+\b/g;
const finished = (r) => r.status === 'completed';

/** Última corrida que desplegó o intentó desplegar a staging (las de PR y las omitidas no cuentan). */
export const pickRun = (runs) => runs.find((r) => r.event !== 'pull_request' && r.conclusion !== 'skipped') ?? null;

/**
 * Motivo por el que el último despliegue del coordinador en `env` impide armar otro release, o null. `force` lo salta (la
 * persona comprobó que el lock coincide con lo que corre), salvo que haya un PR de corrección abierto (`correction`).
 */
export function lastDeployProblem({ env, runs, files, force = false, correction = null }) {
  const last = runs.find((r) => files(r.head_sha).includes(`releases/${env}.lock`));
  if (!last || (finished(last) && last.conclusion === 'success')) return null;
  if (!finished(last)) return `El release anterior sigue en curso: ${last.html_url}`;
  if (correction) return `El release anterior no terminó bien (${last.html_url}): relanza el despliegue o mergea su PR de corrección, #${correction}.`;
  return force ? null : `El release anterior no terminó bien (${last.html_url}) y no hay un PR de corrección abierto. Relanza el despliegue o, si comprobaste que releases/${env}.lock coincide con lo que corre, repite con --force («continuar» en el workflow).`;
}

const tickets = (messages) => [...new Set(messages.flatMap((m) => m.split('\n').filter((l) => /^Refs:/i.test(l)).flatMap((l) => l.match(TICKET) ?? [])))]
  .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

/**
 * runs(c) → corridas del workflow de staging, de la más nueva a la más vieja; artifact(c, run) → {lock} | {expired} | null;
 * commits(c, from, to) → {messages, truncated}. Devuelve {lock, body, changed, problems}; con problemas, lock es null.
 */
export function buildCandidate({ env, components, previous, runs, artifact, commits, rehearsal, forced = false }) {
  const problems = []; const changed = []; const rows = []; const next = {};
  let incomplete = false;
  for (const c of components) {
    const before = previous?.components[c.name];
    const run = pickRun(runs(c));
    if (!run) { problems.push(`${c.name}: nunca se desplegó a staging.`); continue; }
    if (!finished(run)) { problems.push(`${c.name}: su despliegue a staging sigue en curso (${run.html_url}).`); continue; }
    if (run.conclusion !== 'success') { problems.push(`${c.name}: su último despliegue a staging falló (${run.html_url}).`); continue; }
    const art = artifact(c, run);
    if (!art) { problems.push(`${c.name}: su último despliegue a staging no publicó release-lock (${run.html_url}).`); continue; }
    if (art.expired && before?.run !== run.id) { problems.push(`${c.name}: el release-lock de staging expiró; vuelve a desplegar a staging.`); continue; }
    const entry = art.expired ? before : { ...art.lock, run: run.id };
    const same = before && before.digest === entry.digest && before.version === entry.version;
    // Sin cambios se conserva la entrada anterior: volver a desplegar staging no es un release nuevo.
    next[c.name] = same ? before : entry;
    if (!same || env === 'staging') changed.push(c.name);
    let refs = '';
    if (!same && before) {
      try {
        const { messages, truncated } = commits(c, before.commit, entry.commit);
        refs = tickets(messages).join(', ');
        incomplete ||= truncated;
      } catch { incomplete = true; }
    }
    rows.push(`| ${c.name} | \`${entry.version}\` | ${same ? 'sin cambios' : before ? `\`${before.version}\`` : '—'} | ${refs || '—'} | [corrida](${run.html_url}) |`);
  }
  if (problems.length) return { lock: null, body: null, changed, problems };
  const body = [
    env === 'prod' ? 'Release del producto a **producción**.' : '**Ensayo** del release en staging: vuelve a desplegar todo, aunque no haya cambios.',
    '',
    '| Componente | Versión | Antes | Tickets | Staging |', '|---|---|---|---|---|', ...rows, '',
    'Estas versiones están juntas en staging y cada una pasó su prueba de humo.', '',
    `Al mergear se despliega en este orden: ${components.map((c) => c.name).join(' → ')}. Si uno falla, los siguientes no salen.`,
    ...(changed.length > 1 ? ['', 'Si algo falla, lo que ya se desplegó no retrocede. Cada componente debe funcionar con la versión anterior de los que le siguen.'] : []),
    ...(forced ? ['', 'El despliegue anterior no terminó bien y se decidió continuar: comprueba que la columna «Antes» sea lo que corre.'] : []),
    ...(incomplete ? ['', 'La lista de tickets puede estar incompleta: GitHub no entregó todos los commits.'] : []),
    '', 'Lo mergea una persona de `.github/prod-approvers`; cada repo lo comprueba antes de desplegar.', '',
  ].join('\n');
  return { lock: { version: 1, ...(env === 'staging' && rehearsal ? { rehearsal } : {}), components: next }, body, changed, problems };
}
