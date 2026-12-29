# Métricas de la Fase 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que `harness metrics` diga si la Fase 2 se puede cerrar, sin rojos por defectos de medición ni verdes que oculten fallas.

**Architecture:** `harness tofu-test` escribe el JUnit que el merge bot ya sabe leer. El reporte sigue calculándose al pedirlo: suma al registro local los bloqueos (leídos de las sesiones) y la fase (inicio y línea base), y calcula las métricas dos veces, fase e histórico.

**Tech Stack:** Node ≥ 22.23.4, ESM sin dependencias, `node --test`, `gh`, OpenTofu, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-26-metricas-fase-2-design.md`

## Global Constraints

- Sin dependencias externas. Código, mensajes y ayuda en español.
- Repo público: fixtures con `acme-*` y `PROJ`, sin datos del piloto. La línea base vive solo en el registro local.
- El registro nunca guarda comandos, rutas ni texto de mensajes.
- Umbrales: deploys ≥ 90 %; tokens ≤ línea base × 1,2; E2E p95 < 15 min; falsos positivos < 10 %; mínimo 5 datos para medianas y p95.
- Un dato que no se puede leer nunca mejora un resultado.
- Acciones fijadas por SHA, las mismas que ya usan las plantillas.
- No publicar tags ni mergear. Commits convencionales con las líneas de atribución de la sesión.
- Verificación: `npm test` y `npm run validate`.

## Review Focus

1. Un módulo de OpenTofu que no inicia, o cuyo JSON se corta: `tofu-test` falla y deja un caso fallido (tarea 1).
2. El motivo de un bloqueo contiene una ruta o un secreto: no llega al registro (tarea 4).
3. `tool-results` con `..`, de otro proyecto o para escribir: sigue bloqueado (tarea 4).
4. El log de un despliegue fallido no se puede leer: cuenta como falla (tarea 3).
5. Fase iniciada sin cambios cerrados antes: sin línea base, `tokens-pr` dice `sin-datos`, no verde (tarea 7).

---

### Task 1: `harness tofu-test`

**Files:** Create `plugins/core/scripts/tofu-test.mjs`; Modify `plugins/core/bin/harness.mjs` (COMMANDS); Test `tests/scripts/tofu-test.test.mjs`

**Interfaces — Produces:**
- `parseTofuTest(stdout) → {cases: {file, name, status}[], messages: string[]}`; `status`: `passed` (`pass`), `skipped` (`skip`), `failed` (`fail`, `error` o cualquier otro). Las líneas que no son JSON van a `messages`.
- `toJUnit(cases) → string`, con `classname` = `<módulo>/<archivo>` y XML escapado. Lo lee `parseJUnit` de `spec-coverage.mjs`.
- `run(argv, ctx)`: `--modules` (`infra/tofu/modules`), `--out` (`reports`), `--tofu` (`tofu`). Escribe `<out>/junit-tofu.xml`; borra el anterior al empezar.

- [ ] **Step 1: Pruebas que fallan**, con un `tofu` falso (script ejecutable que imprime JSON según `-chdir`):

```js
const runLine = (run, status) => JSON.stringify({ type: 'test_run', '@message': `${run}... ${status}`, test_run: { path: 'tests/a.tftest.hcl', run, status } });

