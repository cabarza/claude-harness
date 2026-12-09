---
description: Ejecuta las oleadas de implementación del change (contrato → tests → implementación) con subagentes
argument-hint: <TICKET> [--parallel]
---

Implementa el change `$ARGUMENTS` según la propuesta aprobada en el hub de specs. Sigue el §21:
- **Como máximo 3 subagentes a la vez**, cada uno en su propio worktree (`isolation: worktree`).
- Contexto mínimo para cada uno: propuesta, contrato, sus rutas y sus SC.

**Precondiciones:** la propuesta existe y la aprobó una persona; si el tier es alto, el threat model está validado. Si falta algo, detente.

**Tier bajo:** un solo agente (tú) con TDD: primero el test que falla, después la implementación. Sin fan-out. Sigue en el paso 4.

**Tier medio o alto (oleadas):**
1. **Contrato (bloqueante).** Si el change toca la API, lanza `contract-author` en la rama `…--contrato` del repo productor. Cuando termine, una persona revisa y mergea el PR hijo → padre. Desde ese momento el contrato queda congelado.
2. **Tests.** Lanza `test-writer` por modo (`unit`, `int`, `e2e-web`, `e2e-mobile`).
   - Como máximo 3 en paralelo, solo si sus rutas son disjuntas. Sin `--parallel`, se ejecutan en secuencia.
   - Con la salida de cada uno, ejecuta `harness lock-tests add <archivos>` y commitea `.harness/locked-tests` en su rama.
3. **Implementación.** Lanza un `implementer` por hijo o capa, según los repos de `harness project` (`schema`, `api`, `app` web o móvil), cada uno en `feature/<TICKET>-<slug>--<parte>`.
   - Nunca en paralelo: el changelog maestro de Liquibase, `contracts/`, los lockfiles, `.github/workflows` ni los cambios de tier alto.
   - El orden lo marca la dependencia: `schema` → `api` → `app`.
4. **PRs.** Por cada hijo, abre un PR hijo → padre con `gh pr create --base feature/<TICKET>-<slug>`.
   - Título en Conventional Commits; cuerpo con `Refs: <TICKET>` y los SC que cubre.
   - **No mergeas.** Lo hace una persona (§28 U1).
5. **Resumen** en una tabla con estas columnas: hijo, rama, PR, tests (verde o rojo) y pendientes de cada subagente.

Si un subagente devuelve `pendientes` que cambian la spec, detén las oleadas y propón el ajuste de la propuesta a la persona.
