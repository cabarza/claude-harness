---
description: Verificación determinista del cambio actual (lint, tipos, tests, integridad y cobertura de escenarios)
argument-hint: [--e2e] [--base <rama>]
---

Verifica el cambio del repo actual solo con herramientas deterministas. No gastes tokens revisando el código a mano.

1. **Lint, tipos y tests.** Ejecuta `task verify:changed`. Si esa tarea no existe, usa `task verify`. Si el repo no tiene Taskfile, usa los scripts de `package.json` con `pnpm`.
2. **Integridad de tests.** Ejecuta `harness test-integrity`.
3. **Cobertura de escenarios.** Ejecuta `harness spec-coverage --specs <hub>/openspec --change <TICKET>-<slug> --reports <reportes JUnit>`.
   - El ticket sale de la rama actual.
   - Si las specs viven en un repo hub (§29), pasa su ruta, por ejemplo `../<proyecto>-docs/openspec`.
4. **Convenciones del repo.** Ejecuta `harness branch-check`. Si el repo tiene README, ejecuta también `harness readme-check`.
5. **E2E (solo con `--e2e`).** Ejecuta `task e2e`. Levanta el ambiente efímero `compose.e2e.yaml` y bájalo al terminar. Las E2E **nunca** corren en hooks.

Reporta una tabla con el check, su resultado y, si falló, las primeras líneas relevantes. Si algo falla, propone la corrección mínima. No desactives ni debilites tests para que pasen.
