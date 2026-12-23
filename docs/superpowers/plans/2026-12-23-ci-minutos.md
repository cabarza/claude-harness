# Recorte de minutos de GitHub Actions: plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (o subagent-driven-development) para
> implementar tarea por tarea. Los pasos usan checkbox (`- [ ]`).

**Goal:** que la CI de GitHub corra una sola vez por cambio, en el PR hacia `develop`, sin frenar el merge bot.

**Architecture:** los PR hijos se verifican en local con `harness evidence`, que deja un archivo ligado a la huella del
código; `merge-gate` lo exige. Las plantillas recortan disparadores y `harness sync` los lleva a los repos existentes.

**Tech Stack:** Node ≥ 24 (ESM, `node:test`, sin dependencias), GitHub Actions, git.

**Spec:** `docs/superpowers/specs/2026-12-23-ci-minutos-e2e-local-design.md` (parte 1). El E2E tiene plan aparte.

## Global Constraints

- El agente nunca mergea ni hace push a `main`/`develop`; nunca `git add -A`.
- La evidencia guarda nombres y estados de tests; nunca salidas, variables ni secretos.
- `harness evidence` corre siempre `task ci`: no acepta un comando alternativo por opción.
- Versión 0.2.19 en `package.json`, `marketplace.json` y los 5 `plugin.json`.
- `npm test` con `HARNESS_REQUIRE_ACTIONLINT=1` y `npm run validate` en verde.

## Review Focus

- Un PR cambia código después de generar la evidencia (o mezcla `develop`): debe quedar `blocked`.
- Un PR hacia `develop` sin ningún check de CI (workflow roto o sin disparar): nunca `merge`.
- `pull_request_target` con token de la App: nada del código del PR se ejecuta en el bot; PR de fork se salta.
- Reportes JUnit viejos en `reports/` no cuentan como evidencia de esta corrida.
- `harness sync` sobre un `ci.yml` con disparadores personalizados: no lo rompe; si no reconoce la forma, lo informa.

---

### Task 1: `harness evidence`

**Files:**
- Create: `plugins/core/lib/evidence.mjs`, `plugins/core/scripts/evidence.mjs`, `tests/scripts/evidence.test.mjs`
- Modify: `plugins/core/bin/harness.mjs` (registrar `evidence`), `plugins/core/lib/file-guard.mjs`,
  `tests/hooks/` (test del guard)

**Interfaces (produce):**
- `codeHash(cwd, ref = 'HEAD'): string` — `sha256:` de las líneas de `git ls-tree -r <ref>` sin `.harness/evidence/`.
- `evidencePath(branch): string` — `.harness/evidence/<rama con / → ->.json`.
- `readEvidence(cwd, branch): {version:1, hash, at, testcases:[{name, classname, status}]} | null` (lee de `HEAD`).
- CLI `harness evidence run [--branch <rama>]` (exit 0; 1 si falla `task ci` o hay cambios sin commitear; 2 uso) y
  `harness evidence check` (0 vigente; 1 falta o vencida).

- [ ] Tests (rojo): `codeHash` no cambia al commitear la evidencia y sí al cambiar un archivo; `run` con árbol sucio
  sale 1 sin correr nada; `run` con `task` falso (`HARNESS_TASK_BIN`) que falla no escribe archivo; que pasa escribe la
  huella y solo los JUnit con mtime posterior al inicio; `check` detecta evidencia vencida; el guard niega
  `Write`/`Edit` en `.harness/evidence/x.json`.
- [ ] `node --test tests/scripts/evidence.test.mjs` → falla porque no existe el módulo.
- [ ] Implementar (reusar `findReports`/`parseJUnit` de `spec-coverage.mjs`).
- [ ] Mismo comando → pasa. Commit `feat(core): harness evidence`.

### Task 2: `merge-gate` exige evidencia, CI real y título

**Files:** Modify `plugins/core/scripts/merge-gate.mjs`, `tests/scripts/merge-gate.test.mjs`,
`tests/scripts/merge-gate-casos.test.mjs`.

**Interfaces:** consume `codeHash`, `readEvidence`. Flags nuevos: `--ci-ran` y `--title <texto>`.

- [ ] Tests (rojo): hijo sin evidencia → `blocked` (ítem `evidencia`); huella vencida → `blocked`; vigente → sus casos
  cubren los escenarios sin JUnit de CI; padre sin `--ci-ran` → `wait` (ítem `ci`); `--title "arreglos"` → `blocked`
  (ítem `titulo`); `--title "feat(api): x"` pasa; `.harness/evidence/**` no cuenta como fuera de alcance. El repo de
  specs (hijo) también exige evidencia.