test('parseTofuTest: error y estados desconocidos son falla', () => {
  const { cases } = parseTofuTest([runLine('SC-PROJ-1-1-ok', 'pass'), runLine('b', 'fail'), runLine('c', 'error'), runLine('d', 'skip'), runLine('e', 'pending'), 'texto'].join('\n'));
  assert.deepEqual(cases.map((c) => c.status), ['passed', 'failed', 'failed', 'skipped', 'failed']);
});
test('el JUnit se lee con parseJUnit y escapa el XML', () => {
  const [c] = parseJUnit(toJUnit([{ file: 'red/tests/a.tftest.hcl', name: 'SC-PROJ-1-1 <a> & "b"', status: 'passed' }]));
  assert.deepEqual([c.name, c.status], ['SC-PROJ-1-1 <a> & "b"', 'passed']);
});
```

  Y de `run`, revisando código de salida y JUnit: dos módulos en verde → 0; uno con `fail` → 1 y se ejecutan ambos; `init` falla → 1 y caso fallido `init`; `test` sale distinto de 0 sin ningún caso fallido → 1 y caso fallido `test`; módulo sin `*.tftest.hcl` se omite; ninguna prueba → 1 con `/no encontr/`; `--tofu "env X=1 <ruta>"` funciona.
- [ ] **Step 2:** `node --test tests/scripts/tofu-test.test.mjs` → FAIL (módulo inexistente).
- [ ] **Step 3: Implementar.** Por módulo, en orden alfabético: `sh -c '<tofu> -chdir="$1" init -backend=false -input=false' sh <ruta relativa>` y luego `test -json`. Las rutas van como `$1`, nunca interpoladas; relativas al cwd porque el contenedor monta `$PWD`.
- [ ] **Step 4:** mismo comando → PASS. Prueba manual con OpenTofu real sobre un módulo temporal sin proveedores, con un `run` correcto y otro fallido → sale 1 y el JUnit trae ambos.
- [ ] **Step 5: Commit** `feat(core): harness tofu-test escribe JUnit`

### Task 2: Plantilla de infra y mensaje del gate

**Files:** Create `templates/tofu/.harness/client.yaml`, `templates/tofu/infra/tofu/modules/ecr/tests/ecr.tftest.hcl` (en `plugins/core/`); Modify `templates/tofu/Taskfile.yml`, `templates/tofu/.github/workflows/ci.yml`, `scripts/merge-gate.mjs`, `docs/GUIA.md` (sección del merge bot); Test `tests/scripts/infra-workflows.test.mjs`, `merge-gate-casos.test.mjs`

**Interfaces — Consumes:** `harness tofu-test --tofu "{{.TOFU}}"`.

- [ ] **Step 1: Pruebas que fallan:**
  - `client.yaml` renderizado: `repoInfo` devuelve `{ name: 'acme-infra', role: 'infra' }`.
  - `ci.yml` tofu: hace checkout del CLI en `v@@HARNESS_VERSION@@`, lo agrega a `GITHUB_PATH` antes de `task ci`, y sube `junit` con `if: always()` y `reports/**/*.xml`.
  - `Taskfile.yml`: `verify` incluye `task: test`; `test` llama a `harness tofu-test`; con `CI` y sin CLI, falla.
  - Gate: PR padre sin `client.yaml`, plan con dos repos y escenarios faltantes → el detalle de `escenarios` contiene `Falta repo.name en .harness/client.yaml`. Con el archivo no aparece. La decisión no cambia.
- [ ] **Step 2:** correr ambos archivos → FAIL.
- [ ] **Step 3: Implementar.** `test` sigue el patrón de `test-integrity` en la plantilla `nest` (con CLI corre; en CI sin CLI falla; en local sin CLI avisa). La prueba de `ecr` usa `mock_provider "aws" {}` y comprueba un atributo que el módulo ya fija. GUIA: para `node --test`, usar `--test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=reports/junit-node.xml`.
- [ ] **Step 4:** PASS. Generar un repo tofu en una carpeta temporal y correr `harness tofu-test` real → 0 y un caso.
- [ ] **Step 5: Commit** `feat(core): la CI de infra publica JUnit para el merge bot`

### Task 3: Despliegues que no llegaron

**Files:** Modify `plugins/core/lib/metrics/github.mjs`, `report.mjs`; Test `metrics-github.test.mjs`, `metrics.test.mjs`

**Interfaces — Produces:** cada deploy es `{repo, ok, at, reached: null | 'no-iniciado' | 'servidor-apagado'}`; `reached: null` significa que llegó.

- [ ] **Step 1: Pruebas que fallan:** job fallido con `runner_id: 0` y `steps: []` → `no-iniciado`, sin pedir el log; log con `InvalidInstanceId` → `servidor-apagado`; log con otro error → `null`; log ilegible → `null` y aviso en `errors` **sin** marcar el repo como incompleto; job correcto → no se pide el log. Reporte: 9 correctos, 1 falla y 2 que no llegaron → `9 de 10 (90 %)`, verde, y el detalle contiene `no llegaron al servidor: 2 (1 no iniciado, 1 servidor apagado)`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implementar.** Jobs por `gh api repos/<slug>/actions/runs/<id>/jobs?per_page=100` (trae `runner_id` y `steps`; `gh run view` no trae el runner). Log por `gh api repos/<slug>/actions/jobs/<id>/logs`, solo si falló. El aviso del log va en un campo nuevo `notes`, que el reporte suma a `warnings`. Adaptar el `gh` falso existente a la ruta nueva.
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `fix(core): los despliegues que no llegan al servidor se cuentan aparte`

### Task 4: Reunir los bloqueos y permitir leer `tool-results`

**Files:** Modify `plugins/core/lib/metrics/sessions.mjs`, `ledger.mjs`, `plugins/core/lib/engagement.mjs`, `pre-tool-use.mjs`; Test `metrics-sessions.test.mjs`, `metrics-ledger.test.mjs`, `tests/hooks/engagement-paths.test.mjs`

**Interfaces — Produces:**
- `parseSession(...)` y `readSessions(...)` agregan `blocks: {id, session, ts, tool, rule, change}[]` y, aparte, `blockDetails: Map<id, {reason, target}>`, que solo vive en memoria.
- `ruleOf(reason) → string`: primer motivo, sin el prefijo `[harness]`, sin lo que va entre acentos graves o paréntesis, sin lo que sigue a `:` y sin palabras con `/`; máximo 80 caracteres.
- `mergeLedger(dir, {usage, waits, blocks})` devuelve también `blocks`; `markBlocks(dir, ids, verdict)`, con `verdict` `'falso' | 'correcto'`, lanza `UsageError` si un id no existe y en ese caso no marca ninguno.
- `pathAllowed(target, profile, env, cwd, { read = false } = {})`.

- [ ] **Step 1: Pruebas que fallan:**
  - Un `tool_result` con `is_error` y texto `PreToolUse:Read hook error: [harness] Ruta fuera del engagement activo (/w/acme): /home/x/a.txt` produce un bloqueo con `rule` = `Ruta fuera del engagement activo`; repetido en dos archivos cuenta una vez (id = `tool_use_id`); un error sin `[harness]` no cuenta; sin `timestamp` toma el último visto en el archivo.
  - `ruleOf` sobre todos los `deny(` de `bash-guard.mjs` no deja `/`, acentos graves ni texto vacío.
  - `blocks.jsonl` no contiene la ruta, el comando ni el motivo completo. Volver a leer las sesiones conserva el veredicto.
  - `pathAllowed` con `{ read: true }`: permite `<config>/projects/<slug raíz>/<sesión>/tool-results/x.txt`; niega el mismo archivo sin `read`, el de otro proyecto, `tool-results/../../otra.jsonl` y `<slug>/<sesión>.jsonl`.
  - `decide` con `Read`, `Grep` y `Glob` lo permite; con `Write` y `Edit` lo niega.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implementar.** Solo cuentan los `deny` de PreToolUse: los de SubagentStop son verificaciones fallidas, no permisos. Una ruta se compara después de `resolve`, por segmentos: `[slug permitido, sesión, 'tool-results', …]`.
- [ ] **Step 4:** PASS, más `node --test tests/hooks/`.
- [ ] **Step 5: Commit** `feat(core): bloqueos de los hooks en el registro de métricas`

### Task 5: Revisión de bloqueos y métrica de falsos positivos

**Files:** Modify `plugins/core/scripts/metrics.mjs`, `plugins/core/lib/metrics/report.mjs`; Test `metrics.test.mjs`

**Interfaces — Consumes:** `blocks`, `blockDetails`, `markBlocks`. **Produces:** `buildReport` recibe `blocks` (por defecto `[]`).

- [ ] **Step 1: Pruebas que fallan:** `blocks` lista solo los pendientes con id, fecha, herramienta, regla y detalle, o `detalle no disponible` si la sesión ya no existe, y no llama a `gh`; con fase iniciada lista los de la fase y `--all` los muestra todos; `blocks mark a b --false` los guarda; sin `--false` ni `--ok`, o con ambos, sale 2. Métrica: 0 bloqueos → `sin-datos`; 1 sin revisar → `sin-datos` con `1 por revisar`; 1 falso de 20 → verde; 2 de 20 → rojo.
- [ ] **Step 2:** FAIL. **Step 3:** implementar y actualizar `HELP`. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(core): harness metrics blocks`

### Task 6: Duración del E2E

**Files:** Modify `plugins/core/scripts/e2e.mjs`, `plugins/core/scripts/metrics.mjs`; Create `plugins/core/lib/metrics/e2e.mjs`; Test `e2e.test.mjs`, `metrics.test.mjs`

**Interfaces — Produces:** la evidencia E2E lleva `seconds` (entero, de `build` al fin de las pruebas); `readE2eRuns(dirs) → {at, seconds}[]` lee `.harness/evidence/e2e-*.json` de `origin/develop`, sin repetir `at`, y omite las que no tienen `seconds`.

- [ ] **Step 1: Pruebas que fallan:** `harness e2e run` escribe `seconds` ≥ 0; la evidencia sin `seconds` sigue siendo válida para `readE2eEvidence`; la misma corrida en dos repos cuenta una vez; un repo sin `origin/develop` devuelve `[]`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(core): la evidencia E2E guarda su duración`

### Task 7: Fase, líneas base y dos columnas

**Files:** Modify `plugins/core/lib/metrics/ledger.mjs`, `report.mjs`, `plugins/core/scripts/metrics.mjs`; Test `metrics-ledger.test.mjs`, `metrics.test.mjs`

**Interfaces — Consumes:** `readE2eRuns`, `blocks`, `reached`. **Produces:**
- `savePhase(dir, phase, {force})`, `readPhase(dir) → {name, since, baseline: {tokens, greenMs}} | null` (`phase.json`, 0600).
- `baseline(changes, since) → {tokens, greenMs}`: medianas de los cambios con `end` anterior a `since`; `null` si no hay.
- `buildReport({..., phase, e2e})` devuelve `metrics` (la fase, o el `--since` pedido, o todo) y `history` (todo; `null` si no hay fase ni `--since`).

- [ ] **Step 1: Pruebas que fallan:**
  - `phase start` sin `--name` o con fecha inválida sale 2; repetido sin `--force` sale 2 y no cambia el archivo; GitHub incompleto sale 1 y no guarda.
  - `tokens-pr` con línea base 100 y 5 cambios: mediana 120 → verde; 121 → rojo; 4 cambios → `sin-datos`; línea base `null` → `sin-datos`.
  - `pr-verde` con 5 corridas E2E: p95 de 899 s → verde; 900 s → rojo; 4 corridas → `sin-datos`. El texto muestra la mediana del PR y su línea base.
  - p95 por rango más cercano: `ordenados[ceil(0.95·n) − 1]`.
  - Una falla anterior a la fase aparece solo en `history`.
  - `fan-out`: estado `informativo`, con mediana de tokens y duración de los cambios con subagentes.
  - El texto muestra ambas columnas y el nombre de la fase; sin fase se ve como hoy.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implementar.** Un cambio pertenece a la fase si `end ≥ since`; un PR, por `createdAt`; un deploy, por `at`; un bloqueo, por `ts` (sin fecha, solo histórico). Actualizar la prueba de las ocho métricas.
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(core): métricas por fase con línea base`

### Task 8: Documentos y versión 0.2.27

**Files:** Modify `docs/GUIA.md` §19, `docs/acuerdo-arquitectura-harness.md` §21 y §23, versiones en `package.json`, `.claude-plugin/marketplace.json` y `plugins/*/.claude-plugin/plugin.json`

- [ ] **Step 1:** Acuerdo: 7 métricas en verde y fan-out informativo; tokens ≤ línea base + 20 %; la fase se mide desde su inicio; desactivar el fan-out exige antes una prueba comparativa. GUIA: `phase start`, `blocks`, qué cuenta como despliegue, y límites (las corridas E2E fallidas no dejan evidencia y no entran en el p95; el veredicto de un bloqueo lo pone una persona).
- [ ] **Step 2:** Subir la versión en todos los archivos.
- [ ] **Step 3:** `npm test` → sin fallas; `npm run validate` → correcto; `git grep -n "0\.2\.26"` → solo menciones históricas.
- [ ] **Step 4:** Correr `harness metrics` sobre el piloto (solo lectura): 3 despliegues con servidor apagado, 1 no iniciado y los bloqueos listados. No iniciar la fase todavía.
- [ ] **Step 5: Commit** `chore(release): versión 0.2.27`

Después: una revisión independiente de la rama y el PR a `develop`. Merge, tag e instalación los hace una persona.
