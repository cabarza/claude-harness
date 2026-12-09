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
5. Commitea `docs(spec): archiva <TICKET>`, haz push y abre el PR hacia `develop`.
6. Comenta el ticket con `harness tracker comment`. El paso a Done lo hace el merge (vía `tracker-sync.yml`) o una persona.
