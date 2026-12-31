// harness merge-gate: decide si el bot puede mergear un PR (acuerdo §32 S2).
// No mergea nada ni llama a GitHub: recibe los hechos de GitHub por flags y calcula el resto
// con git y con los demás subcomandos (intent, triage, test-integrity, spec-coverage).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveBase, git } from '../lib/git.mjs';
import { isTestFile } from '../lib/policy.mjs';
import { parseCli, UsageError, writeJson, matchGlob } from './_util.mjs';
import { planRows, expandScenarios, ticketKey } from '../lib/plan.mjs';
import { infraRisks } from '../lib/infra-merge.mjs';
import { marksOf } from '../lib/quarantine.mjs';
import { codeHash, readEvidence, readE2eEvidence, readMutationEvidence, isEvidence } from '../lib/evidence.mjs';
import { changedRanges, codeOutsideSrc, calibrationCount, scoreOf, CALIBRATION, MIN_MUTANTS, MIN_SCORE } from '../lib/mutation.mjs';

export { planRows, expandScenarios, ticketKey };
import { run as runIntent } from './intent.mjs';
import { run as runTriage, isTest, tierRank, maxTier, TIERS } from './triage.mjs';
import { run as runIntegrity } from './test-integrity.mjs';
import { computeCoverage, findReports, parseJUnit } from './spec-coverage.mjs';

const HELP = `Uso: harness merge-gate --head-ref <rama> --base-ref <rama> --checks green|red|pending [opciones] [--json]

Decide si un PR se puede mergear sin una persona. Salidas (exit):
  merge    (0)  se cumplen todas las condiciones
  wait     (3)  faltan checks por terminar
  blocked  (1)  algo falló y se corrige (CI roja, test-integrity, cobertura, borrador, label de bloqueo)
  human    (4)  requiere una persona (fuera del alcance, intent sin aprobar, PR no automatizable, tier sobre --max-tier)

  --head-ref / --base-ref   ramas del PR (feature/<id>--<parte> → feature/<id>, o feature/<id> → develop)
  --checks <estado>         estado de los checks de GitHub, calculado por el workflow
  --ci-ran                  el workflow ci corrió y pasó en el PR (obligatorio en padre → develop)
  --title <texto>           título del PR; debe ser un Conventional Commit
  --draft                   el PR es borrador
  --changes-requested       hay una revisión que pide cambios
  --labels a,b              labels del PR (HARNESS_LABELS para test-integrity)
  --hub <dir>               checkout del repo de specs. Sin --hub, este repo es el hub
  --reports <dir|glob>      reportes JUnit (repetible) para comprobar los escenarios del PR
  --max-tier <tier>         tier más alto que el bot puede mergear: bajo|medio|alto. Por defecto alto (el tier no bloquea:
                            el intent aprobado ya cubre el riesgo). Úsalo para restringir el bot, p. ej. --max-tier medio
  --json                    salida JSON
En un PR hijo → padre no hay CI: exige la evidencia commiteada de \`harness evidence run\` para el código de HEAD.
Con \`e2e: required\` en .harness/client.yaml de la base, padre → develop exige la evidencia de \`harness e2e run\`
para el código de HEAD y sin casos fallidos; en un hijo, los escenarios que solo prueba e2e/ se difieren al padre.
Con \`mutation: required\` en la base, padre → develop de tier medio o alto exige la evidencia de \`harness mutation run\`
para el código de HEAD, con ${MIN_SCORE} % o más; los primeros ${CALIBRATION} PR solo avisan.
Un PR que agrega o renueva una cuarentena (\`harness quarantine\`) es human.
Un hijo que solo cambia el contrato (contracts/**, YAML o JSON) difiere sus escenarios sin test al padre.
En un repo con infra/tofu el bot solo mergea recursos y data de AWS, variables, locals, outputs, llamadas a módulos
locales, *.tfvars y documentación. .github/**, proveedores, backend y cualquier otro archivo de infra/ son human (S6).
Un PR hacia main nunca es automatizable (§32 S7).
`;

