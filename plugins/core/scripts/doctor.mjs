// harness doctor merge-bot: revisa todo lo que el merge bot necesita para funcionar en un repo y dice qué falta,
// con el comando para arreglarlo. Antes cada requisito se descubría por prueba y error (rama por defecto, tag del
// pin, variables, secret, permisos de la App).
import { spawnSync } from 'node:child_process';
import { parseCli, UsageError, writeJson } from './_util.mjs';
import { originSlug } from './sync.mjs';

const HELP = `Uso: harness doctor merge-bot [--repo <owner/nombre>] [--hub <owner/nombre>] [--json]

Comprueba, con la API de GitHub (gh), que el merge bot puede funcionar en el repo:
  - merge-bot.yml existe en la rama por defecto (GitHub solo dispara workflow_run y workflow_dispatch desde ahí)
  - el tag del pin de claude-harness existe
  - variables MERGE_BOT_ENABLED=true, MERGE_APP_CLIENT_ID y HUB_REPO; secret MERGE_APP_PRIVATE_KEY
  - el repo de specs (HUB_REPO) es accesible
  - diagnóstico de la última corrida fallida del bot
  - permisos de la GitHub App (no verificable desde el CLI: se lista lo que debe tener)
Sin --repo usa el remoto origin del directorio actual. Sale con 1 si algo bloquea.
`;

export const APP_PERMISSIONS = [
  ['Contents', 'Read and write'], ['Pull requests', 'Read and write'], ['Checks', 'Read-only'], ['Commit statuses', 'Read-only'], ['Actions', 'Read-only'],
];

