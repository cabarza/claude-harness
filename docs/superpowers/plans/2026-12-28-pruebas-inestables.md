# Pruebas inestables Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Detectar con evidencia si una prueba es inestable, arreglar su causa y, como último recurso, ponerla en una cuarentena que vence y aprueba una persona.

**Architecture:** `lib/quarantine.mjs` (puro) lee y escribe la marca `@quarantine` en la línea de la prueba; la usan `harness quarantine`, `test-integrity`, el merge gate y el hook de archivos. `harness flaky check` repite una prueba con `task test:repeat` del repo y juzga los JUnit. La métrica compara los artefactos `junit` de cada intento de una corrida.

**Tech Stack:** Node ≥ 22.23.4, ESM sin dependencias, `node --test`; en el repo de código, Jest y jest-junit.

**Spec:** `docs/superpowers/specs/2026-12-28-pruebas-inestables-design.md`

## Global Constraints

- Harness sin dependencias externas. Código, mensajes y ayuda en español.
- Repo público: fixtures con `acme-*`, `tienda-*` y `PROJ`/`TND`, sin nombres ni datos del piloto.
- Cuarentena: 14 días; máximo = el menor entre 5 y el 2 % de las pruebas, y al menos 1. Son constantes del harness.
- `flaky check`: 20 veces sola, 5 con las demás en orden aleatorio, 20 con carga; límite de 15 min.
- Un dato que no se puede leer nunca mejora un resultado.
- El agente no relanza la CI ni aprueba cuarentenas. No mergear, publicar tags ni hacer push sin que la persona lo pida.
- Verificación: `npm test` y `npm run validate`.

## Review Focus

1. En una prueba bloqueada, un cambio de comprobación escondido junto a la marca: `test-integrity` lo rechaza (tarea 2).
2. JUnit de una corrida anterior, vacío o sin la prueba pedida: cuenta como «no corrió», no como «pasó» (tarea 4).
3. Ctrl-C o límite de tiempo: no quedan procesos de carga ni de pruebas (tarea 4).
4. Prueba cuyo nombre está en la línea siguiente a `it(`, usa `it.each`, o se repite en el archivo: se marca la correcta o hay un error claro (tarea 1).
5. Renovar una cuarentena cambiando solo la fecha: el merge bot la deja para una persona (tarea 3).

---

### Task 1: Marca de cuarentena y comando

**Files:** Create `plugins/core/lib/quarantine.mjs`, `plugins/core/scripts/quarantine.mjs`; Modify `plugins/core/bin/harness.mjs` (COMMANDS); Test `tests/scripts/quarantine.test.mjs`

**Interfaces — Produces:**
- `MAX_DAYS = 14`, `MAX_TESTS = 5`, `MAX_SHARE = 0.02`; `limitFor(total) → number`.
- `parseMark(line) → { issue, until } | null`; una marca incompleta devuelve `{ issue: null | string, until: null | string }`.
- `scan(root) → { marks: [{ file, line, name, issue, until }], total }`, solo archivos de prueba versionados.
- `addMark(text, { name, issue, until }) → string`; `removeMark(text, { name }) → string`. Lanzan `Error` si no hay exactamente una prueba con ese nombre.
- `problems({ marks, total, today }) → [{ rule, path, detail }]`; reglas `cuarentena-vencida`, `cuarentena-excedida`, `cuarentena-invalida`.
- `stripMark(line) → string`: la línea sin marca y sin `.skip`.

- [ ] **Step 1: Pruebas que fallan**
  - `limitFor`: 295 → 5, 154 → 3, 10 → 1, 0 → 1.
  - `addMark` sobre `it('SC-PROJ-1-5 cierra', async () => {` da `it.skip('SC-PROJ-1-5 cierra', async () => { // @quarantine PROJ-77 2027-01-11`; `removeMark` devuelve el texto original byte a byte.
  - Igual con `test(`, `it.each([...])(` (→ `it.skip.each`), el nombre en la línea siguiente y un comentario previo al final de la línea.
  - Nombre inexistente o repetido: error que lo dice. Prueba ya en cuarentena: error.
  - `problems`: `until` ayer → vencida; hoy → vigente; a 15 días → inválida; sin ticket → inválida; 6 marcas de 295 → excedida.
  - El ticket no puede salir del ID `SC-PROJ-1-5` del nombre.
  - CLI: `add` sin `--issue` → 2; `add` avisa los `SC-*` que quedan sin cubrir; `list` muestra días restantes; `check` → 1 con problemas y 0 sin ellos.