export const BLOCK_LABELS = ['no-merge-bot', 'do-not-merge', 'hold', 'wip'];
const TITLE_RE = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)]+\))?!?: \S/;
const CHILD_RE = /^feature\/([A-Z][A-Z0-9]+-\d+-[a-z0-9-]+)--([a-z0-9-]+)$/;
const PARENT_RE = /^feature\/([A-Z][A-Z0-9]+-\d+-[a-z0-9-]+)$/;

/** Tipo de PR y change-id a partir de las ramas. */
export function classifyPr(head, base) {
  let m = CHILD_RE.exec(head);
  if (m && base === `feature/${m[1]}`) return { kind: 'child', id: m[1], part: m[2] };
  m = head.includes('--') ? null : PARENT_RE.exec(head);
  if (m && base === 'develop') return { kind: 'parent', id: m[1], part: null };
  return { kind: null };
}

/** Archivos de un repo de infra que solo puede mergear una persona; null si no es un repo de infra. */
function infraReview(cwd, base) {
  const isInfra = existsSync(join(cwd, 'infra', 'tofu')) || Boolean((git(['ls-tree', base, 'infra/tofu'], { cwd, allowFail: true }) ?? '').trim());
  if (!isInfra) return null;
  // Sin detección de renombres: mover un archivo fuera de .github también cuenta.
  const files = (git(['diff', '--name-only', '--no-renames', '--merge-base', base, 'HEAD'], { cwd, allowFail: true }) ?? '').split('\n').filter((f) => f && !isEvidence(f));
  const from = (git(['merge-base', base, 'HEAD'], { cwd, allowFail: true }) ?? '').trim() || base;
  return infraRisks(files, (path, side) => git(['show', `${side === 'base' ? from : 'HEAD'}:${path}`], { cwd, allowFail: true }));
}

