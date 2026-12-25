// Comprueba que cada página del build web cargue /config.js antes que la app. Uso: check-config-js.mjs <dist>
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = process.argv[2] ?? 'dist';
const pages = readdirSync(dist, { recursive: true }).map(String).filter((f) => f.endsWith('.html'));
const bad = pages.filter((f) => {
  const html = readFileSync(join(dist, f), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const first = /<script\b[^>]*\bsrc=[^>]*>/i.exec(html)?.[0] ?? '';
  return !/\bsrc=["']\/config\.js["']/.test(first) || /\b(defer|async|type=["']module["'])/i.test(first);
});
if (!pages.length || bad.length) {
  console.error(`${pages.length ? `No cargan /config.js antes que la app: ${bad.join(', ')}` : `No hay páginas en ${dist} que carguen config.js`}.
Agrega <script src="/config.js"></script> (sin defer ni async) al <head>: en app/+html.tsx con salida estática, o en
public/index.html con salida single.`);
  process.exit(1);
}
