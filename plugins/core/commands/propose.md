---
description: Crea la propuesta (change) de un ticket, su rama padre y la matriz de escenarios SC
argument-hint: <TICKET> [slug]
---

Prepara el change del ticket `$ARGUMENTS`. Usa la skill `change-proposal`. Si el change toca datos o seguridad, usa además `privacy-by-design` y `secure-by-design`.

0. **Proyecto.** Ejecuta `harness project --json` para conocer la clave y los repos (nombre, rol y ruta). No supongas nombres: si falta la configuración, pide a la persona que complete `project` en el perfil y detente.
1. **Ticket.** Ejecuta `harness tracker get <TICKET> --json`. Si falla por configuración, pide a la persona que la complete y detente.
   - **Rebanada vertical.** Si el ticket es de una sola capa y ningún usuario lo usa todavía (por ejemplo, integrar un ORM, un cliente generado o una cola), no sigas. Explica a la persona qué historia de usuario lo necesita primero y propón absorberlo en ella (skill `change-proposal`, regla 11). Sigue solo si la persona lo aprueba como habilitador o si es el esqueleto andante.
2. **Ramas.**
   - En cada repo de código afectado, crea la rama padre `feature/<TICKET>-<slug>` desde el `develop` remoto: `git fetch origin && git switch -c feature/<TICKET>-<slug> origin/develop`. Así no dependes de que el `develop` local esté al día. El slug va en kebab-case, de 5 palabras o menos.
   - Valida el nombre con `harness branch-check --branch <rama> --base develop`.
   - Si el proyecto tiene repo con rol `specs` (`harness project repos --role specs`), usa ahí la misma rama.
3. **Propuesta.** Escribe `openspec/changes/<TICKET>-<slug>/proposal.md` en el repo `specs` (o en el repo afectado si no hay hub), en 1 página o menos. Debe incluir:
   - problema y alcance;
   - escenarios WHEN/THEN con ID `SC-<TICKET>-<n>`;
   - bloque de datos (5 líneas, o `N/A: no toca datos personales`);
   - contrato afectado;
   - plan de hijos por repo y capa, con rutas disjuntas;
   - liberación: ambiente, visibilidad (todos, flag o piloto) y bloqueos.
4. **Tier.** Ejecuta `harness triage --json` en cada repo afectado (tras un primer borrador si hace falta) y anota el tier en la propuesta.
   - **Tier alto:** agrega el threat model con la skill `threat-model` y detente hasta que una persona lo valide.
   - Un cambio en el repo `schema` es tier medio como mínimo, y su PR va antes que el del repo `api` (§29 P3).
5. **Commit.** En el hub, commitea `docs(spec): propuesta <TICKET>` con `Refs: <TICKET>` y haz push de la rama.
6. **Tracker.** Ejecuta `harness tracker transition <TICKET> "<estado en curso>"` (el nombre depende del tablero, p. ej. "In Progress" o "En curso"; si no existe, el error lista los disponibles) y `harness tracker comment <TICKET> "Propuesta: <ruta>"`.
7. **Resumen para la persona,** en 10 líneas o menos: escenarios, tier, hijos, cómo llega al usuario y qué necesita aprobar antes de `/apply`.
