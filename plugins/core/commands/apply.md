---
description: Ejecuta las oleadas de implementación del change (contrato → tests → implementación) con subagentes
argument-hint: <TICKET> [--parallel]
---

Implementa el change `$ARGUMENTS` según la propuesta aprobada en el hub de specs. Sigue el §21:
- **Como máximo 3 subagentes a la vez**, cada uno en su propio worktree (`isolation: worktree`).
- Contexto mínimo para cada uno: propuesta, contrato, sus rutas y sus SC.

**Precondiciones:** ejecuta `harness intent verify --change <carpeta del change en el hub>`: la propuesta existe y una persona aprobó su intent (`intent-approved`). Si sale con error (falta la aprobación o el intent cambió después), detente y pide la aprobación; no edites la propuesta para "arreglarlo" en silencio, porque invalida la aprobación; si el tier es alto, el threat model está validado. Si falta algo, detente.

**Tier bajo:** un solo agente (tú) con TDD: primero el test que falla, después la implementación. Sin fan-out. Sigue en el paso 4.

**Tier medio o alto (oleadas):**
1. **Contrato (bloqueante).** Si el change toca la API, lanza `contract-author` en la rama `…--contrato` del repo productor. Cuando termine, con la evidencia del paso 4, el PR hijo → padre lo mergea el merge bot si `harness merge-gate` lo permite (§32 S2); si no, una persona. Desde ese momento el contrato queda congelado.
2. **Tests.** Lanza `test-writer` por modo (`unit`, `int`, `e2e-web`, `e2e-mobile`).
   - Como máximo 3 en paralelo, solo si sus rutas son disjuntas. Sin `--parallel`, se ejecutan en secuencia.
   - Los tests en rojo **no se pushean**: el pre-push corre `verify:changed` y fallaría a propósito (no se salta con `LEFTHOOK=0` ni `--no-verify`). Integra localmente cada rama de tests en la rama `--<parte>` del implementer, ejecuta `harness lock-tests add <archivos>` y commitea `.harness/locked-tests` ahí. El push de esa rama se hace cuando la implementación está en verde.
   - Si los tests no cargan por configuración (p. ej. Jest con paquetes ESM), arréglalo tú en la config antes de lanzar al implementer: no es parte de sus rutas.
3. **Implementación.** Lanza un `implementer` por hijo o capa, según los repos de `harness project` (`schema`, `api`, `app` web o móvil), cada uno en `feature/<TICKET>-<slug>--<parte>`.
   - Nunca en paralelo: el changelog maestro de Liquibase, `contracts/`, los lockfiles, `.github/workflows` ni los cambios de tier alto.
   - El orden lo marca la dependencia: `schema` → `api` → `app`.
4. **PRs.** Los PR hijo → padre no tienen CI en GitHub: antes de abrirlo (y tras cada commit nuevo), en la rama del hijo ejecuta `harness evidence run`, commitea `.harness/evidence/` y haz push. Sin evidencia vigente el bot no mergea. No la edites a mano. Luego, por cada hijo, abre un PR hijo → padre con `gh pr create --base feature/<TICKET>-<slug>`.
   - Título en Conventional Commits; cuerpo con `Refs: <TICKET>` y los SC que cubre.
   - **No mergeas.** Lo hace el merge bot cuando `harness merge-gate` da `merge` (intent aprobado, checks en verde, diff dentro del plan de hijos; el tier no bloquea); si da `human`, lo hace una persona (§32 S2). Para que el bot pueda comprobar el alcance, las rutas de cada hijo del plan deben ser exactas y tus commits no salirse de ellas.
5. **E2E local** (solo si el repo del front tiene `compose.e2e.yaml`). Con los hijos integrados en la rama padre, actualiza las ramas `feature/<TICKET>-<slug>` de cada repo y ejecuta `harness e2e run --change <TICKET>-<slug>` (necesita Docker; no corre en la CI). Si pasa, commitea `.harness/evidence/` en la rama padre de cada repo donde la escribió y haz push. Si falla, corrige en un PR hijo y repite: sin E2E en verde no se abre el PR a `develop`.
6. **Resumen** en una tabla con estas columnas: hijo, rama, PR, tests (verde o rojo) y pendientes de cada subagente.

Si un subagente devuelve `pendientes` que cambian la spec, detén las oleadas y propón el ajuste de la propuesta a la persona.

**Tests bloqueados que hay que cambiar** (p. ej. un test anterior contradice un SC nuevo):
1. Pide la aprobación a la persona con el motivo y la lista exacta de archivos y de cambios (p. ej. «solo la línea de la imagen en `test/support/minio.ts`»). Sin aprobación no lo tocas.
2. La aprobación cubre solo esos archivos y ese cambio. Si al hacerlo aparece otro test bloqueado que también hay que cambiar, o el cambio crece, detente y vuelve a pedir aprobación antes de tocarlo. Avisar después no basta.
3. Registra el cambio en la spec (en el hub, un `MODIFIED Requirements` en el change) y modifica el test. Déjalo en `.harness/locked-tests`: un test aprobado sigue bloqueado.
4. Fuera de la CI del PR, `harness test-integrity` lo informa como **pendiente** y no bloquea el push. Al abrir el PR, pide a la persona que ponga el label `spec-changed`. La CI del PR falla hasta que lo pone.
5. Nunca pones tú el label ni defines `HARNESS_LABELS`: el hook lo bloquea, porque sería aprobarte a ti mismo.

Los worktrees de los subagentes viven en `.claude/worktrees/` (ignorado por git). Nunca uses `git add -A` en la raíz mientras existan; bórralos (`git worktree remove`) cuando su rama esté integrada, antes de `/verify` (ESLint y otros linters los recorren).
