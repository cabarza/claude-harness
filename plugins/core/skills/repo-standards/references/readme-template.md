# Plantilla de README estándar

`harness readme-check` exige un único H1 y las secciones `##` de abajo (acepta alias en inglés y no distingue tildes ni mayúsculas). markdownlint corre en `ci.yml`.

```markdown
# <nombre-del-repo>

## Propósito
Qué resuelve el repo y para quién, en 2–4 líneas. Enlace al hub de specs si existe.

## Arquitectura y stack
Diagrama o lista corta: runtime, framework, BD, servicios externos. Enlace a ADRs.

## Requisitos
- Node (versión de `.nvmrc`/`engines`) y pnpm vía Corepack (`corepack enable`).
- Podman (rootless) o Docker Engine CE; Task (go-task).

## Inicio rápido
    task setup   # instala dependencias y hooks (lefthook)
    task dev     # levanta el entorno local con compose

## Comandos
| Comando | Qué hace |
|---|---|
| `task lint` | Linters y formato |
| `task test` | Unitarios e integración |
| `task verify` | Lo que corre la CI en el PR |
| `task e2e` | E2E sobre `compose.e2e.yaml` |
| `task build` | Imagen de contenedor |

## Variables de entorno
Solo nombres y propósito; los valores viven en el vault/secretos de CI.
| Nombre | Propósito | Obligatoria |
|---|---|---|
| `DATABASE_URL` | Conexión a PostgreSQL | sí |

## Pruebas
Pirámide, cómo correr cada nivel y dónde quedan los reportes JUnit.

## Despliegue
dev en push a `develop`, staging en tag `v*`, prod por PR de promoción de `deploy/envs/prod.lock`. Enlace al runbook.

## Versionado
Semver con release-please; `CHANGELOG.md` generado, nunca a mano.

## Contribución
Flujo git (`feature/<TICKET>-<slug>`, hijos `--<parte>`, `fix/` desde `main`), Conventional Commits con `Refs: <TICKET>`, toda integración por PR aprobado por una persona.

## Licencia y ownership
Licencia y equipo dueño (ver `CODEOWNERS`).
```

Notas:
- `.env.example` sí puede existir y listarse; `.env` nunca (hook de secretos).
- `readme-check` también alerta si detecta patrones de secretos en el README.