/** Firmas de errores conocidos en el log de una corrida fallida → causa y arreglo. */
export const KNOWN_FAILURES = [
  [/permissions requested are not granted/i, 'La instalación de la App no tiene todos los permisos que pide el workflow.', 'En la App: Permissions & events (los 5 de la lista) y luego, en la instalación, "Review request" para aceptarlos.'],
  [/not a git repository/i, 'gh corrió antes del checkout sin saber el repo (workflow de una versión vieja).', 'harness sync --apply para subir merge-bot.yml a la versión actual.'],
  [/couldn't find remote ref refs\/tags|did not match any file\(s\) known to git|git' failed with exit code 1[\s\S]*claude-harness/i, 'El tag del pin de claude-harness no existe.', 'Publica el tag o vuelve a fijar el pin con harness sync.'],
  [/Could not resolve to a Repository|Not Found.*repos\//i, 'El token de la App no llega al repo de specs: la App no está instalada en el hub o HUB_REPO está mal.', 'Instala la App en el repo de specs y revisa la variable HUB_REPO.'],
  [/Input required and not supplied: (client-id|private-key)/i, 'Faltan MERGE_APP_CLIENT_ID o el secret MERGE_APP_PRIVATE_KEY.', 'gh variable set MERGE_APP_CLIENT_ID / gh secret set MERGE_APP_PRIVATE_KEY.'],
];

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, { repo: { type: 'string' }, hub: { type: 'string' }, json: { type: 'boolean' } }, { allowPositionals: true });
    if (o.help) { ctx.stdout.write(HELP); return 0; }
    if ((o._[0] ?? 'merge-bot') !== 'merge-bot') throw new UsageError('Subcomandos: merge-bot.');
    const slug = originSlug(ctx.cwd);
    const repo = o.repo ?? (slug ? `${slug.owner}/${slug.name}` : null);
    if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new UsageError('No pude deducir el repo; usa --repo owner/nombre.');
    const owner = repo.split('/')[0];
    const gh = (args) => { const r = spawnSync(ctx.env.HARNESS_GH_BIN || 'gh', args, { encoding: 'utf8' }); return { ok: r.status === 0, out: r.stdout ?? '', err: r.stderr ?? '' }; };
    const api = (path, extra = []) => gh(['api', ...extra, path]);
    const json = (r) => { try { return JSON.parse(r.out); } catch { return null; } };

    const items = [];
    const add = (id, level, detail, fix) => items.push({ id, level, ok: level === 'ok', detail, ...(fix ? { fix } : {}) });

    const meta = json(api(`repos/${repo}`));
    if (!meta) { add('repo', 'fail', `No puedo leer ${repo} con gh (¿sesión iniciada y permisos?).`, 'gh auth status'); return finish(items, repo, o, ctx); }
    const def = meta.default_branch;
    add('repo', 'ok', `${repo}, rama por defecto ${def}.`);

    // 1. El workflow en la rama por defecto
    const wf = api(`repos/${repo}/contents/.github/workflows/merge-bot.yml?ref=${def}`, ['-H', 'Accept: application/vnd.github.raw+json']);
    let pin = null;
    if (!wf.ok) {
      const dev = api(`repos/${repo}/contents/.github/workflows/merge-bot.yml?ref=develop`, ['-H', 'Accept: application/vnd.github.raw+json']);
      add('workflow', 'fail', dev.ok
        ? `merge-bot.yml está en develop pero no en ${def}: GitHub solo dispara workflow_run y workflow_dispatch desde la rama por defecto.`
        : `No existe .github/workflows/merge-bot.yml en ${def}.`,
      dev.ok ? `Promueve develop a ${def} (release) o cambia la rama por defecto a develop (Settings → Branches).` : 'harness scaffold … o copia la plantilla common/merge-bot.yml y mergéala.');
    } else {
      add('workflow', 'ok', `merge-bot.yml presente en ${def}.`);
      if (!/workflow_dispatch:/.test(wf.out)) add('dispatch', 'warn', 'merge-bot.yml no declara workflow_dispatch: no podrás lanzarlo a mano.', 'harness sync --apply');
      pin = /claude-harness\s*\n\s*ref:\s*v(\d+\.\d+\.\d+)/.exec(wf.out)?.[1] ?? null;
    }

    // 2. Tag del pin
    if (pin) {
      const t = api(`repos/${owner}/claude-harness/git/ref/tags/v${pin}`);
      add('tag', t.ok ? 'ok' : 'fail', t.ok ? `El tag v${pin} de ${owner}/claude-harness existe.` : `El pin apunta a v${pin} y ese tag no existe en ${owner}/claude-harness: el bot falla al hacer checkout del CLI.`, t.ok ? undefined : 'Publica el tag, o fija el pin a uno existente con harness sync.');
    }

    // 3. Variables y secret
    const vars = Object.fromEntries((json(api(`repos/${repo}/actions/variables`))?.variables ?? []).map((v) => [v.name, v.value]));
    const secrets = (json(api(`repos/${repo}/actions/secrets`))?.secrets ?? []).map((s) => s.name);
    if (vars.MERGE_BOT_ENABLED === 'true') add('enabled', 'ok', 'MERGE_BOT_ENABLED=true.');
    else add('enabled', 'fail', `MERGE_BOT_ENABLED=${vars.MERGE_BOT_ENABLED ?? '(sin definir)'}: el job se salta sin avisar.`, `gh variable set MERGE_BOT_ENABLED -R ${repo} --body true`);
    add('client-id', vars.MERGE_APP_CLIENT_ID ? 'ok' : 'fail', vars.MERGE_APP_CLIENT_ID ? 'MERGE_APP_CLIENT_ID definida.' : 'Falta MERGE_APP_CLIENT_ID.', vars.MERGE_APP_CLIENT_ID ? undefined : `gh variable set MERGE_APP_CLIENT_ID -R ${repo} --body <Client ID de la App>`);
    add('private-key', secrets.includes('MERGE_APP_PRIVATE_KEY') ? 'ok' : 'fail', secrets.includes('MERGE_APP_PRIVATE_KEY') ? 'Secret MERGE_APP_PRIVATE_KEY definido.' : 'Falta el secret MERGE_APP_PRIVATE_KEY.', secrets.includes('MERGE_APP_PRIVATE_KEY') ? undefined : `gh secret set MERGE_APP_PRIVATE_KEY -R ${repo} < clave.pem`);

    // 4. Repo de specs
    const hub = o.hub ?? (vars.HUB_REPO || null);
    if (!hub) add('hub', 'warn', 'HUB_REPO vacía: se asume que este repo es el hub (correcto solo en el repo de specs).', `gh variable set HUB_REPO -R ${repo} --body <owner/repo-de-specs>`);
    else if (hub === repo) add('hub', 'ok', 'Este repo es el hub.');
    else { const h = api(`repos/${hub}`); add('hub', h.ok ? 'ok' : 'fail', h.ok ? `Hub ${hub} accesible.` : `No puedo leer el hub ${hub}.`, h.ok ? undefined : 'Revisa HUB_REPO y que la App esté instalada también en el hub.'); }

    // 5. Última corrida
    const runs = json(api(`repos/${repo}/actions/workflows/merge-bot.yml/runs?per_page=10`))?.workflow_runs ?? [];
    // Las corridas por `push` de una rama con el workflow roto no cuentan: el bot corre por workflow_run o a mano.
    const last = runs.find((r) => r.event !== 'push' && r.conclusion && r.conclusion !== 'skipped');
    if (last?.conclusion === 'failure') {
      const log = gh(['run', 'view', String(last.id), '-R', repo, '--log-failed']);
      const known = KNOWN_FAILURES.find(([re]) => re.test(log.out + log.err));
      add('ultima-corrida', 'fail', known ? `La última corrida (${last.id}) falló: ${known[1]}` : `La última corrida (${last.id}) falló y no reconozco la causa.`, known ? known[2] : `gh run view ${last.id} -R ${repo} --log-failed`);
    } else if (last) add('ultima-corrida', 'ok', `Última corrida (${last.id}): ${last.conclusion}.`);
    else add('ultima-corrida', 'warn', 'Sin corridas del bot todavía.', `gh workflow run merge-bot.yml -R ${repo} --ref ${def} -f pr=<número>`);

    // 6. Permisos de la App: no se pueden consultar sin la clave privada
    add('permisos-app', 'manual', `No verificable desde el CLI. La App debe tener: ${APP_PERMISSIONS.map(([p, n]) => `${p} (${n})`).join(', ')}; estar instalada en ${repo}${hub && hub !== repo ? ` y en ${hub}` : ''}, y la instalación debe haber aceptado los permisos nuevos.`);
    return finish(items, repo, o, ctx);
  } catch (e) {
    ctx.stderr.write(`harness doctor: ${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}

function finish(items, repo, o, ctx) {
  const fails = items.filter((i) => i.level === 'fail');
  if (o.json) writeJson(ctx.stdout, { repo, ok: fails.length === 0, items });
  else {
    ctx.stdout.write(`harness doctor merge-bot — ${repo}\n`);
    for (const i of items) {
      ctx.stdout.write(`${{ ok: '✔', fail: '✘', warn: '⚠', manual: '☐' }[i.level]} ${i.id}: ${i.detail}\n`);
      if (i.fix) ctx.stdout.write(`    → ${i.fix}\n`);
    }
    ctx.stdout.write(fails.length ? `\n${fails.length} problema(s) bloquean al bot.\n` : '\nNada bloquea al bot.\n');
  }
  return fails.length ? 1 : 0;
}