const hasGlob = (s) => /[*?{]/.test(s);
export const inScope = (file, pattern) => {
  if (hasGlob(pattern)) return matchGlob(file, pattern);
  const p = pattern.replace(/\/+$/, '');
  return file === p || file.startsWith(`${p}/`);
};

/** Datos del repo desde .harness/client.yaml: nombre y rol (schema, api…). */
export function repoInfo(cwd) {
  const f = join(cwd, '.harness', 'client.yaml');
  if (!existsSync(f)) return {};
  const block = /^repo:\s*\n((?:[ \t]+.*\n?)*)/m.exec(readFileSync(f, 'utf8'))?.[1] ?? '';
  const get = (k) => new RegExp(`^[ \\t]+${k}:\\s*([^\\s#]+)`, 'm').exec(block)?.[1];
  return { name: get('name'), role: get('role') };
}

/** ¿La base del PR trae `<key>: required`? Se lee de la base: un PR no puede apagar su propia exigencia. */
const requires = (cwd, base, key) => new RegExp(`^${key}:[ \\t]*["']?required["']?[ \\t]*(#.*)?\\r?$`, 'm').test(git(['show', `${base}:.harness/client.yaml`], { cwd, allowFail: true }) ?? '');

/** ¿Algún test de e2e/ en HEAD nombra el escenario? */
const inE2eTests = (cwd, id) => git(['grep', '-q', '-E', `${id}([^0-9-]|-[^0-9]|$)`, 'HEAD', '--', 'e2e/*.spec.ts', 'e2e/*.test.ts'], { cwd, allowFail: true }) !== null;

/**
 * ¿El PR solo cambia el contrato de la API (contracts/**.yaml|yml|json)? Ahí todavía no hay código que probar.
 * Sin detección de renombres: mover código a contracts/ también cuenta como tocar código.
 */
function onlyContract(cwd, base) {
  const files = (git(['diff', '--name-only', '--no-renames', '--merge-base', base, 'HEAD'], { cwd, allowFail: true }) ?? '').split('\n').filter((f) => f && !isEvidence(f));
  return files.length > 0 && files.every((f) => /^contracts\/.+\.(ya?ml|json)$/.test(f));
}

/** ¿La columna "Repo / capa" de la fila corresponde a este repo? (back + BD → piggy-bank-back) */
export function rowIsOfRepo(row, repoName = '') {
  const segs = repoName.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return (row.capa.toLowerCase().match(/[a-z0-9]+/g) ?? []).some((t) => t.length > 2 && segs.includes(t));
}

/** El hijo de la rama (`--esquema-ajuste`) usa la fila de su parte base (`--esquema`). */
const partMatches = (hijo, part) => {
  const base = /--([a-z0-9-]+)/.exec(hijo)?.[1];
  return base === part;
};

/** Patrones permitidos y escenarios exigidos para este PR. Con `repo`, solo cuentan las filas de ese repo. */
export function scopeFor({ kind, part, rows, repo }) {
  const mine = repo ? rows.filter((r) => rowIsOfRepo(r, repo)) : [];
  const base = mine.length ? mine : rows;
  let own = [];
  if (kind === 'child') {
    own = base.filter((r) => partMatches(r.hijo, part));
    // ajuste o corrección de una parte: --esquema-ajuste usa la fila de --esquema
    if (!own.length) own = base.filter((r) => { const b = /--([a-z0-9-]+)/.exec(r.hijo)?.[1]; return b && part.startsWith(`${b}-`); });
  }
  const used = own.length ? own : base;
  return { patterns: [...new Set(used.flatMap((r) => r.rutas))], rows: used };
}

/** Evidencia de mutation del PR padre: {ok, detail}. El puntaje se recalcula; lo que no se puede comprobar bloquea. */
function judgeMutation(cwd, base, id, tier) {
  const no = (detail) => ({ ok: false, detail });
  const yes = (detail) => ({ ok: true, detail });
  if (tier === 'bajo') return yes('No se exige en tier bajo.');
  if (base === 'HEAD') return no('No encuentro la rama base: no se puede saber qué líneas cambió el PR.');
  let ranges;
  let outside;
  try { ranges = changedRanges({ cwd, base }); outside = codeOutsideSrc({ cwd, base }); } catch (e) { return no(`No se pudieron calcular las líneas cambiadas: ${e.message}`); }
  if (!ranges.length) return yes(`El PR no cambia líneas de lógica en src/.${outside.length ? ` Sin medir: ${outside.slice(0, 5).join(', ')}.` : ''}`);
  const e = readMutationEvidence(cwd, id);
  if (!e) return no('Falta la evidencia de mutation, o no se puede leer (`harness mutation run`).');
  if (e.hash !== codeHash(cwd)) return no('El código cambió después de la medición: repite `harness mutation run`.');
  if (e.ranges.join() !== ranges.join()) return no('La medición es de otras líneas (¿otra base?): repite `harness mutation run`.');
  const score = scoreOf(e);
  const text = score === null ? 'Sin mutantes que medir' : `${score} % (${e.detected} de ${e.total} errores detectados)`;
  if (e.total + (e.excused?.length ?? 0) < MIN_MUTANTS) return yes(`${text}: solo informativo, con menos de ${MIN_MUTANTS} mutantes.`);
  if (score !== null && score >= MIN_SCORE) return yes(`${text}.`);
  const list = (Array.isArray(e.undetected) ? e.undetected : []).slice(0, 5).map((m) => `${m.file}:${m.line}`).join(', ');
  const low = `${text}, bajo el mínimo de ${MIN_SCORE} %.${list ? ` Sin detectar: ${list}.` : ''}`;
  const seen = calibrationCount(cwd, base);
  return seen < CALIBRATION ? yes(`${low} No bloquea: calibración (${seen} de ${CALIBRATION} PR ya integrados).`) : no(low);
}

/** Cuarentenas que el PR agrega o renueva: las que están en HEAD y no, iguales, en la base. */
function newQuarantines(cwd, base, files) {
  const from = (git(['merge-base', base, 'HEAD'], { cwd, allowFail: true }) ?? '').trim() || base;
  const at = (ref) => files.filter(isTestFile).flatMap((f) => marksOf(f, git(['show', `${ref}:${f}`], { cwd, allowFail: true }) ?? ''));
  const key = (m) => `${m.file}\0${m.name}\0${m.issue}\0${m.until}`;
  const known = new Set(at(from).map(key));
  return at('HEAD').filter((m) => !known.has(key(m)));
}

const capture = async (fn, argv, cwd, env) => {
  let out = '';
  const code = await fn(argv, { cwd, env, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { out += s; } } });
  return { code, out };
};
const json = (t) => { try { return JSON.parse(t); } catch { return null; } };

