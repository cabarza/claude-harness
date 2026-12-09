# @@REPO@@

@@DESCRIPTION@@

- **Proyecto:** @@PROJECT@@. Tracker Jira `@@TICKET_KEY@@`. Specs, ADRs y runbooks en el repo hub `@@HUB_REPO@@`.
- **Flujo:** `feature/@@TICKET_KEY@@-<n>-<slug>` desde `develop`; hijos `…--<parte>`; toda integración por PR que mergea una persona.
- **Comandos:** `task verify` (lint, tipos y tests), `task verify:changed`, `task e2e`, `task build`. Gestor de paquetes: pnpm.
- **Commits:** Conventional Commits con `Refs: @@TICKET_KEY@@-<n>`. CHANGELOG y versión los gestiona release-please.
- **Tests:** cada escenario `SC-@@TICKET_KEY@@-<n>-<m>` de la propuesta tiene un test con ese ID en el nombre.
- **Prohibido:** secretos o datos reales en el repo, logs o fixtures; editar tests bloqueados (`.harness/locked-tests`).
