// Valida los changesets de Liquibase: solo SQL con formato Liquibase ("formatted sql").
// Un .sql sin la cabecera se ejecutaría como UN changeset sin rollback, por eso es bloqueante.
// Uso: node scripts/check-changesets.mjs [raíz-del-repo]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HEADER = '--liquibase formatted sql';
const ID = /^@@TICKET_KEY@@-\d+-\d{2}-[a-z0-9]+(-[a-z0-9]+)*$/;
const FILE = /^\d{4}-[a-z0-9]+(-[a-z0-9]+)*\.sql$/;
const CLASS = /^(public|internal|personal|sensitive): \S/;
const DIRS = [
  { dir: 'changelog/changes', seeds: false },
  { dir: 'changelog/seeds/e2e', seeds: true },
];

function walk(dir) {
  let out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    out = statSync(p).isDirectory() ? out.concat(walk(p)) : out.concat(p);
  }
  return out;
}

function parseChangesets(lines) {
  const sets = [];
  lines.forEach((text, i) => {
    const m = text.match(/^--changeset\s+([^:\s]+):(\S+)(.*)$/);
    if (m) sets.push({ line: i + 1, author: m[1], id: m[2], attrs: m[3], body: [] });
    else if (sets.length) sets[sets.length - 1].body.push(text);
  });
  return sets;
}

export function checkTree(root) {
  const errors = [];
  const seen = new Map();
  for (const { dir, seeds } of DIRS) {
    let files = [];
    try { files = walk(join(root, dir)); } catch { continue; }
    for (const abs of files) {
      const rel = relative(root, abs);
      const err = (line, msg) => errors.push(`${rel}${line ? `:${line}` : ''}: ${msg}`);
      const base = rel.split('/').pop();
      if (base === '.gitkeep') continue;
      if (!base.endsWith('.sql')) { err(0, 'solo se admiten archivos .sql (nada de XML, YAML ni JSON)'); continue; }
      if (!FILE.test(base)) err(0, 'el nombre debe ser NNNN-<slug>.sql (minúsculas y guiones)');
      const lines = readFileSync(abs, 'utf8').split(/\r?\n/);
      if ((lines.find((l) => l.trim() !== '') ?? '').trim() !== HEADER) err(1, `la primera línea debe ser "${HEADER}"`);
      const sets = parseChangesets(lines);
      if (!sets.length) err(0, 'no tiene ningún "--changeset autor:id"');
      for (const cs of sets) {
        const body = cs.body.join('\n');
        const sql = cs.body.filter((l) => !l.trim().startsWith('--')).join('\n');
        if (!ID.test(cs.id)) err(cs.line, `id "${cs.id}": use @@TICKET_KEY@@-<n>-<nn>-<verbo-objeto>`);
        if (seen.has(cs.id)) err(cs.line, `id "${cs.id}" repetido (también en ${seen.get(cs.id)})`);
        seen.set(cs.id, rel);
        if (!/^--rollback\s+\S/m.test(body)) err(cs.line, `changeset ${cs.id} sin "--rollback" (obligatorio)`);
        const ctx = cs.attrs.match(/context:("[^"]*"|\S+)/)?.[1];
        if (seeds && ctx !== 'e2e') err(cs.line, `changeset ${cs.id}: los seeds de E2E llevan context:e2e`);
        if (/\b(insert\s+into|copy\s)/i.test(sql) && !ctx) err(cs.line, `changeset ${cs.id}: todo INSERT/COPY lleva context`);
        const conc = (sql.match(/create\s+(unique\s+)?index\s+concurrently/gi) ?? []).length;
        if (conc > 1) err(cs.line, `changeset ${cs.id}: un solo CREATE INDEX CONCURRENTLY por changeset`);
        if (conc && !/runInTransaction:false/.test(cs.attrs)) err(cs.line, `changeset ${cs.id}: CONCURRENTLY exige runInTransaction:false`);
        const comments = [...sql.matchAll(/comment\s+on\s+column\s+\S+\s+is\s+'((?:[^']|'')*)'/gi)];
        if (/\b(create\s+table|add\s+column)\b/i.test(sql) && !comments.length) err(cs.line, `changeset ${cs.id}: columnas nuevas sin COMMENT ON COLUMN '<clase>: …'`);
        for (const c of comments) if (!CLASS.test(c[1])) err(cs.line, `changeset ${cs.id}: el comentario "${c[1]}" debe empezar con public|internal|personal|sensitive`);
      }
    }
  }
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = checkTree(process.argv[2] ?? '.');
  if (errors.length) { console.error(errors.join('\n')); console.error(`\n${errors.length} problema(s) en los changesets.`); process.exit(1); }
  console.log('Changesets OK');
}
