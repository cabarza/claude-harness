---
description: Crea la propuesta (change) de un ticket, su rama padre y la matriz de escenarios SC
argument-hint: <TICKET> [slug]
---

Prepara el change del ticket `$ARGUMENTS`. Usa la skill `change-proposal`. Si el change toca datos o seguridad, usa además `privacy-by-design` y `secure-by-design`.

0. **Proyecto.** Ejecuta `harness project --json` para conocer la clave y los repos (nombre, rol y ruta). No supongas nombres: si falta la configuración, pide a la persona que complete `project` en el perfil y detente.
1. **Ticket.** Ejecuta `harness tracker get <TICKET> --json`. Si falla por configuración, pide a la persona que la complete y detente.
   - **Capas.** Deduce qué capas toca el ticket (`schema`, `api`, `app`) a partir de sus labels de repo, sus subtareas (`harness tracker related <TICKET>`) y sus criterios de aceptación.
   - **Ticket de una sola capa.** Si toca una sola capa, avisa a la persona antes de crear ramas o archivos, y pregúntale cómo seguir (con la herramienta de preguntas si está disponible):
     1. **Seguir solo con este ticket:** vale para el esqueleto andante o un habilitador que la persona aprueba. El motivo queda en `Alcance`.
     2. **Buscar tickets relacionados y abordarlos juntos:** ve al paso 1b.
   - Para que la persona decida con datos, antes de preguntar nombra **la historia de usuario concreta** que necesita este ticket (búscala en el backlog del hub y en el tracker) y qué vería el usuario al terminar. Si propones juntarlo con otro ticket de la misma capa, eso no es una rebanada vertical: dilo.
   - Recomienda la opción 2, salvo que el ticket sea parte del esqueleto andante o que la historia que lo necesita esté bloqueada (dilo con el motivo).
   - Si la persona no responde, no sigas.
1b. **Tickets relacionados** (solo si la persona eligió buscarlos).
   - Ejecuta `harness tracker related <TICKET> --json` y, si el ticket tiene padre, también sobre el padre. Así obtienes subtareas, hermanos y enlaces.
   - Busca además la primera historia de usuario que necesita este ticket: en el backlog del hub de specs, o en el tracker por palabras clave.
   - Propón el conjunto como tabla: ticket, capa o repo, y por qué va junto. Marca como **ticket principal** la historia de usuario: su clave da el change-id, la rama y los `SC-*`.
   - Busca el conjunto más chico que llegue a algo que un usuario pueda usar (skill `change-proposal`, regla 11). No juntes tickets solo porque comparten épica.
   - Espera a que la persona confirme o ajuste el conjunto. Los demás tickets quedan en `Tickets incluidos` de la propuesta.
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
   - liberación: ambiente, visibilidad (todos, flag o piloto) y bloqueos;
   - **infraestructura y configuración** (§32 S1): recursos de OpenTofu que se crean o cambian, variables no secretas por ambiente y secretos (nombre, origen `generated` o `external`, ambientes), o `ninguna`. Si hay secretos, anótalos en `deploy/secrets.yaml` del repo que los usa (`harness secrets request` dice qué debe ingresar la persona). El despliegue a prod siempre lo aprueba una persona sobre el plan (§32 S7).
4. **Tier.** Estímalo con las señales de `harness triage` (§4) **sobre los archivos que el plan va a tocar**, no solo sobre el diff actual, que al proponer suele estar vacío. Por ejemplo, un workflow de CI (`pipeline`), un `secrets.*`, auth, un campo personal o un changeset destructivo dan tier alto. Ejecuta `harness triage --json` en cada repo afectado cuando haya diff y anota el tier en la propuesta. El tier solo sube.
   - **Tier alto:** agrega el threat model con la skill `threat-model` y detente hasta que una persona lo valide.
   - Un cambio en el repo `schema` es tier medio como mínimo, y su PR va antes que el del repo `api` (§29 P3).
5. **Valida y commit.** Ejecuta `harness intent check --change <carpeta del change>` y corrige hasta que pase. También valida el plan de hijos con el mismo parser que usa el merge bot: tabla legible, `--parte` por fila, repo y rutas declarados, y que cada escenario del plan exista en la propuesta y esté cubierto por algún hijo. En el hub, commitea `docs(spec): propuesta <TICKET>` con `Refs: <TICKET>` y haz push de la rama. Si hay tickets incluidos, `Refs:` los lista todos (`Refs: <TICKET>, <OTRO>`); lo mismo en los commits y PRs del change, para que `tracker-sync.yml` los actualice.
5b. **PR de la propuesta.** Abre un PR borrador de la rama padre del hub hacia `develop` (`gh pr create --draft --base develop`). El intent lo aprueba la persona con el label `intent-approved`; la CI valida y commitea `approval.json`. Puedes poner el label tú, pero solo tras su validación explícita: presenta el resumen (escenarios, tier, liberación, infraestructura y configuración, secretos pendientes), pregunta con la herramienta de preguntas si aprueba y, solo si confirma, ejecuta `gh pr edit <n> --add-label intent-approved` (el hook pide una segunda confirmación). Nunca lo pongas por tu cuenta, ni sin que la persona haya visto la propuesta, ni escribes `approval.json`: el hook lo bloquea.
6. **Tracker.** Ejecuta `harness tracker transition <TICKET> "<estado en curso>"` (el nombre depende del tablero, p. ej. "In Progress" o "En curso"; si no existe, el error lista los disponibles) y `harness tracker comment <TICKET> "Propuesta: <ruta>"`. Haz lo mismo con cada ticket incluido; en su comentario indica el ticket principal.
7. **Resumen para la persona,** en 10 líneas o menos: escenarios, tier, hijos, cómo llega al usuario y qué necesita aprobar antes de `/apply`: el intent (propuesta, escenarios, tier, liberación e infraestructura y configuración) con el label `intent-approved` en el PR de la propuesta. Sin esa aprobación, `/apply` no arranca.
