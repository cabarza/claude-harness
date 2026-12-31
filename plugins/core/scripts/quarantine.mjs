// harness quarantine: desactiva una prueba inestable con ticket y fecha de vencimiento (acuerdo §19).
// Es el último recurso: primero `harness flaky check` y el arreglo. Siempre la aprueba una persona en el PR.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { git } from '../lib/git.mjs';
import { isTestFile } from '../lib/policy.mjs';
import { addDays, addMark, dayOf, daysBetween, limitFor, marksOf, problems, removeMark, scan, testFiles, MAX_DAYS, MAX_SHARE, MAX_TESTS } from '../lib/quarantine.mjs';
import { findTests, ISSUE_RE } from '../lib/test-source.mjs';
import { extractScenarios, mentions } from './spec-coverage.mjs';
import { parseCli, toPosix, UsageError } from './_util.mjs';

const HELP = `Uso: harness quarantine <add|remove|list|check> [opciones]

  add      desactiva la prueba y deja en su línea la marca \`// @quarantine <ticket> <fecha>\`; vence en ${MAX_DAYS} días
  remove   reactiva la prueba. Para renovar: remove y después add
  list     cuarentenas del repo y días que les quedan
  check    falla si alguna venció, no es válida o hay más que el máximo (lo mismo controla test-integrity)

  --file <ruta>      archivo de la prueba (add, remove)
  --name <texto>     nombre de la prueba, o una parte que calce con una sola (add, remove)
  --issue <ticket>   ticket donde se arregla (add)

Máximo a la vez: ${MAX_TESTS} pruebas o el ${MAX_SHARE * 100} % del total, lo que sea menor (al menos 1).
Un PR que agrega o renueva una cuarentena lo aprueba una persona.
`;

function change(cmd, o, root, ctx, today) {
  const abs = resolve(ctx.cwd, o.file);
  const file = toPosix(relative(root, abs));
  if (!existsSync(abs)) throw new Error(`no existe ${o.file}.`);
  if (!isTestFile(file) || !/\.[cm]?[jt]sx?$/.test(file)) throw new Error(`${file} no es un archivo de pruebas JS o TS.`);
  const before = readFileSync(abs, 'utf8');
  if (cmd === 'remove') {
    writeFileSync(abs, removeMark(before, o));
    ctx.stdout.write(`Prueba reactivada en ${file}. Comprueba que ya es estable con \`harness flaky check\` y pon el resultado en el PR.\n`);
    return 0;
  }
  const until = addDays(today, MAX_DAYS);
  const after = addMark(before, { name: o.name, issue: o.issue, until });
  writeFileSync(abs, after);
  const s = scan(root);
  const limit = limitFor(s.total);
  if (s.marks.length > limit) {
    writeFileSync(abs, before);
    throw new Error(`ya hay ${s.marks.length - 1} prueba(s) en cuarentena y el máximo es ${limit}. Arregla una antes de sumar otra.`);
  }
  const old = new Set(marksOf(file, before).map((m) => m.name));
  const mark = marksOf(file, after).find((m) => !old.has(m.name));
  ctx.stdout.write(`${file}:${mark.line} en cuarentena hasta el ${until} (${o.issue}).\n`);
  const off = new Set(s.marks.map((m) => `${m.file}:${m.line}`));
  const active = testFiles(root).flatMap((f) => findTests(f.text).filter((t) => t.name && !off.has(`${f.file}:${t.line}`)).map((t) => t.name));
  const uncovered = extractScenarios(mark.name).filter((id) => !active.some((n) => mentions(n, id)));
  if (uncovered.length) ctx.stdout.write(`Quedan sin cubrir: ${uncovered.join(', ')}.\n`);
  ctx.stdout.write('El PR lo aprueba una persona: incluye la evidencia de `harness flaky check` y por qué no hay arreglo todavía.\n');
  return 0;
}

export async function run(argv, ctx) {
  try {
    const o = parseCli(argv, { file: { type: 'string' }, name: { type: 'string' }, issue: { type: 'string' } }, { allowPositionals: true });
    if (o.help) { ctx.stdout.write(HELP); return 0; }
    const [cmd, ...rest] = o._;
    if (!['add', 'remove', 'list', 'check'].includes(cmd) || rest.length) throw new UsageError('Indica add, remove, list o check.');
    const root = (git(['rev-parse', '--show-toplevel'], { cwd: ctx.cwd, allowFail: true }) ?? '').trim();
    if (!root) throw new UsageError('no es un repositorio git.');
    const today = dayOf(ctx.now ?? new Date());
    if (cmd === 'add' || cmd === 'remove') {
      if (!o.file || !o.name) throw new UsageError('Faltan --file y --name.');
      if (cmd === 'add' && !ISSUE_RE.test(o.issue ?? '')) throw new UsageError('Falta --issue <ticket> (p. ej. PROJ-77 o #77): toda cuarentena tiene un ticket donde se arregla.');
      return change(cmd, o, root, ctx, today);
    }
    const s = scan(root);
    if (cmd === 'list') {
      if (!s.marks.length) { ctx.stdout.write('No hay pruebas en cuarentena.\n'); return 0; }
      for (const m of s.marks) {
        const left = m.until ? daysBetween(today, m.until) : null;
        const when = left === null ? 'sin fecha' : left < 0 ? `venció hace ${-left} días` : `quedan ${left} días`;
        ctx.stdout.write(`${m.file}:${m.line}  ${m.name ?? '(marca fuera de una prueba)'}  ${m.issue ?? 'sin ticket'}  ${m.until ?? ''}  ${when}\n`);
      }
      ctx.stdout.write(`${s.marks.length} de ${limitFor(s.total)} posibles.\n`);
      return 0;
    }
    const bad = problems({ ...s, today });
    if (!bad.length) { ctx.stdout.write(`quarantine: OK (${s.marks.length} en cuarentena)\n`); return 0; }
    for (const p of bad) ctx.stdout.write(`  - [${p.rule}] ${p.path}:${p.detail.replace(/^línea /, '')}\n`);
    return 1;
  } catch (e) {
    ctx.stderr.write(`harness quarantine: ${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}