- [ ] **Step 2:** `node --test tests/scripts/quarantine.test.mjs` → FAIL (módulo inexistente).
- [ ] **Step 3: Implementar.** La fecha de hoy sale de `ctx.now ?? new Date()`, en hora local.
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(core): harness quarantine`

### Task 2: `test-integrity` y hook de archivos

**Files:** Modify `plugins/core/scripts/test-integrity.mjs`, `plugins/core/lib/policy.mjs`, `plugins/core/lib/file-guard.mjs`; Test `tests/scripts/test-integrity.test.mjs`, `tests/hooks/file-guard.test.mjs`

**Interfaces — Consumes:** `parseMark`, `stripMark`, `scan`, `problems`. **Produces:** `skipViolations(lines) → string[]` con la regla nueva; `onlyQuarantine({ added, removed }) → boolean` en `lib/quarantine.mjs`.

- [ ] **Step 1: Pruebas que fallan**
  - `it.skip('x', …) // PROJ-77` → violación `skip-sin-cuarentena`; con `@quarantine PROJ-77 <fecha>` → sin violación. Igual con `xit`, `test.fixme('x'` y `@Disabled`.
  - `test.skip(isMobile, 'motivo') // PROJ-77` y `it.todo('x') // PROJ-77` → permitidos; sin ticket → violación.
  - Archivo bloqueado: poner o quitar solo la marca → permitido; la misma línea con otro texto, o una segunda línea cambiada → `test-bloqueado`.
  - Una marca vencida en un archivo que el PR no toca → falla, también en local.
  - Un `.skip` antiguo sin marca y fuera del diff → no se informa.
  - Hook: `Edit` que agrega `.skip` sin marca → deny con el comando `harness quarantine add` en el mensaje. Actualizar el caso existente que aceptaba el ticket solo.
- [ ] **Step 2:** FAIL. - [ ] **Step 3: Implementar.** - [ ] **Step 4:** PASS, más `tests/scripts/merge-gate*.test.mjs`.
- [ ] **Step 5: Commit** `feat(core): test-integrity exige que las pruebas desactivadas venzan`

### Task 3: Merge bot

**Files:** Modify `plugins/core/scripts/merge-gate.mjs`; Test `tests/scripts/merge-gate.test.mjs`

- [ ] **Step 1: Pruebas que fallan**
  - PR que agrega una marca → decisión `human`, item `cuarentena` con archivo y ticket.
  - PR que solo cambia la fecha → `human`. PR que la quita → sin item.
  - PR con marcas que ya estaban en la base → sin item.
  - PR que pone en cuarentena la prueba de su propio escenario → item `escenarios` en ✘.
