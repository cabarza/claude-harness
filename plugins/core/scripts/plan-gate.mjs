// harness plan-gate: decide si un plan de OpenTofu se aplica solo (acuerdo §32 S6). No aplica nada.
// La salida lleva direcciones, acciones, motivos y el digest; nunca valores del plan.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { classifyPlan, configResources, canonical, PlanError } from '../lib/plan-rules.mjs';
import { parseCli, UsageError, writeJson } from './_util.mjs';

const HELP = `Uso: harness plan-gate <plan.json> [--tree <hash>] [--approve <digest>] [--json]

Clasifica la salida de \`tofu show -json <plan>\`. Salidas (exit):
  auto   (0)  todos los cambios están en la lista de lo permitido, o --approve trae el digest de este plan
  human  (4)  requiere que una persona apruebe el digest
  error  (1)  plan ilegible, incompleto o de un formato desconocido: no se puede aprobar
  uso    (2)

Con exit 0, la línea «permisos:» dice con qué permisos se aplica: «rutina», o «completos» solo si --approve trae
el digest de este plan (también sirve para un plan auto que AWS rechazó).

--tree ata el digest al código de infra (git rev-parse HEAD:infra): si cambia, hay que aprobar de nuevo.
`;

/** Identifica exactamente lo que se aprobaría: los cambios con sus valores nuevos y el código que se ejecuta. */
export function digest(plan, tree) {
  const changes = (plan.resource_changes ?? [])
    .filter((r) => !['no-op', 'read'].includes(r.change.actions.join()) || r.change.importing || r.previous_address)
    .map(({ address, previous_address: previous, deposed, change }) => ({
      address, previous, deposed, actions: change.actions, after: change.after, after_unknown: change.after_unknown, importing: change.importing,
    }))
    .sort((a, b) => canonical(a).localeCompare(canonical(b)));
  const code = configResources(plan)
    .filter((r) => r.provisioners?.length || (r.mode === 'data' && ['external', 'http'].includes(r.type)))
    .map(({ address, expressions, provisioners }) => ({ address, expressions, provisioners }))
    .sort((a, b) => a.address.localeCompare(b.address));
  return createHash('sha256').update(canonical({ changes, code, tree })).digest('hex');
}

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, { approve: { type: 'string' }, tree: { type: 'string' }, json: { type: 'boolean' } }, { allowPositionals: true });
    if (o.help) { ctx.stdout.write(HELP); return 0; }
    if (o._.length !== 1) throw new UsageError('Indica un archivo de plan en JSON.');
    let plan;
    // Sin el mensaje de JSON.parse: cita parte del archivo, que puede traer secretos.
    try { plan = JSON.parse(readFileSync(resolve(ctx.cwd, o._[0]), 'utf8')); } catch { throw new PlanError('No pude leer el plan como JSON.'); }
    const { verdict, changes, global } = classifyPlan(plan);
    const hash = digest(plan, o.tree);
    const approved = o.approve === hash;
    const code = verdict === 'auto' || approved ? 0 : 4;
    const permissions = approved ? 'completos' : code === 0 ? 'rutina' : null;
    if (o.json) writeJson(ctx.stdout, { verdict, approved, permissions, digest: hash, changes, global });
    else {
      const head = `${verdict.toUpperCase()}${approved ? ', aprobado por digest' : ''}`;
      const lines = changes.map((c) => `- ${c.address} (${c.actions.join('+')}): ${c.reasons.join('; ') || 'permitido'}`);
      ctx.stdout.write([`### plan-gate: ${head}`, '', `digest: ${hash}`, ...(permissions ? [`permisos: ${permissions}`] : []), '', ...(lines.length ? lines : ['Sin cambios.']), ...global.map((g) => `- plan: ${g}`), ''].join('\n'));
    }
    return code;
  } catch (e) {
    ctx.stderr.write(`harness plan-gate: ${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}
