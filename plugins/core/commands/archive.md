---
description: Archiva el change ya mergeado y consolida sus specs en el hub
argument-hint: <TICKET>
---

Archiva el change `$ARGUMENTS` cuando todos sus PRs estén mergeados en `develop`.

1. Comprueba que no queden PRs abiertos del ticket con `gh pr list --search "<TICKET>" --state all`. Si queda alguno, detente.
2. En el hub de specs, crea la rama `feature/<TICKET>-archive` desde `develop`.
3. Archiva el change:
   - Mueve `openspec/changes/<TICKET>-<slug>/` a `openspec/changes/archive/<fecha>-<TICKET>-<slug>/`.
   - Integra sus escenarios en las specs vigentes de `openspec/specs/<capacidad>/`.
   - Si el CLI de OpenSpec está instalado, usa `openspec archive`.
4. Si hubo decisiones de arquitectura, agrega o actualiza el ADR correspondiente.
5. Commitea `docs(spec): archiva <TICKET>`, haz push y abre el PR hacia `develop`. Si la propuesta tiene `Tickets incluidos`, lístalos en el cuerpo del PR: `tracker-sync.yml` los mueve junto con el principal.
6. Comenta el ticket con `harness tracker comment`. El ticket pasa al estado final cuando se mergea este PR: lo hace `tracker-sync.yml` si el repo tiene la variable `TRACKER_DONE_STATE` (p. ej. `Done` o `Listo`); si no, lo mueve una persona. Si al cerrar aún no está desplegado donde lo usan los usuarios del hito, dilo en el comentario (§30 V4).
7. **Siguiente ticket.** Propón a la persona el siguiente ticket en orden de rebanadas verticales (§30): la próxima historia de usuario del hito actual. Si el backlog sigue ordenado por capas, dilo y ofrece reordenarlo con la skill `engagement-bootstrap` (`references/backlog-vertical.md`) en vez de proponer el siguiente cimiento.
