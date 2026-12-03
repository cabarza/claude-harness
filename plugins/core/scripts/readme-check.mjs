// harness readme-check: valida el README.md estándar (§16).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseCli, UsageError, writeJson } from './_util.mjs';

const HELP = `Uso: harness readme-check [--file <ruta>] [--json]

Valida que el README tenga un único H1 y las secciones "##" obligatorias:
`;

/** Secciones obligatorias: [nombre canónico, ...alias]. Comparación sin tildes ni mayúsculas. */
export const REQUIRED_SECTIONS = [
  ['Propósito', 'Purpose'],
  ['Arquitectura', 'Stack', 'Architecture'],
  ['Requisitos', 'Requirements', 'Prerequisites'],
  ['Inicio rápido', 'Quick start', 'Quickstart', 'Getting started'],
  ['Comandos', 'Commands', 'Tasks'],
  ['Variables de entorno', 'Environment variables', 'Configuration', 'Configuración'],
  ['Pruebas', 'Testing', 'Tests'],
  ['Despliegue', 'Deployment'],
  ['Versionado', 'Versioning', 'Releases'],
  ['Contribución', 'Contributing'],
  ['Licencia', 'License'],
];

const SECRET_PATTERNS = [
  ['clave de acceso AWS', /AKIA[0-9A-Z]{16}/],
  ['clave privada o certificado', /-----BEGIN/],
  ['contraseña', /password\s*[=:]\s*["']?[^\s"'<>{}$]+/i],
  ['token de GitHub', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['token de Slack', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
];

/** Normaliza: minúsculas, sin tildes, sin numeración ni puntuación final. */
export const normalize = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[`*_[\]()]/g, '').replace(/^[\s\d.)-]+/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Extrae encabezados ATX fuera de bloques de código: [{level, text, line}]. */
export function headings(markdown) {
  const out = [];
  let fence = null;
  markdown.split(/\r?\n/).forEach((line, i) => {
    const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return;
    }
    if (fence) return;
    const m = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (m) out.push({ level: m[1].length, text: m[2], line: i + 1 });
  });
  return out;
}

/** Valida el markdown. Devuelve { ok, missing[], errors[], warnings[] }. */
export function checkReadme(markdown) {
  const hs = headings(markdown);
  const h2 = hs.filter((h) => h.level === 2).map((h) => ` ${normalize(h.text)} `);
  const missing = REQUIRED_SECTIONS
    .filter((aliases) => !aliases.some((a) => h2.some((t) => t.includes(` ${normalize(a)} `))))
    .map((aliases) => aliases[0]);

  const errors = [];
  const h1 = hs.filter((h) => h.level === 1);
  if (h1.length === 0) errors.push('Falta el título "# <nombre>" (H1).');
  else if (h1.length > 1) errors.push(`Debe haber un único H1; hay ${h1.length} (líneas ${h1.map((h) => h.line).join(', ')}).`);

  const warnings = [];
  for (const [label, re] of SECRET_PATTERNS) {
    if (re.test(markdown)) warnings.push(`Posible secreto en el README (${label}). Documenta solo nombres de variables.`);
  }
  return { ok: missing.length === 0 && errors.length === 0, missing, errors, warnings };
}

export async function run(argv, ctx) {
  const { cwd, stdout, stderr } = ctx;
  let opts;
  try {
    opts = parseCli(argv, { file: { type: 'string' }, json: { type: 'boolean' } });
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    stderr.write(`readme-check: ${err.message}\n\n${help()}`);
    return 2;
  }
  if (opts.help) { stdout.write(help()); return 0; }

  const file = resolve(cwd, opts.file ?? 'README.md');
  let markdown;
  try { markdown = readFileSync(file, 'utf8'); } catch {
    if (opts.json) writeJson(stdout, { ok: false, file, missing: [], errors: [`No existe ${file}`], warnings: [] });
    else stderr.write(`readme-check: no existe ${file}\n`);
    return 1;
  }
  const result = checkReadme(markdown);
  if (opts.json) writeJson(stdout, { file, ...result });
  else {
    stdout.write(`${result.ok ? 'OK' : 'ERROR'}: ${opts.file ?? 'README.md'}\n`);
    for (const e of result.errors) stdout.write(`  ✗ ${e}\n`);
    for (const m of result.missing) stdout.write(`  ✗ Falta la sección "## ${m}"\n`);
    for (const w of result.warnings) stdout.write(`  ! ${w}\n`);
  }
  return result.ok ? 0 : 1;
}

function help() {
  return `${HELP}${REQUIRED_SECTIONS.map((a) => `  ## ${a.join(' | ')}`).join('\n')}\n(Ownership es opcional.) Avisa si detecta posibles secretos.\n  --file <ruta>   README a validar (default: README.md)\n  --json          salida JSON\n`;
}
