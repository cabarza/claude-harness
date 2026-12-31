// Políticas de archivos compartidas por hooks y scripts (acuerdo §5, §11, §16–§19, §22, §28).
import { parseMark } from './test-source.mjs';

const norm = (p) => String(p ?? '').replace(/\\/g, '/');
const base = (p) => norm(p).split('/').pop();

/** Archivos con secretos: el agente no los lee ni escribe. Las plantillas de ejemplo sí. */
export function isSecretPath(p) {
  const n = norm(p);
  const b = base(n);
  if (/^\.env(\..+)?$/.test(b) && !/\.(example|sample|template|defaults|dist)$/.test(b)) return true;
  if (/(^|\/)secrets?\//.test(n)) return true;
  if (/\.(pem|key|p12|pfx|jks|keystore|ppk)$/i.test(b) && !/\.pub$/.test(b)) return true;
  if (/^id_(rsa|ed25519|ecdsa|dsa)$/.test(b)) return true;
  if (/(^|\/)\.aws\/credentials$/.test(n) || /(^|\/)\.docker\/config\.json$/.test(n)) return true;
  if (/^(credentials|service-account.*|client_secret.*)\.json$/i.test(b)) return true;
  if (/(^|\/)\.config\/gh\/hosts\.yml$/.test(n) || /(^|\/)\.git-credentials$/.test(n)) return true;
  return false;
}

/** Archivos que solo pueden mantener release-please, un workflow o una persona (§16, §18, §22). */
export function protectedFileReason(p) {
  const n = norm(p);
  const b = base(n);
  if (b === 'CHANGELOG.md') return 'CHANGELOG.md lo genera release-please; no se edita a mano.';
  if (b === '.release-please-manifest.json') return 'Las versiones las mantiene release-please.';
  if (/(^|\/)deploy\/envs\/[^/]+\.lock$/.test(n)) return 'Los *.lock de deploy los cambia el workflow de promoción; un humano lo mergea.';
  if (/(^|\/)releases\/[^/]+\.lock$/.test(n)) return 'El lock de un release lo escribe release-candidate.yml; una persona lo aprueba al mergear.';
  if (/(^|\/)\.github\/prod-approvers$/.test(n)) return 'La lista de aprobadores de prod la mantiene una persona.';
  if (/(^|\/)openspec\/changes\/(archive\/)?[^/]+\/approval\.json$/.test(n)) return 'approval.json lo escribe la CI cuando una persona aprueba el intent (`intent-approved`).';
  if (b === 'CODEOWNERS') return 'CODEOWNERS lo mantiene una persona.';
  if (/(^|\/)\.harness\/locked-tests$/.test(n)) return 'Los tests bloqueados se gestionan con `harness lock-tests` (solo el orquestador).';
  return null;
}

/** Cambios que requieren confirmación humana: pipelines e IaC (§11, §22). */
export function sensitiveEditReason(p) {
  const n = norm(p);
  if (/(^|\/)\.github\/(workflows|actions)\//.test(n)) return 'Edición de pipeline de CI (tier alto).';
  if (/(^|\/)infra\//.test(n) || /\.(tf|tofu|tfvars)$/.test(n)) return 'Edición de infraestructura (IaC).';
  if (/(^|\/)deploy\//.test(n)) return 'Edición de configuración de despliegue.';
  if (/(^|\/)\.harness\/(profile|client)\.ya?ml$/.test(n)) return 'Edición del perfil del cliente.';
  if (/(^|\/)(lefthook\.ya?ml|commitlint\.config\.[cm]?[jt]s|release-please-config\.json)$/.test(n)) return 'Edición de la configuración de estándares del repo.';
  return null;
}

export function isLiquibaseChangelog(p) {
  const n = norm(p);
  return /(^|\/)(db\/)?changelog\/(changes\/)?[^/]+\.(xml|ya?ml|json|sql)$/.test(n) || /(^|\/)db\/changelog\//.test(n) || /(^|\/)[^/]*changelog[^/]*\.(xml|ya?ml|json|sql)$/i.test(n) && !/CHANGELOG\.md$/.test(n);
}

const DESTRUCTIVE_DB = [
  /\bdrop(Table|Column|View|Index|Sequence|ForeignKeyConstraint|PrimaryKey|UniqueConstraint|NotNullConstraint|AllForeignKeyConstraints|Procedure)\b/,
  /\b(renameColumn|renameTable|modifyDataType|addNotNullConstraint|dropDefaultValue|delete)\b\s*[:>]/,
  /\b(dropAll)\b/i,
  /^\s*DROP\s+(TABLE|COLUMN|SCHEMA|DATABASE|INDEX|VIEW)\b/im,
  /\bALTER\s+TABLE\b[^;]*\b(DROP|ALTER\s+COLUMN[^;]*\bTYPE|RENAME)\b/i,
  /\bTRUNCATE\b/i,
  /\bDELETE\s+FROM\b(?![^;]*\bWHERE\b)/i,
  /\bUPDATE\s+\w+\s+SET\b(?![^;]*\bWHERE\b)/i,
];

export function destructiveDbOps(text) {
  return DESTRUCTIVE_DB.filter((re) => re.test(String(text ?? ''))).map((re) => re.source);
}

/** Archivos de test (unit, integración, E2E, Maestro). */
export function isTestFile(p) {
  const n = norm(p);
  const b = base(n);
  return /\.(test|spec|e2e|cy)\.[cm]?[jt]sx?$/.test(b)
    || /(^|\/)(__tests__|e2e|tests?|\.maestro)\//.test(n)
    || /Tests?\.(java|kt)$/.test(b)
    || /IT\.(java|kt)$/.test(b);
}

/** Archivos de configuración donde viven umbrales de cobertura/mutation. */
export function isThresholdConfig(p) {
  const b = base(p);
  return /^(jest|vitest|vite|playwright|stryker)\.config\.[cm]?[jt]s$/.test(b)
    || /^stryker\.conf\.(json|[cm]?js)$/.test(b)
    || /^\.?nycrc(\.json)?$/.test(b)
    || /^(\.c8rc|\.c8rc\.json)$/.test(b)
    || b === 'package.json' || b === 'pom.xml' || /^build\.gradle(\.kts)?$/.test(b)
    || /^\.harness\/thresholds\.json$/.test(norm(p)) || b === 'thresholds.json';
}

// Detección de debilitamiento de tests (acuerdo §19, test-integrity).
const FOCUS_RE = /\b(?:it|test|describe|context|suite)\.only\s*\(|\b(?:fit|fdescribe|fcontext)\s*\(|\btest\.describe\.only\s*\(/;
// `it.skip(`, `it.skip.each(`, `it.concurrent.skip(`…; un `.todo` y el skip condicional de Playwright se tratan aparte.
const SKIP_RE = /\b(?:it|test|describe|context|suite)(?:\.\w+)*\.(?:skip|fixme)(?:\.\w+)*\s*[(`<]|\b(?:xit|xdescribe|xcontext|xtest)(?:\.\w+)*\s*[(`<]|@Disabled\b|@Ignore\b/;
// test.skip(condición, 'motivo'): el primer argumento no es un nombre ni `true`.
const CONDITIONAL_RE = /\btest(?:\.describe)?\.(?:skip|fixme)\(\s*(?!["'`)]|true\b|$)/;
const TODO_RE = /\b(?:it|test)(?:\.\w+)*\.todo\b/;
const ISSUE_RE = /(#\d+|\b[A-Z][A-Z0-9]+-\d+\b|\bGH-\d+\b|issues\/\d+)/;
const THRESHOLD_KEY_RE = /["']?(branches|functions|lines|statements|threshold|thresholds?|high|low|break|minimum|coveredratio|mutationThreshold|minimumCoverage|perFile)["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)|<(minimum|coveredratio|mutationThreshold|coverageThreshold)>\s*(\d+(?:\.\d+)?)/gi;

export function focusViolations(addedLines) {
  return addedLines.filter((l) => FOCUS_RE.test(l));
}

/** ¿La línea desactiva una prueba siempre? Entonces necesita una cuarentena que venza; al resto le basta un ticket. */
export const needsQuarantine = (line) => SKIP_RE.test(line) && !CONDITIONAL_RE.test(line);

/** Líneas que desactivan pruebas sin cuarentena, o que las omiten (condicional, todo) sin ticket. */
export function skipViolations(addedLines) {
  return addedLines.filter((l) => {
    if (needsQuarantine(l)) return !parseMark(l);
    return (SKIP_RE.test(l) || TODO_RE.test(l)) && !ISSUE_RE.test(l.replace(/\bSC-[A-Z0-9-]+-\d+\b/g, ''));
  });
}

export function extractThresholds(text) {
  const map = {};
  for (const m of String(text ?? '').matchAll(THRESHOLD_KEY_RE)) {
    const key = (m[1] ?? m[3]).toLowerCase();
    const val = Number(m[2] ?? m[4]);
    (map[key] ??= []).push(val);
  }
  return map;
}

/** Devuelve descripciones de umbrales que bajaron entre `before` y `after`. */
export function loweredThresholds(before, after) {
  const a = extractThresholds(before);
  const b = extractThresholds(after);
  const out = [];
  for (const [key, oldVals] of Object.entries(a)) {
    const newVals = b[key];
    if (!newVals) { out.push(`${key} eliminado (antes ${oldVals.join(', ')})`); continue; }
    const oldMin = Math.min(...oldVals);
    const newMin = Math.min(...newVals);
    if (newMin < oldMin) out.push(`${key}: ${oldMin} → ${newMin}`);
  }
  return out;
}

/** Cambio del campo "version" de package.json. */
export function packageVersionChanged(before, after) {
  const re = /"version"\s*:\s*"([^"]*)"/;
  const a = String(before ?? '').match(re)?.[1];
  const b = String(after ?? '').match(re)?.[1];
  return a !== undefined && b !== undefined && a !== b ? `${a} → ${b}` : null;
}

export const DEFAULT_PROTECTED_BRANCHES = ['main', 'develop'];
