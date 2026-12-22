// Utilidades compartidas por los subcomandos del CLI `harness` (sin dependencias externas).
import { parseArgs } from 'node:util';
import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Error de uso: el subcomando debe terminar con exit 2. */
export class UsageError extends Error {}

/** Envuelve util.parseArgs en modo estricto y convierte sus errores en UsageError. */
export function parseCli(argv, options, { allowPositionals = false } = {}) {
  try {
    const r = parseArgs({ args: argv, options: { help: { type: 'boolean', short: 'h' }, ...options }, strict: true, allowPositionals });
    return allowPositionals ? { ...r.values, _: r.positionals } : r.values;
  } catch (err) {
    throw new UsageError(err.message);
  }
}

/** Escribe JSON indentado en el stream. */
export function writeJson(stream, data) {
  stream.write(`${JSON.stringify(data, null, 2)}\n`);
}

/** Normaliza separadores a `/`. */
export const toPosix = (p) => p.split(sep).join('/');

/**
 * Convierte un glob a RegExp anclada. Soporta `**`, `*`, `?` y `{a,b}`.
 * `**\/` coincide con cero o más directorios.
 */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end === -1) { re += '\\{'; continue; }
      re += `(?:${glob.slice(i + 1, end).split(',').map((s) => globToRegExp(s).source.slice(1, -1)).join('|')})`;
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export const matchGlob = (path, glob) => globToRegExp(glob).test(path);

/**
 * Recorre `dir` recursivamente y devuelve rutas (absolutas) de archivos.
 * `skipDir(name, relPath)` permite podar directorios.
 */
export function walk(dir, { skipDir = () => false } = {}) {
  const out = [];
  const visit = (d) => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = join(d, e.name);
      if (e.isDirectory()) {
        if (!skipDir(e.name, toPosix(relative(dir, full)))) visit(full);
      } else if (e.isFile()) out.push(full);
    }
  };
  try { if (statSync(dir).isFile()) return [dir]; } catch { return out; }
  visit(dir);
  return out.sort();
}
