# @@REPO@@

## Propósito

@@DESCRIPTION@@

## Arquitectura

<!-- Stack, dependencias con otros repos de @@PROJECT@@ y diagrama breve. Detalle en @@HUB_REPO@@. -->

## Requisitos

- Node.js (versión en `package.json` → `engines`) y pnpm (versión en `packageManager`)
- [Task](https://taskfile.dev)
- Podman (o Docker) para servicios locales y E2E

## Inicio rápido

```bash
pnpm install
task dev
```

## Comandos

| Comando | Qué hace |
| --- | --- |
| `task verify` | Lint, tipos y tests |
| `task verify:changed` | Lo mismo, solo sobre lo cambiado |
| `task e2e` | Pruebas E2E en un ambiente efímero |
| `task build` | Build de producción |

## Variables de entorno

Ver `.env.example`. Los valores reales nunca se versionan.

## Pruebas

Pirámide de tests por stack (unit, integración, E2E). Cada escenario `SC-@@TICKET_KEY@@-<n>-<m>` de la spec tiene su test.

## Despliegue

Build único por digest. Dev en cada push a `develop`, staging con tag `v*`, prod por PR de promoción. Ver los runbooks en @@HUB_REPO@@.

## Versionado

SemVer con release-please a partir de Conventional Commits. `CHANGELOG.md` se genera automáticamente.

## Contribución

Ramas `feature/@@TICKET_KEY@@-<n>-<slug>` desde `develop`. Toda integración es por PR aprobado por una persona.

## Licencia

@@LICENSE@@
