// harness triage: tier de riesgo determinista (bajo|medio|alto) del diff contra la base (§4).
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { resolveBase, diffAgainst, changedFiles, parseDiff } from '../lib/git.mjs';
import { parseCli, UsageError, writeJson, matchGlob } from './_util.mjs';

export const TIERS = ['bajo', 'medio', 'alto'];
export const tierRank = (t) => TIERS.indexOf(t);
export const maxTier = (a, b) => (tierRank(a) >= tierRank(b) ? a : b);

const HELP = `Uso: harness triage [--base <ref>] [--json] [--label] [--fail-on alto|medio]

Calcula el tier de riesgo (bajo|medio|alto) del diff contra la base.
  --base <ref>     rama o commit base (default: resolución automática)
  --json           salida JSON
  --label          imprime solo "tier:<x>"
  --fail-on <t>    exit 1 si el tier es >= t (alto|medio)
`;

// ---------- Clasificación de rutas ----------
const any = (path, globs) => globs.some((g) => matchGlob(path, g));
const base = (path) => path.split('/').pop();

export const isDoc = (p) => /\.(md|mdx|rst|adoc|txt)$/i.test(p) || any(p, ['docs/**', '**/docs/**']);
export const isTest = (p) => /\.(test|spec|e2e-spec|e2e)\.[cm]?[jt]sx?$/.test(p)
  || any(p, ['**/__tests__/**', 'test/**', 'tests/**', '**/test/**', '**/tests/**', 'e2e/**', '**/e2e/**', '.maestro/**', '**/.maestro/**', '**/__snapshots__/**'])
  || /Tests?\.(java|kt)$/.test(p);
export const isStyle = (p) => /\.(css|scss|sass|less|styl)$/i.test(p);
const isLockfile = (p) => /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|npm-shrinkwrap\.json|gradle\.lockfile)$/.test(p);
const isOpenApi = (p) => any(p, ['**/openapi*.{yaml,yml,json}', '**/swagger*.{yaml,yml,json}']);
const isAsyncApi = (p) => any(p, ['**/asyncapi*']);
const isContract = (p) => any(p, ['contracts/**', '**/contracts/**', '**/platform-contracts/**', 'platform-contracts/**']) || p.includes('platform-contracts');
const isChangelog = (p) => !/\.mdx?$/i.test(p) && (any(p, ['db/changelog/**', '**/db/changelog/**', 'changelog/**', '**/changelog/changes/**']) || any(p, ['**/changelog*.{xml,yaml,yml,sql}']));
// `*auth*.ts` excluye "author*" para evitar falsos positivos.
const isAuthPath = (p) => (/\.ts$/.test(p) && /auth(?!or)/i.test(base(p)))
  || any(p, ['**/auth/**', '**/*SecurityConfig*', '**/*.guard.ts', '**/guards/**', '**/*.strategy.ts', '**/strategies/**',
    '**/*.interceptor.ts', '**/interceptors/**', '**/*Filter.java', '**/security/**']);
const isWorkflow = (p) => any(p, ['.github/workflows/**', '.github/actions/**', '.gitlab-ci.yml', 'azure-pipelines.yml', 'bitbucket-pipelines.yml']);
const isTaskfile = (p) => /^Taskfile[^/]*\.ya?ml$/.test(base(p));
const isInfra = (p) => any(p, ['infra/**', '**/infra/**', 'deploy/**', '**/deploy/**', '**/*.tf', '**/*.tofu', '**/*.tfvars']);
const isDockerfile = (p) => /^(Dockerfile|Containerfile)([.-].*)?$|\.Dockerfile$/.test(base(p));
const isCompose = (p) => /^(docker-)?compose[^/]*\.ya?ml$/.test(base(p));
const isMobileConfig = (p) => /^app\.(json|config\.[cm]?[jt]s|config\.json)$/.test(base(p));
const isNativeManifest = (p) => /^(AndroidManifest\.xml|Info\.plist)$/.test(base(p)) || /\.entitlements$/.test(p);