- [ ] **Step 2:** FAIL. - [ ] **Step 3: Implementar** comparando las marcas de las líneas agregadas del diff contra la base. - [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(core): una cuarentena siempre la aprueba una persona`

### Task 4: `harness flaky check`

**Files:** Create `plugins/core/scripts/flaky.mjs`, `plugins/core/lib/task-run.mjs`; Modify `plugins/core/scripts/mutation.mjs` (usa `task-run`), `plugins/core/bin/harness.mjs`; Test `tests/scripts/flaky.test.mjs`

**Interfaces — Produces:**
- `runTask(name, { root, env, deadline, stdio }) → { code, stopped: null | 'tiempo' | 'señal' }`: grupo de procesos propio y manejo de SIGINT/SIGTERM/SIGHUP, extraído de `mutation.mjs` sin cambiar su comportamiento.
- `judge(runs) → 'inestable' | 'falla-siempre' | 'no-reproducida' | 'sin-medicion'`, con `runs: [{ condition, status: 'passed' | 'failed' | 'missing', error }]`.
- Contrato con el repo: `task test:repeat` recibe `HARNESS_TEST_FILE` (vacío = todas), `HARNESS_TEST_NAME` (vacío = todas), `HARNESS_TEST_RANDOM` (`1` o vacío) y `HARNESS_TEST_REPORTS` (carpeta temporal nueva en cada corrida).

- [ ] **Step 1: Pruebas que fallan**, con un `task` de mentira que escribe JUnit
  - Estable → `no-reproducida`, 0. Alternada → `inestable`, 1, con condición, conteo y primer error. Siempre roja → `falla-siempre`, 1.
  - Falla solo con `HARNESS_TEST_RANDOM=1` → inestable «con las demás, en orden aleatorio». Falla solo con carga → «con la máquina cargada».
  - Sin JUnit, o sin la prueba → `sin-medicion`, 2. Una corrida sin JUnit entre otras buenas se informa y no cuenta como aprobada.
  - Falla otra prueba en la condición 2 y la pedida pasa → no cuenta como falla de la pedida; se menciona.
  - Límite de tiempo y SIGINT: informa lo medido, sale 1 si ya vio inestabilidad y 2 si no; ningún proceso hijo vivo.
  - Repo sin `test:repeat` → 2, con el enlace a la guía.
  - `docker ps -a` antes y después (si hay motor): avisa si quedaron contenedores nuevos, sin borrarlos.
- [ ] **Step 2:** FAIL. - [ ] **Step 3: Implementar.** La carga son procesos `nice -n 19` que ocupan un núcleo cada uno, tantos como núcleos menos uno. - [ ] **Step 4:** PASS, más `tests/scripts/mutation.test.mjs`.
- [ ] **Step 5: Commit** `feat(core): harness flaky check`

### Task 5: Plantilla, subagente y flujo

**Files:** Create `plugins/core/agents/flaky-investigator.md`; Modify `plugins/core/templates/nest/Taskfile.yml`, `plugins/core/commands/ci-fix.md`, `plugins/core/skills/{ci-failure-triage,test-strategy,e2e-from-spec}/SKILL.md`; Test `tests/scripts/flaky-template.test.mjs`

- [ ] **Step 1: Pruebas que fallan:** la plantilla `nest` tiene `test:repeat` y pasa las cuatro variables a Jest (`--runTestsByPath`, `--testNamePattern` con el nombre escapado, `--randomize`, jest-junit en `HARNESS_TEST_REPORTS`); el subagente existe y no tiene `Edit` ni `Write`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implementar.** Subagente: `tools: Read, Grep, Glob, Bash`, `model: sonnet`, `skills: test-strategy`; entrega causa, evidencia y arreglo, y distingue un error real del código. `/ci-fix`: paso 5 → `flaky-investigator`, arreglo, repetir `flaky check`; cuarentena solo si no hay arreglo.
- [ ] **Step 4:** PASS. Probar la tarea con Jest real en una carpeta temporal.
- [ ] **Step 5: Commit** `feat(core): flaky-investigator y test:repeat en la plantilla nest`

### Task 6: Métrica

**Files:** Modify `plugins/core/lib/metrics/github.mjs`, `plugins/core/lib/metrics/report.mjs`; Test `tests/scripts/metrics-github.test.mjs`, `tests/scripts/metrics.test.mjs`

**Interfaces — Produces:** cada corrida de `ci` gana `flaky: null | { tests: string[], unread: boolean }`; `null` si no se relanzó, no pasó o nada cambió de resultado.

- [ ] **Step 1: Pruebas que fallan**
  - Dos artefactos `junit`, la misma prueba falla y luego pasa → cuenta y el reporte la nombra.
  - Relanzada por integridad, git o SQL (JUnit sin fallas en ningún intento) → no cuenta.
  - Artefacto vencido, ausente o ilegible → `unread: true`, cuenta y sale un aviso.
  - Corrida de un solo intento → ninguna llamada extra a GitHub.
- [ ] **Step 2:** FAIL. - [ ] **Step 3: Implementar.** Los artefactos se asignan a cada intento por su hora de creación, entre el inicio y el fin del intento. - [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(core): la métrica flaky cuenta pruebas, no relanzamientos`

### Task 7: Prueba real, documentos y versión 0.2.29

**Files:** Modify `docs/acuerdo-arquitectura-harness.md` (§19, §21 si lista reglas), `docs/GUIA.md`, `README.md`, `package.json`, `.claude-plugin/marketplace.json`, cada `plugin.json`

- [ ] **Step 1:** En una copia del back del piloto, con `test:repeat`: `flaky check` sobre la prueba de conexiones. Esperado: `inestable`. Si sale `no-reproducida`, anotarlo y revisar las condiciones antes de seguir.
- [ ] **Step 2:** Arreglarla esperando la condición con un plazo y repetir. Esperado: `no-reproducida` en todas las condiciones. Guardar el parche fuera del repo público.
- [ ] **Step 3:** `harness metrics` sobre el piloto: `flaky` cuenta una corrida, la de esa prueba, desde el inicio del piloto.
- [ ] **Step 4:** Documentos: comandos, contrato `test:repeat`, qué hacer cuando vence una cuarentena, y el aviso de que un repo sin `test-integrity` en su CI solo ve el vencimiento en el merge bot.
- [ ] **Step 5:** Versión 0.2.29; `npm test` y `npm run validate` en verde.
- [ ] **Step 6: Commits** `docs: pruebas inestables` y `chore(release): versión 0.2.29`

Después: una revisión independiente de toda la rama, corregir lo importante con pruebas, y pedir permiso para subir la rama y abrir el PR. Los PR del back y del front van después de publicar la versión.
