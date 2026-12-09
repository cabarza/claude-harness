// harness project: muestra y valida la configuración del proyecto activo (clave del tracker y repos por rol).
// Los comandos y skills la consultan aquí en lugar de suponer nombres de repos o claves.
import { loadProfile } from '../lib/engagement.mjs';
import { resolveProject, reposByRole, repoForPath, specsRoot, ROLES } from '../lib/project.mjs';

const HELP = `Uso: harness project [show|key|repos [--role <rol>]|current|specs|check] [--json]

  show      Proyecto completo: nombre, clave y repos (por defecto)
  key       Solo la clave del tracker (p. ej. para formar SC-<KEY>-<n>-<m>)
  repos     Repos del proyecto; con --role filtra (${Object.keys(ROLES).join(', ')})
  current   Repo del proyecto que contiene el directorio actual
  specs     Ruta del directorio openspec del hub de specs (rol specs), si existe
  check     Valida la configuración (exit 1 si hay errores)

Se configura en el perfil del engagement (HARNESS_PROFILE):
  project:
    name: <Nombre>
    key: <CLAVE>              # clave del proyecto en el tracker; obligatoria
    repos:
      - name: <repo>          # nombre real del repo
        role: specs|api|schema|app|site|infra|other
        stack: nest|expo|liquibase|astro|docs|other
        path: <ruta>          # opcional; relativa a root; por defecto <root>/<name>
`;

export async function run(argv, ctx) {
  const json = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const action = args[0] && !args[0].startsWith('-') ? args[0] : 'show';
  if (action === '--help' || args.includes('--help') || args.includes('-h')) { ctx.stdout.write(HELP); return 0; }
  const profile = loadProfile(ctx.env);
  if (!profile.active) { ctx.stderr.write('No hay perfil de engagement activo (HARNESS_PROFILE).\n'); return 2; }
  if (profile.error) { ctx.stderr.write(`${profile.error}\n`); return 2; }
  const project = resolveProject(profile);
  const out = (value, text) => { ctx.stdout.write(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`); };

  switch (action) {
    case 'show':
      out(project, [
        `Proyecto: ${project.name ?? '-'}  Clave: ${project.key ?? '(sin definir)'}`,
        ...project.repos.map((r) => `  [${r.role}] ${r.name}${r.stack ? ` (${r.stack})` : ''} → ${r.path ?? '(sin ruta)'}`),
        ...project.errors.map((e) => `  ⚠ ${e}`),
      ].join('\n'));
      return project.errors.length ? 1 : 0;
    case 'key':
      if (!project.key) { ctx.stderr.write(`${project.errors[0]}\n`); return 1; }
      out({ key: project.key }, project.key);
      return 0;
    case 'repos': {
      const ri = args.indexOf('--role');
      const role = ri !== -1 ? args[ri + 1] : null;
      if (role && !(role in ROLES)) { ctx.stderr.write(`Rol desconocido: ${role}\n`); return 2; }
      const list = role ? reposByRole(project, role) : project.repos;
      out(list, list.map((r) => `${r.name}\t${r.role}\t${r.stack ?? '-'}\t${r.path ?? '-'}`).join('\n') || '(ninguno)');
      return 0;
    }
    case 'current': {
      const r = repoForPath(project, ctx.cwd);
      if (!r) { ctx.stderr.write('El directorio actual no es un repo del proyecto.\n'); return 1; }
      out(r, `${r.name}\t${r.role}\t${r.stack ?? '-'}\t${r.path}`);
      return 0;
    }
    case 'specs': {
      const p = specsRoot(project);
      if (!p) { ctx.stderr.write('El proyecto no tiene repo con rol specs: las specs viven en openspec/ de cada repo.\n'); return 1; }
      out({ specs: p }, p);
      return 0;
    }
    case 'check':
      if (project.errors.length) { for (const e of project.errors) ctx.stderr.write(`✖ ${e}\n`); return 1; }
      out({ ok: true }, `OK: ${project.key}, ${project.repos.length} repo(s).`);
      return 0;
    default:
      ctx.stderr.write(HELP);
      return 2;
  }
}