// ---------- Patrones de contenido ----------
const ANALYTICS_RE = /(^|\/|@)(segment|analytics-node|mixpanel|amplitude|posthog|sentry)([\/-]|$)|firebase\/analytics|@react-native-firebase\/analytics|^firebase$/i;
// Patrones de USO (imports, APIs, configuración), no simples menciones: reduce falsos positivos.
const IMPORT = (mod) => new RegExp(`(from\\s+|require\\(\\s*|import\\s+)['"](node:)?(${mod})(['"/])`);
const SECURITY_KEYWORDS = [
  ['crypto', new RegExp(`${IMPORT('crypto|crypto-js|@noble/[a-z-]+').source}|\\b(createCipheriv|createDecipheriv|createHash|createHmac|randomBytes|pgp_sym_encrypt|MessageDigest|Cipher\\.getInstance)\\b`)],
  ['bcrypt', new RegExp(`${IMPORT('bcrypt|bcryptjs|argon2').source}|\\b(bcrypt|argon2)\\.(hash|compare|verify)`)],
  ['jwt', new RegExp(`${IMPORT('jsonwebtoken|jose|@nestjs/jwt|passport-jwt').source}|\\b(JwtModule|JwtService|JwtStrategy|jwt\\.(sign|verify))\\b`)],
  ['secret', /process\.env\.[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|PRIVATE_KEY)|\b(secretOrKey|clientSecret|SecretsManager|getSecretValue)\b|\$\{\{\s*secrets\./],
  ['cors', /\benableCors\s*\(|\bcors\s*\(|@CrossOrigin\b|Access-Control-Allow-/],
  ['csp', /content-security-policy|contentSecurityPolicy/i],
  ['helmet', new RegExp(`${IMPORT('helmet').source}|\\bhelmet\\s*\\(`)],
];
const isComment = (l) => /^\s*(\/\/|#|\*|\/\*|<!--)/.test(l);
const LQ_DESTRUCTIVE = /\b(dropTable|dropColumn|renameColumn|renameTable|modifyDataType|addNotNullConstraint|dropIndex|dropForeignKeyConstraint|dropPrimaryKey|dropUniqueConstraint|dropView|dropSequence|dropDefaultValue)\b|<(delete)\b|^\s*-?\s*(delete)\s*:/;
const LQ_ADDITIVE = /\b(createTable|addColumn|createIndex|createSequence|createView|addForeignKeyConstraint|addUniqueConstraint|insert)\b|\bCREATE\s+(TABLE|(UNIQUE\s+)?INDEX|SEQUENCE|VIEW)\b|\bADD\s+COLUMN\b/i;

/** Detecta sentencias SQL destructivas en un bloque de texto. */
export function destructiveSql(text) {
  const found = [];
  const clean = text.replace(/--[^\n]*/g, '');
  for (const raw of clean.split(';')) {
    const st = raw.replace(/\s+/g, ' ').trim();
    if (!st) continue;
    if (/\bDROP\s+(TABLE|COLUMN|INDEX|SCHEMA|VIEW|SEQUENCE|CONSTRAINT|DATABASE|TYPE)\b/i.test(st)) found.push('DROP');
    else if (/\bALTER\b.*\b(TYPE|RENAME)\b/i.test(st)) found.push('ALTER ... TYPE/RENAME');
    else if (/\bTRUNCATE\b/i.test(st)) found.push('TRUNCATE');
    else if (/\bDELETE\s+FROM\b/i.test(st) && !/\bWHERE\b/i.test(st)) found.push('DELETE sin WHERE');
    else if (/^UPDATE\s+\S+\s+SET\b/i.test(st) && !/\bWHERE\b/i.test(st)) found.push('UPDATE sin WHERE');
    else if (/\bSET\s+NOT\s+NULL\b/i.test(st)) found.push('SET NOT NULL');
  }
  return [...new Set(found)];
}

const VERSION_RE = /^\s*(?:[\^~]|[<>]=?|=)?\s*v?(\d+)(?:\.|$|\s)|^(workspace|npm|catalog|github|git\+?|file|link):|^\*$|^latest$/;
const NON_DEP_KEYS = new Set(['version', 'node', 'packageManager', 'pnpm', 'npm', 'yarn']);

/** Extrae {nombre: versión} de líneas JSON tipo `"pkg": "^1.2.3"`. */
export function depLines(lines) {
  const deps = {};
  for (const l of lines) {
    const m = l.match(/^\s*"([^"]+)"\s*:\s*"([^"]*)"\s*,?\s*$/);
    if (!m || NON_DEP_KEYS.has(m[1]) || !VERSION_RE.test(m[2])) continue;
    deps[m[1]] = m[2];
  }
  return deps;
}
const majorOf = (v) => { const m = String(v).match(/(\d+)/); return m ? Number(m[1]) : null; };

/**
 * Clasifica un cambio. Entrada: { files: [{status, path}], diff: {[path]: {added: string[], removed: string[]}} }.
 * Devuelve { tier, signals: [{id, tier, path, detail}] }.
 */
export function classify({ files = [], diff = {} } = {}) {
  const signals = [];
  const add = (id, tier, path, detail) => signals.push({ id, tier, path, detail });

  for (const { status = 'M', path } of files) {
    const added = diff[path]?.added ?? [];
    const removed = diff[path]?.removed ?? [];
    const addedText = added.join('\n');

    // Bajo: docs, tests, estilos. No se analiza su contenido.
    if (isDoc(path)) { add('docs', 'bajo', path, 'documentación'); continue; }
    // Los seeds de E2E de Liquibase (changelog/seeds/e2e/) son changelogs, no tests.
    if (isTest(path) && !isChangelog(path)) { add('tests', 'bajo', path, 'pruebas'); continue; }
    if (isStyle(path)) { add('estilos', 'bajo', path, 'estilos'); continue; }
    if (isLockfile(path)) { add('lockfile', 'bajo', path, 'lockfile (se evalúa el manifiesto)'); continue; }

    // --- Contratos (OpenAPI / AsyncAPI) ---
    if (isOpenApi(path) || isAsyncApi(path)) {
      add('contrato-api', 'medio', path, isOpenApi(path) ? 'cambio en OpenAPI' : 'cambio en AsyncAPI');
      if (status === 'D') add('contrato-eliminado', 'alto', path, 'contrato eliminado');
      if (added.some((l) => /^\s*-?\s*["']?security["']?\s*:\s*\[\s*\]/.test(l))) add('openapi-security-vacia', 'alto', path, '`security: []` añadido');
      if (removed.some((l) => /\bsecurity["']?\s*:|\bscopes["']?\s*:/.test(l))) add('openapi-security-modificada', 'alto', path, 'líneas de security/scopes eliminadas o cambiadas');
      const scopeLine = /^\s*-\s*[\w-]+\s*:\s*\[.*\]\s*$/;
      if (removed.some((l) => scopeLine.test(l)) && added.some((l) => scopeLine.test(l))) add('openapi-scopes', 'alto', path, 'scopes/roles de un requisito de seguridad modificados');
    } else if (isContract(path)) {
      add('contratos', 'medio', path, 'toca platform-contracts/contracts');
    }

    // --- Clasificación de datos ---
    if (added.some((l) => /x-data-classification["']?\s*[:=]\s*["']?(personal|sensitive)/i.test(l))) {
      add('dato-personal', 'alto', path, 'campo personal/sensitive añadido');
    }

    // --- Liquibase ---
    if (isChangelog(path)) {
      const destructive = added.filter((l) => LQ_DESTRUCTIVE.test(l)).map((l) => l.match(LQ_DESTRUCTIVE).slice(1).find(Boolean));
      const sql = destructiveSql(addedText);
      if (destructive.length || sql.length) {
        add('liquibase-destructivo', 'alto', path, `cambio destructivo: ${[...new Set([...destructive, ...sql])].join(', ')}`);
        if (/\.(xml|ya?ml)$/i.test(path) && destructive.length && !/rollback/i.test(addedText)) {
          add('liquibase-sin-rollback', 'alto', path, 'changeSet destructivo sin rollback');
        }
      }
      // SQL formateado (convención del harness: changelog/changes|seeds/**/*.sql). Liquibase no infiere el rollback de SQL.
      if (/\.sql$/i.test(path) && /(^|\/)changelog\/(changes|seeds)\//.test(path)) {
        const first = added.find((l) => l.trim() !== '')?.trim();
        if (status === 'A' && first !== '--liquibase formatted sql') {
          add('liquibase-sql-sin-formato', 'alto', path, 'archivo .sql sin "--liquibase formatted sql": Liquibase lo aplica como un único changeset sin rollback');
        }
        const sets = addedText.split(/^\s*--changeset\b/m).slice(1);
        if (sets.some((b) => !/^\s*--rollback\s+\S/m.test(b))) add('liquibase-sin-rollback', 'alto', path, 'changeset SQL sin --rollback');
      }
      if (/\baddColumn\b/.test(addedText) && /nullable["']?\s*[:=]\s*["']?false/i.test(addedText) && !/defaultValue/i.test(addedText)) {
        add('liquibase-not-null', 'alto', path, 'addColumn NOT NULL sin defaultValue');
      }
      if (status === 'D' || removed.some((l) => l.trim() !== '')) {
        add('liquibase-modificado', 'alto', path, status === 'D' ? 'changelog eliminado' : 'changeSet existente modificado');
      }
      if (added.some((l) => LQ_ADDITIVE.test(l))) add('liquibase-aditivo', 'medio', path, 'changelog aditivo');
      else if (!destructive.length && !sql.length && added.length) add('liquibase-cambio', 'medio', path, 'changelog modificado');
    }

    // --- Auth ---
    if (isAuthPath(path)) add('auth', 'alto', path, 'código de auth/authz');

    // --- Pipelines, IaC, deploy ---
    if (isWorkflow(path)) {
      add('pipeline', 'alto', path, 'cambio en pipeline de CI');
      const uses = added.filter((l) => /^\s*-?\s*uses\s*:\s*\S/.test(l));
      if (uses.length) add('ci-action-nueva', 'medio', path, `action añadida: ${uses.map((l) => l.split(/uses\s*:\s*/)[1].trim()).join(', ')}`);
    }
    if (isTaskfile(path) && [...added, ...removed].some((l) => /\bci:[\w-]/.test(l))) add('pipeline-taskfile', 'alto', path, 'tareas ci:* del Taskfile');
    if (isInfra(path)) add('infra', 'alto', path, 'IaC / deploy');
    if (isDockerfile(path)) {
      const froms = added.filter((l) => /^\s*FROM\s+\S/i.test(l));
      if (froms.length) add('ci-imagen-nueva', 'medio', path, `imagen base: ${froms.map((l) => l.trim().split(/\s+/)[1]).join(', ')}`);
    }
    if (isCompose(path) && added.some((l) => /^\s*image\s*:/.test(l))) add('ci-imagen-nueva', 'medio', path, 'imagen nueva en compose');

    // --- Móvil: permisos y deep links ---
    if (isMobileConfig(path)) {
      if (added.some((l) => /permissions|infoPlist|UIBackgroundModes|NS\w+UsageDescription/.test(l))) add('movil-permisos', 'alto', path, 'permisos móviles');
      if (added.some((l) => /["']?(scheme|intentFilters|associatedDomains)["']?\s*:/.test(l))) add('movil-deep-links', 'alto', path, 'deep links');
    }
    if (isNativeManifest(path)) add('movil-manifiesto', 'alto', path, 'manifiesto nativo (permisos/deep links)');

    // --- Dependencias ---
    if (base(path) === 'package.json') {
      const now = depLines(added);
      const before = depLines(removed);
      for (const [name, version] of Object.entries(now)) {
        if (ANALYTICS_RE.test(name)) add('tercero-datos', 'alto', path, `SDK de terceros que recibe datos: ${name}`);
        if (!(name in before)) add('dependencia-nueva', 'medio', path, `dependencia nueva: ${name}@${version}`);
        else if (majorOf(before[name]) !== majorOf(version)) add('dependencia-major', 'medio', path, `cambio de major: ${name} ${before[name]} → ${version}`);
      }
    }
    if (base(path) === 'pom.xml' && added.some((l) => /<(artifactId|version)>/.test(l))) add('dependencia-maven', 'medio', path, 'dependencia o versión en pom.xml');
    if (/^build\.gradle(\.kts)?$/.test(base(path)) && added.some((l) => /\b(implementation|api|compileOnly|runtimeOnly|classpath|annotationProcessor|kapt)\b\s*\(?\s*["']/.test(l))) {
      add('dependencia-gradle', 'medio', path, 'dependencia en build.gradle');
    }

    // --- Contenido sensible en código (no docs/tests) ---
    for (const [id, re] of SECURITY_KEYWORDS) {
      if (added.some((l) => !isComment(l) && re.test(l))) add(`seguridad-${id}`, 'alto', path, `uso de ${id} en línea añadida`);
    }
    const importsAnalytics = added.some((l) => /\bfrom\s+['"]|\brequire\(\s*['"]|\bimport\s+['"]/.test(l)
      && ANALYTICS_RE.test((l.match(/['"]([^'"]+)['"]/) ?? [])[1] ?? ''));
    if (importsAnalytics) add('tercero-datos', 'alto', path, 'import de SDK de analytics/telemetría');
    if (added.some((l) => !isComment(l) && /(fetch|axios|got|request|post|http\w*)\b[^\n]*webhook|webhook_?url|WEBHOOK_URL/i.test(l))) add('webhook', 'alto', path, 'posible webhook saliente');
  }

  let tier = 'bajo';
  for (const s of signals) tier = maxTier(tier, s.tier);
  // Orden: tier desc, luego ruta.
  signals.sort((a, b) => tierRank(b.tier) - tierRank(a.tier) || a.path.localeCompare(b.path) || a.id.localeCompare(b.id));
  return { tier, signals };
}

/** Lee el contenido de archivos nuevos sin trackear (no aparecen en git diff). */
function fillUntracked({ cwd, files, diff }) {
  for (const f of files) {
    if (f.status !== 'A' || diff[f.path]) continue;
    try {
      const full = join(cwd, f.path);
      if (statSync(full).size > 1024 * 1024) continue;
      diff[f.path] = { added: readFileSync(full, 'utf8').split('\n'), removed: [] };
    } catch { /* ignorar */ }
  }
  return diff;
}

export async function run(argv, ctx) {
  const { cwd, stdout, stderr, env } = ctx;
  let opts;
  try {
    opts = parseCli(argv, { base: { type: 'string' }, json: { type: 'boolean' }, label: { type: 'boolean' }, 'fail-on': { type: 'string' } });
    if (opts['fail-on'] && !['alto', 'medio'].includes(opts['fail-on'])) throw new UsageError(`--fail-on debe ser alto o medio (recibido: ${opts['fail-on']})`);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    stderr.write(`triage: ${err.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) { stdout.write(HELP); return 0; }

  const baseRef = resolveBase({ cwd, base: opts.base, env });
  const files = changedFiles({ cwd, base: baseRef });
  const diff = fillUntracked({ cwd, files, diff: parseDiff(diffAgainst({ cwd, base: baseRef })) });
  const result = classify({ files, diff });
  const failed = opts['fail-on'] ? tierRank(result.tier) >= tierRank(opts['fail-on']) : false;

  if (opts.json) writeJson(stdout, { base: baseRef, files: files.length, ...result, failOn: opts['fail-on'] ?? null, failed });
  else if (opts.label) stdout.write(`tier:${result.tier}\n`);
  else {
    stdout.write(`Tier: ${result.tier} (base ${baseRef}, ${files.length} archivo(s))\n`);
    const shown = result.signals.filter((s) => s.tier !== 'bajo');
    if (shown.length) {
      stdout.write('Señales:\n');
      for (const s of shown) stdout.write(`  [${s.tier}] ${s.id}  ${s.path} — ${s.detail}\n`);
    } else if (files.length) stdout.write('Sin señales de riesgo medio o alto.\n');
    else stdout.write('Sin cambios respecto a la base.\n');
  }
  if (failed) stderr.write(`triage: tier ${result.tier} >= umbral ${opts['fail-on']}\n`);
  return failed ? 1 : 0;
}
