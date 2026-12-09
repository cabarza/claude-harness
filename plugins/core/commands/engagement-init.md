---
description: Inicia un engagement o proyecto (discovery, perfil, CLAUDE.md y scaffold con --greenfield)
argument-hint: <cliente> [--greenfield] [--tracker jira:<KEY>] [--repos <ruta>...]
---

Usa la skill `engagement-bootstrap`. Argumentos: `$ARGUMENTS`.

1. **Discovery determinista.** Lanza un subagente `Explore` (haiku) por cada repo, como máximo 3 en paralelo. No debe leer secretos. Debe reportar:
   - remotes, ramas y si existe `develop`;
   - stack y gestor de paquetes;
   - CI existente y linters;
   - ubicación del contrato;
   - si usa Liquibase o Flyway;
   - si hay README, CHANGELOG y Taskfile.
2. **Borrador de `profile.yaml`.** Incluye `client`, `root`, `regulated`, `git.remotes`, `git.protected_branches`, `isolation.allow_paths`, `tracker` (`type`, `url`) y `project`: `name`, `key` (la clave del tracker, que confirma la persona) y `repos` con el nombre real, rol, stack y ruta de cada repo descubierto. Valídalo con `harness project check`.
   - Muéstraselo a la persona. Ella lo guarda fuera de los repos (por ejemplo, `~/engagements/<cliente>/profile.yaml`) junto con el alias que exporta `HARNESS_PROFILE`.
3. **Credenciales del tracker.** Indica a la persona que cree `<config>/harness/secrets/jira.json`. Tú no lo lees ni lo escribes.
4. **Cambios por repo.** En cada repo, crea la rama `feature/<TICKET>-harness-bootstrap` (usa el ticket de preparación del proyecto) y agrega:
   - un `CLAUDE.md` de 100 líneas o menos con la responsabilidad del repo, los comandos `task`, las convenciones y los enlaces al hub;
   - con `--greenfield`, el scaffold con `harness scaffold --dest <repo>` (tipo, nombre y clave salen del perfil): README, `.gitignore`, Taskfile, lefthook, commitlint, release-please, workflows, Dockerfile/compose y plantilla de PR;
   - sin `--greenfield`, solo el footprint mínimo, adoptando las convenciones del cliente.
5. **Validación y PRs.** Ejecuta `harness readme-check` y `harness branch-check` en cada repo. Abre un PR por repo hacia `develop`. Si `develop` no existe, pide a la persona que la cree.
6. **Checklist humano** (§23), al final:
   - protección manual de ramas;
   - merge solo por squash;
   - borrado automático de ramas;
   - roles OIDC;
   - secretos de CI por nombre;
   - token fine-grained del agente;
   - tablero de Jira.