- [ ] Implementar. Ajustar los casos existentes que ahora necesiten evidencia, sin quitar aserciones.
- [ ] `node --test tests/scripts/merge-gate*.test.mjs` → pasa. Commit `feat(core): merge-gate con evidencia local`.

### Task 3: plantilla del merge bot

**Files:** Modify `plugins/core/templates/common/.github/workflows/merge-bot.yml`; create
`tests/scripts/merge-bot.test.mjs`.

- [ ] Tests (rojo), sobre el texto de la plantilla y sus bloques `run`: dispara con `pull_request_target`
  (`branches: ['feature/**']`, `opened`, `synchronize`, `ready_for_review`, `labeled`, `unlabeled`) además de
  `workflow_run`; exige `head.repo.full_name == github.repository`; ningún paso ejecuta archivos del checkout del PR;
  pasa `--title` y `--ci-ran` (hay un check del workflow `ci` en verde); tras mergear comenta en Jira la clave tomada
  de la rama.
- [ ] Implementar. `concurrency` por `head_ref || head_branch || inputs.pr`.
- [ ] Test y `workflows-lint.test.mjs` con actionlint → pasan. Commit `feat(core): merge bot sin CI en PR hijos`.

### Task 4: plantillas sin ejecuciones redundantes

**Files:** Modify `templates/{nest,expo,liquibase,docs,tofu,astro}/.github/workflows/ci.yml`,
`templates/common/.github/workflows/{guard-direct-push,tracker-sync}.yml`; delete `.../pr-title.yml`;
`tests/scripts/scaffold.test.mjs`.

- [ ] Tests (rojo): todo `ci.yml` tiene solo `pull_request` con `branches: [develop, main]` y `concurrency` con
  `cancel-in-progress: true`; `expo` sin job `e2e-web`; no existe `pr-title.yml`; `guard-direct-push` usa `schedule`
  (diario) y `workflow_dispatch`, y revisa los commits de las últimas 25 h de `develop` y `main`; `tracker-sync` salta
  si mergeó un Bot, salvo títulos `docs(spec): archiva `.
- [ ] Implementar (sacar `HARNESS_PR` condicional de `ci.yml`: ahora siempre es PR).
- [ ] `npm test` → pasa. Commit `feat(core): workflows sin ejecuciones redundantes`.

### Task 5: `harness sync` para los repos existentes

**Files:** Modify `plugins/core/scripts/sync.mjs`, `tests/scripts/sync.test.mjs`.

**Interfaces:** `plan()` puede devolver `after: null` (borrar) y `warnings`.

- [ ] Tests (rojo): quita `push: branches-ignore: [main]` de `ci.yml` y añade `branches: [develop, main]` a
  `pull_request` conservando `types`; es idempotente; con un `on:` que no reconoce no lo cambia y avisa; borra
  `pr-title.yml`; re-renderiza `guard-direct-push.yml`; en `tracker-sync.yml` cambia solo el `if` del job (conserva la
  clave del proyecto); `--apply` hace `git rm` del borrado.
- [ ] Implementar. `guard-direct-push.yml` entra en `MANAGED`.
- [ ] `node --test tests/scripts/sync.test.mjs` → pasa. Commit `feat(core): sync recorta disparadores`.

### Task 6: flujo, documentación y versión

**Files:** `plugins/core/commands/{apply,review}.md`; skills `ci-pipelines/references/workflows.md`,
`repo-standards/SKILL.md`, `handoff-docs/SKILL.md`, `engagement-bootstrap/references/client-yaml.md`,
`supply-chain/references/renovate-and-scanners.md`; `docs/GUIA*.md`, acuerdo (fila en §32); versiones.

- [ ] `/apply`: antes de cada PR hijo, `harness evidence run`, commitear el archivo y push. `/review`: sin cambios en el
  PR padre salvo que ya no se espera `pr-title`.
- [ ] Guía: flujo nuevo y orden de despliegue (sync → merge → promover a `main`).
- [ ] Versión 0.2.19. `HARNESS_REQUIRE_ACTIONLINT=1 npm test && npm run validate` → verde.
- [ ] Commit `docs(core): CI una vez por cambio y versión 0.2.19`.