export async function evaluate(o, ctx) {
  const items = [];
  let human = false; let blocked = false; let wait = false;
  const add = (id, ok, detail, kind = 'blocked') => {
    items.push({ id, ok, detail });
    if (!ok) { if (kind === 'human') human = true; else if (kind === 'wait') wait = true; else blocked = true; }
  };
  const verdict = () => (human ? 'human' : blocked ? 'blocked' : wait ? 'wait' : 'merge');
  const pr = classifyPr(o['head-ref'], o['base-ref']);
  if (!pr.kind) {
    add('elegible', false, `${o['head-ref']} → ${o['base-ref']} no es un PR hijo → padre ni padre → develop; lo mergea una persona.`, 'human');
    return { decision: verdict(), items };
  }
  add('elegible', true, `${pr.kind === 'child' ? `hijo --${pr.part}` : 'padre'} del change ${pr.id}`);

  // Estado de GitHub
  const labels = (o.labels ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const blockers = labels.filter((l) => BLOCK_LABELS.includes(l));
  if (o.draft) add('borrador', false, 'El PR es un borrador.');
  if (blockers.length) add('labels', false, `Label de bloqueo: ${blockers.join(', ')}.`);
  if (o['changes-requested']) add('revision', false, 'Hay una revisión que pide cambios.');
  if (o.checks === 'red') add('checks', false, 'Hay checks fallidos.');
  else if (o.checks === 'pending') add('checks', false, 'Faltan checks por terminar.', 'wait');
  else add('checks', true, 'Checks en verde.');
  if (o.title !== undefined && !TITLE_RE.test(o.title)) add('titulo', false, 'El título del PR no es un Conventional Commit (p. ej. «feat(api): …»).');

  // Sin CI en los PR hijos, la prueba es la evidencia local; en el padre, la CI tiene que haber corrido de verdad
  // (un PR sin ningún check se vería «en verde»).
  let attested = [];
  let unverified = false;
  if (pr.kind === 'child') {
    const e = readEvidence(ctx.cwd, o['head-ref']);
    const fresh = e && e.hash === codeHash(ctx.cwd);
    if (fresh) attested = e.testcases; else unverified = true;
    add('evidencia', Boolean(fresh), fresh ? `Verificación local del ${e.at}.` : e ? 'El código cambió después de la verificación local: repite `harness evidence run`.' : 'Falta la verificación local (`harness evidence run`).');
  } else if (!o['ci-ran']) add('ci', false, 'La CI no ha corrido en este PR.', 'wait');

  const hubDir = o.hub ? resolve(ctx.cwd, o.hub) : ctx.cwd;
  const inHub = !o.hub;
  const changeDir = join(hubDir, 'openspec', 'changes', pr.id);
  if (!existsSync(join(changeDir, 'proposal.md'))) {
    add('intent', false, `No encuentro el change ${pr.id} en el hub (${changeDir}).`, 'human');
    return { decision: verdict(), items };
  }
  const iv = json((await capture(runIntent, ['verify', '--change', changeDir, '--json'], ctx.cwd, ctx.env)).out);
  add('intent', Boolean(iv?.ok), iv?.ok ? `Aprobado por ${iv.approved_by}.` : (iv?.reason ?? 'No pude verificar el intent.'), 'human');

  const proposal = readFileSync(join(changeDir, 'proposal.md'), 'utf8');
  const base = resolveBase({ cwd: ctx.cwd, base: `origin/${o['base-ref']}`, env: ctx.env });
  // Solo lo commiteado: lo que el workflow deje sin trackear (reportes, checkouts auxiliares) no es parte del PR.
  const files = (git(['diff', '--name-only', '--merge-base', base, 'HEAD'], { cwd: ctx.cwd, allowFail: true }) ?? '').split('\n').filter((f) => f && !isEvidence(f));

  // E2E local (solo donde la base lo exige): el padre necesita la evidencia; el hijo lo deja para el padre.
  const e2e = requires(ctx.cwd, base, 'e2e');
  if (e2e && pr.kind === 'parent') {
    const e = readE2eEvidence(ctx.cwd, pr.id);
    const { name } = repoInfo(ctx.cwd);
    const fresh = Boolean(e && name) && e.repos[name] === codeHash(ctx.cwd);
    const failing = fresh ? e.cases.filter((c) => c.status === 'failed').length : 0;
    const ok = fresh && !failing && e.cases.some((c) => c.status === 'passed');
    if (ok) attested = e.cases; else unverified = true;
    add('e2e', ok, !name ? 'Falta repo.name en .harness/client.yaml: sin él no se puede saber qué evidencia es de este repo.' : ok ? `E2E local del ${e.at}.` : failing ? `El E2E local tiene ${failing} caso(s) fallido(s).`
      : e ? 'El código cambió después del E2E local (o la evidencia no es de este repo): repite `harness e2e run`.' : 'Falta el E2E local (`harness e2e run`).');
  }

  const risks = infraReview(ctx.cwd, base);
  if (risks) add('infra', risks.length === 0, risks.length ? `Lo revisa una persona (workflows, proveedores o algo que corre en el plan): ${risks.slice(0, 8).join(', ')}.` : 'Solo cambios que plan-gate puede juzgar.', 'human');

  // Tier: el mayor entre el de la propuesta y el del diff (solo sube). Por defecto no bloquea (§32 S2): el intent
  // aprobado, el alcance, los checks y los escenarios ya cubren el riesgo. Con --max-tier se restringe el bot.
  const declared = /\*\*Tier:\*\*\s*(bajo|medio|alto)/i.exec(proposal)?.[1]?.toLowerCase() ?? 'alto';
  const tri = json((await capture(runTriage, ['--base', base, '--json'], ctx.cwd, ctx.env)).out);
  const tier = maxTier(declared, tri?.tier ?? 'alto');
  const maxAllowed = o['max-tier'] || 'alto';
  const tierOk = tierRank(tier) <= tierRank(maxAllowed);
  add('tier', tierOk, `Tier ${tier} (propuesta: ${declared}; diff: ${tri?.tier ?? 'desconocido'}); el bot mergea hasta tier ${maxAllowed}.${tierOk ? '' : ' Lo revisa una persona.'}`, 'human');

  if (pr.kind === 'parent' && requires(ctx.cwd, base, 'mutation')) {
    const m = judgeMutation(ctx.cwd, base, pr.id, tier);
    add('mutation', m.ok, m.detail);
  }

  // Alcance aprobado
  const repo = inHub ? {} : repoInfo(ctx.cwd);
  const rows = planRows(proposal, ticketKey(pr.id));
  const baseline = inHub ? [`openspec/changes/${pr.id}/**`] : ['.harness/locked-tests'];
  let scope = { patterns: [], rows: [] };
  if (!inHub) {
    scope = scopeFor({ ...pr, rows, repo: repo.name });
    if (!scope.patterns.length) add('alcance', false, 'El plan de hijos no declara rutas para este PR.', 'human');
  }
  const outside = files.filter((f) => !baseline.some((p) => inScope(f, p)) && !(!inHub && isTest(f)) && !scope.patterns.some((p) => inScope(f, p)));
  if (inHub || scope.patterns.length) add('alcance', outside.length === 0, outside.length ? `Fuera del alcance aprobado: ${outside.slice(0, 8).join(', ')}${outside.length > 8 ? '…' : ''}.` : `${files.length} archivo(s), todos dentro del plan de hijos.`, 'human');

  // test-integrity con los labels del PR (los pone una persona)
  const ti = json((await capture(runIntegrity, ['--base', base, '--json'], ctx.cwd, { ...ctx.env, CI: 'true', HARNESS_PR: '1', HARNESS_LABELS: labels.join(',') })).out);
  add('test-integrity', Boolean(ti?.ok), ti?.ok ? 'Sin tests debilitados.' : `Violaciones: ${(ti?.violations ?? [{ detail: 'no se pudo ejecutar' }]).map((v) => (v.rule ? `${v.rule} en ${v.path}` : v.detail)).slice(0, 4).join('; ')}`);

  const quarantined = newQuarantines(ctx.cwd, base, files);
  if (quarantined.length) add('cuarentena', false, `Desactiva pruebas inestables; lo aprueba una persona: ${quarantined.slice(0, 5).map((m) => `${m.file} «${m.name ?? '?'}» (${m.issue ?? 'sin ticket'}, hasta ${m.until ?? '?'})`).join('; ')}.`, 'human');

  // Escenarios del PR con test en verde (no aplica al repo de specs)
  if (!inHub) {
    const required = [...new Set(scope.rows.flatMap((r) => r.escenarios))];
    const noName = repo.name ? '' : ' Falta repo.name en .harness/client.yaml: sin él se exigen los escenarios de todos los repos del plan.';
    const reports = o.reports?.length ? findReports(ctx.cwd, o.reports) : [];
    // Lo que un hijo no puede probar todavía lo exige el PR padre: todo si es solo contrato; con e2e, lo que vive en e2e/.
    const contract = pr.kind === 'child' && onlyContract(ctx.cwd, base);
    const deferrable = (id) => contract || (e2e && pr.kind === 'child' && inE2eTests(ctx.cwd, id));
    if (repo.role === 'schema') add('escenarios', true, 'Repo de esquema: la evidencia es db-proof (checks en verde); los escenarios los prueban los repos de código.');
    else if (!required.length) add('escenarios', false, 'El plan de hijos no lista los escenarios de este PR.', 'human');
    // Sin evidencia vigente ya está bloqueado y se corrige solo: no lo conviertas en «requiere una persona».
    else if (!reports.length && unverified) add('escenarios', false, 'Sin casos que comprobar hasta que haya evidencia vigente.');
    else if (!reports.length && !attested.length && !required.every(deferrable)) add('escenarios', false, `Sin reportes JUnit: no se pudo comprobar que los escenarios tengan test.${noName}`, 'human');
    else {
      const cases = [...attested, ...reports.flatMap((f) => { try { return parseJUnit(readFileSync(f, 'utf8')); } catch { return []; } })];
      const cov = computeCoverage({ scenarios: required, testcases: cases });
      const deferred = cov.missing.filter(deferrable);
      const bad = [...cov.missing.filter((id) => !deferred.includes(id)), ...cov.failing];
      const later = deferred.length ? ` ${contract ? 'Solo contrato' : 'E2E'}, diferido al PR padre: ${deferred.join(', ')}.` : '';
      add('escenarios', bad.length === 0, `${bad.length ? `Sin test en verde: ${bad.join(', ')}.${noName}` : `${required.length - deferred.length} escenario(s) con test en verde.`}${later}`);
    }
  }
  return { decision: verdict(), items, tier, change: pr.id, kind: pr.kind };
}

const EXIT = { merge: 0, wait: 3, blocked: 1, human: 4 };

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, {
      'head-ref': { type: 'string' }, 'base-ref': { type: 'string' }, checks: { type: 'string' }, draft: { type: 'boolean' },
      'changes-requested': { type: 'boolean' }, labels: { type: 'string' }, 'ci-ran': { type: 'boolean' }, title: { type: 'string' }, hub: { type: 'string' }, reports: { type: 'string', multiple: true }, 'max-tier': { type: 'string' }, json: { type: 'boolean' },
    });
    if (o.help) { ctx.stdout.write(HELP); return 0; }
    if (!o['head-ref'] || !o['base-ref']) throw new UsageError('Faltan --head-ref y --base-ref.');
    if (!['green', 'red', 'pending'].includes(o.checks)) throw new UsageError('--checks debe ser green, red o pending.');
    if (o['max-tier'] && !TIERS.includes(o['max-tier'])) throw new UsageError('--max-tier debe ser bajo, medio o alto.');
    const r = await evaluate(o, ctx);
    if (o.json) writeJson(ctx.stdout, r);
    else {
      ctx.stdout.write(`${r.decision.toUpperCase()}\n${r.items.map((i) => `${i.ok ? '✔' : '✘'} ${i.id}: ${i.detail}`).join('\n')}\n`);
    }
    return EXIT[r.decision];
  } catch (e) {
    ctx.stderr.write(`harness merge-gate: ${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}
