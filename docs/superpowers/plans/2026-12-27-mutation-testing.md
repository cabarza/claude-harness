# Mutation testing local Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que cada PR padre → `develop` de tier medio o alto demuestre que sus pruebas detectan errores, con evidencia local que exige el merge bot.

**Architecture:** `lib/mutation.mjs` (puro) calcula líneas de lógica cambiadas y puntaje; `scripts/mutation.mjs` corre `task mutation` del repo y escribe la evidencia; `merge-gate` la juzga. La plantilla `nest` trae la tarea, que levanta una sola base, MinIO y Mailpit por corrida.

**Tech Stack:** Node ≥ 22.23.4, ESM sin dependencias, `node --test`; en el repo de código, Stryker 10.2.0, Jest y Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-27-mutation-testing-design.md`

## Global Constraints

- Harness sin dependencias externas. Código, mensajes y ayuda en español.
- Repo público: fixtures con `acme-*`, `tienda-*` y `PROJ`/`TND`, sin nombres ni datos del piloto.
- Umbral 60 %, 5 evidencias de calibración, mínimo 10 mutantes, límite de 30 min. Son constantes del harness.
- Nunca se toma una muestra ni se recorta la medición.
- Un dato que no se puede leer nunca mejora un resultado.
- `@stryker-mutator/core` y `@stryker-mutator/jest-runner` fijados en `10.2.0` exacto.
- La evidencia no guarda código fuente ni el texto del reemplazo.
- No mergear, publicar tags ni hacer push sin que la persona lo pida. Commits convencionales con la atribución de la sesión.
- Verificación: `npm test` y `npm run validate`.

## Review Focus

1. Stryker termina en 0 pero deja un reporte de una corrida anterior, vacío o cortado: no hay evidencia (tarea 2).
2. Se excluyen mutantes por configuración o por comentario sin motivo: el puntaje baja, no sube (tarea 1).
3. La evidencia se midió con otras líneas (otra base): el gate la rechaza aunque la huella coincida (tarea 3).
4. Ctrl-C o límite de tiempo: no quedan contenedores ni procesos (tareas 2 y 4).
5. Un archivo cambiado con `,`, `[` u otro carácter de glob en la ruta: error claro, no una medición parcial (tarea 1).

---

### Task 1: Líneas de lógica y puntaje

**Files:** Create `plugins/core/lib/mutation.mjs`; Modify `plugins/core/lib/evidence.mjs`; Test `tests/scripts/mutation-lib.test.mjs`

**Interfaces — Produces:**
- `MIN_SCORE = 60`, `CALIBRATION = 5`, `MIN_MUTANTS = 10`, `MAX_MINUTES = 30`.
- `isLogic(path) → boolean`: `.ts .tsx .js .jsx .mjs .cjs` bajo `src/`. Excluye pruebas (`isTest` de `triage.mjs` e `*.int-spec.*`), `*.d.ts`, carpetas `generated/` y `__mocks__/`, `*.module.ts` y `main.ts`.
- `changedRanges({cwd, base}) → string[]`: `src/a.ts:3-9`, ordenadas, de `git diff -U0 --merge-base <base> HEAD` (solo lo commiteado). Una eliminación pura no aporta. Lanza `Error` si una ruta tiene `,*?{}[]!:`.
- `summarize(report, ranges) → {total, detected, timeout, survived, noCoverage, invalid, score, undetected, excused, withoutMutants}`. `score` es un entero redondeado hacia abajo, o `null` si `total` es 0. `undetected` y `excused`: `{file, line, mutator, reason?}`.
- `mutationEvidencePath(changeId)` y `readMutationEvidence(cwd, changeId)` en `lib/evidence.mjs`, con validación de `version`, `hash`, `ranges` y contadores enteros ≥ 0.
- `calibrationCount(cwd, base) → number`: evidencias `mutation-*.json` legibles en `base` con `total ≥ MIN_MUTANTS`.

Estados del reporte estándar: `Killed` y `Timeout` → detectado; `Survived` y `NoCoverage` → no detectado; `CompileError` y `RuntimeError` → `invalid`; `Pending` o desconocido → lanza `Error`. `Ignored` según `statusReason`:

| `statusReason` | Cuenta como |
|---|---|
| `Ignored because of excluded mutation "StringLiteral"` | Fuera del cálculo |
| `Ignored because of excluded mutation "<otro>"` | No detectado |
| `Ignored using a comment`, vacío o ausente | No detectado |
| Cualquier otro texto (motivo del comentario) | Fuera del cálculo, en `excused` |

- [ ] **Step 1: Pruebas que fallan:**

```js
const m = (status, statusReason, mutatorName = 'BooleanLiteral') => ({ status, statusReason, mutatorName, location: { start: { line: 4 } } });
const rep = (...mutants) => ({ schemaVersion: '1', files: { 'src/a.ts': { mutants } } });

test('puntaje: detectados sobre detectados + sobrevivientes + sin cobertura', () => {
  const s = summarize(rep(m('Killed'), m('Timeout'), m('Survived'), m('NoCoverage'), m('CompileError')), ['src/a.ts:1-9']);
  assert.deepEqual([s.total, s.detected, s.timeout, s.invalid, s.score], [4, 2, 1, 1, 50]);
});
test('excluir mutantes no sube el puntaje', () => {
  const s = summarize(rep(m('Killed'), m('Ignored', 'Ignored using a comment'), m('Ignored', 'Ignored because of excluded mutation "EqualityOperator"'),
    m('Ignored', 'Ignored because of excluded mutation "StringLiteral"', 'StringLiteral'), m('Ignored', 'equivalente: el orden no importa')), ['src/a.ts:1-9']);
  assert.deepEqual([s.total, s.detected, s.excused.length], [3, 1, 1]);
});
test('59,9 % no se redondea a 60', () => {
  const s = summarize(rep(...Array(599).fill(m('Killed')), ...Array(401).fill(m('Survived'))), ['src/a.ts:1-9']);
  assert.equal(s.score, 59);
});
```

  Más: `Pending` lanza; sin mutantes → `score: null` y el archivo en `withoutMutants`; `changedRanges` con alta, edición, eliminación, renombre con un cambio, spec, `*.int-spec.ts`, `*.module.ts`, `generated/`, cambio sin commitear (no cuenta) y ruta `src/[id].ts` (lanza); evidencia ilegible → `null`; `calibrationCount` ignora ilegibles y con menos de 10 mutantes.
- [ ] **Step 2:** `node --test tests/scripts/mutation-lib.test.mjs` → FAIL (módulo inexistente).
- [ ] **Step 3: Implementar** las firmas de arriba.
- [ ] **Step 4:** el mismo comando → PASS.
- [ ] **Step 5: Commit** `feat(core): líneas de lógica cambiadas y puntaje de mutation`

### Task 2: `harness mutation`

**Files:** Create `plugins/core/scripts/mutation.mjs`; Modify `plugins/core/bin/harness.mjs` (COMMANDS), `plugins/core/lib/file-guard.mjs:92` (mensaje); Test `tests/scripts/mutation.test.mjs`

**Interfaces — Consumes:** tarea 1; `dirty` de `scripts/evidence.mjs`; `codeHash`; `resolveBase`.
**Produces:** `run(argv, ctx)`:
- `run --change <id> [--base <ref>] [--max-minutes <n>]`. Hace `git fetch -q origin`; si falla, avisa y sigue. Base por defecto: `origin/develop`.
- `report --change <id>`: Markdown para el PR. 1 si falta o está vencida.
- `task mutation` recibe `HARNESS_MUTATE` (rangos separados por coma) y `HARNESS_MUTATION_REPORT` (ruta absoluta en un directorio temporal nuevo, fuera del repo).
- Evidencia: `{version: 1, hash, ranges, at, seconds, ...summarize()}`.

- [ ] **Step 1: Pruebas que fallan**, con un `task` falso en el PATH (patrón de `evidence.test.mjs`) que escribe un reporte en `$HARNESS_MUTATION_REPORT`. Comprobar salida y evidencia:
  - puntaje bajo → 0, evidencia escrita y aviso con el puntaje y `60 %`;
  - sin líneas de lógica → 0, `/no necesita evidencia/`, `task` no corre;
  - árbol sucio, rama distinta de `feature/<id>`, `task` sale en 1, sin reporte, JSON cortado, o `task` deja archivos sin commitear → 1 y sin evidencia;
  - `--max-minutes 0.02` con un `task` que lanza un `sleep 60` hijo → 1, `/límite/`, y ni `task` ni el hijo siguen vivos;
  - `--change` ausente o con `/` → 2; `--max-minutes 0` → 2;
  - `report`: incluye puntaje, tabla de no detectados (archivo, línea, tipo), excluidos con motivo y archivos sin mutantes; escapa `|`; vencida → 1.
- [ ] **Step 2:** `node --test tests/scripts/mutation.test.mjs` → FAIL.
- [ ] **Step 3: Implementar.** `task` se lanza con `spawn` en su propio grupo de procesos. Al llegar al límite o recibir SIGINT/SIGTERM se envía SIGINT al grupo, para que la tarea limpie sus contenedores, y SIGKILL a los 30 s. El directorio temporal se borra siempre.
- [ ] **Step 4:** el mismo comando → PASS; `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(core): harness mutation corre y deja evidencia`

### Task 3: El merge gate la exige

**Files:** Modify `plugins/core/scripts/merge-gate.mjs` (`e2eRequired` → `required(cwd, base, key)`, HELP, bloque después de calcular el tier); Test `tests/scripts/merge-gate-mutation.test.mjs`

**Interfaces — Consumes:** `changedRanges`, `calibrationCount`, `readMutationEvidence`, constantes.
**Produces:** ítem `mutation`, solo en padre → `develop` y con `mutation: required` en la base.

| Condición, en este orden | `ok` | Detalle |
|---|---|---|
| Tier bajo | sí | No se exige en tier bajo |
| `changedRanges` lanza | no | El mensaje del error |
| Sin rangos | sí | Sin líneas de lógica |
| Sin evidencia | no | Falta `harness mutation run` |
| Huella o rangos distintos | no | El código cambió: repetir |
| `total` < 10 | sí | Puntaje informativo |
| Puntaje ≥ 60 | sí | Puntaje y totales |
| Puntaje < 60 y `calibrationCount` < 5 | sí | Aviso: calibración n de 5 |
| Puntaje < 60 | no | Puntaje y primeros 5 no detectados |

El gate recalcula el puntaje desde `detected` y `total`; no confía en `score`.

- [ ] **Step 1: Pruebas que fallan:** una por fila, más: el PR que quita `mutation: required` sigue exigiéndolo; PR hijo no lo exige; repo sin la clave no trae el ítem; el tier sale del mayor entre propuesta y diff; `score: 100` escrito a mano con `detected: 1, total: 20` bloquea; 5 evidencias en la **rama** pero no en la base siguen en calibración.
- [ ] **Step 2:** `node --test tests/scripts/merge-gate-mutation.test.mjs` → FAIL.
- [ ] **Step 3: Implementar.** Todo `ok: false` es `blocked`, nunca `human`.
- [ ] **Step 4:** `node --test tests/scripts/merge-gate*.test.mjs` → PASS.
- [ ] **Step 5: Commit** `feat(core): el merge gate exige mutation en tier medio y alto`

### Task 4: Plantilla `nest`

**Files:** Create en `plugins/core/templates/nest/`: `stryker.config.mjs`, `jest.mutation.cjs`, `compose.mutation.yaml`, `scripts/mutation.mjs`, `test/support/shared-services.ts`; Modify `package.json`, `Taskfile.yml`, `.gitignore` de la plantilla (`.stryker-tmp/`); Test `tests/scripts/mutation-template.test.mjs`

**Interfaces — Produces:**
- `task mutation` → `node scripts/mutation.mjs`.
- `scripts/mutation.mjs`: `compose -p mutation-<pid> up -d --wait`, lee los puertos efímeros con `compose port`, exporta las variables, corre `pnpm exec stryker run --mutate "$HARNESS_MUTATE"` y termina con `down -v --remove-orphans` siempre, también con SIGINT y SIGTERM. Usa `$CTR` si está definido; si no, `docker`.
- Variables: `SHARED_PG_ADMIN_URL`, `SHARED_PG_TEMPLATE` (`plantilla`), `SHARED_MINIO_ENDPOINT`, `SHARED_MAILPIT_SMTP`, `SHARED_MAILPIT_API`.
- `shared-services.ts`: `sharedDatabase(): Promise<{uri: string, stop(): Promise<void>} | null>`. `null` sin `SHARED_PG_ADMIN_URL`, y ahí la prueba usa Testcontainers como hoy. Crea `m<uuid>` con `CREATE DATABASE … TEMPLATE plantilla`, con hasta 20 reintentos, y la borra con `DROP DATABASE … WITH (FORCE)`.
- `stryker.config.mjs`: `testRunner: 'jest'`, `coverageAnalysis: 'perTest'`, `enableFindRelatedTests: true`, `excludedMutations: ['StringLiteral']`, `concurrency` = mitad de los núcleos (mínimo 1), `timeoutMS: 15000`, `allowEmpty: true`, `jsonReporter.fileName` = `HARNESS_MUTATION_REPORT`, `thresholds: { high: 80, low: 60, break: null }`. Decide el gate, no Stryker.
- `compose.mutation.yaml`: Postgres en `tmpfs` con `fsync=off` y `max_connections=400`, migración con `@@LIQUIBASE_IMAGE@@`, MinIO y Mailpit. Puertos solo en `127.0.0.1`.

- [ ] **Step 1: Pruebas que fallan:** el scaffold `nest` crea los archivos; Stryker en `10.2.0` exacto; todo puerto publicado empieza con `127.0.0.1:`; con un `docker` y un `pnpm` falsos que registran sus llamadas, `down -v` corre cuando Stryker pasa, cuando falla, cuando `up` falla y cuando llega SIGINT; el código de salida es el de Stryker.
- [ ] **Step 2:** `node --test tests/scripts/mutation-template.test.mjs` → FAIL.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4:** el mismo comando y `node --test tests/scripts/scaffold.test.mjs` → PASS.
- [ ] **Step 5: Prueba real** en la copia temporal del back, fuera del repo del piloto: aplicar los archivos y adaptar sus helpers. Esperado: las pruebas unitarias y de integración pasan juntas, salvo la de drift; `harness mutation run` sobre un cambio chico escribe evidencia; `docker ps -a` queda igual que antes, también tras Ctrl-C. Comprobar que MinIO y Mailpit compartidos aguantan corridas en paralelo: bucket único por archivo de pruebas y correos únicos por proceso. Si uno no aguanta, esa prueba conserva su propio contenedor y se documenta.
- [ ] **Step 6: Commit** `feat(templates): mutation testing en la plantilla nest`

### Task 5: Flujo, documentos y versión 0.2.28

**Files:** Modify `plugins/core/commands/{review,triage}.md`, `plugins/core/skills/test-strategy/{SKILL.md,references/configs.md}`, `plugins/core/skills/ci-pipelines/references/workflows.md`, `docs/acuerdo-arquitectura-harness.md` (§19, §23, §25 y tabla de `weekly.yml`), `docs/GUIA.md`, `README.md`, manifiestos de versión; Test `tests/scripts/versions.test.mjs` (existente)

- [ ] **Step 1: `/review`:** paso nuevo antes de E2E. En repos con `mutation: required`, correr `harness mutation run`, commitear la evidencia y poner el reporte en el PR. Bajo 60 %, el `test-writer` agrega pruebas desde los no detectados y se repite; tras dos intentos, detenerse y mostrar la lista. No excluir mutantes para llegar.
- [ ] **Step 2: Documentos:** quitar el tope de 5 min, el gate solo en alto, el ratchet y la corrida semanal; explicar comando, calibración, `// Stryker disable next-line <tipo>: <motivo>`, activación con `mutation: required` y cómo ampliar el límite. En GUIA, además, qué hacer si las pruebas con Testcontainers fallan en local por el contenedor de limpieza (`TESTCONTAINERS_RYUK_DISABLED=true`).
- [ ] **Step 3:** subir a 0.2.28 en `package.json`, `marketplace.json` y cada `plugin.json`.
- [ ] **Step 4:** `npm test` y `npm run validate` → PASS. `grep -rn "tope de 5 min" docs/acuerdo-arquitectura-harness.md docs/GUIA.md plugins` → sin resultados.
- [ ] **Step 5: Commits** `docs: mutation testing local` y `chore(release): versión 0.2.28`

### Task 6: Revisión final

- [ ] Una revisión independiente de toda la rama, con este plan, la spec y Review Focus. Corregir lo crítico y lo importante con prueba RED → GREEN.
- [ ] `npm test` y `npm run validate` → PASS. Preguntar antes del push y del PR.

## Después, fuera de este plan

1. La persona integra el PR, lo pasa a `main` y publica el tag.
2. PR en el back del piloto con lo probado en la tarea 4, paso 5.
3. Cuando ese PR esté integrado y una corrida completa funcione, activar `mutation: required`.
