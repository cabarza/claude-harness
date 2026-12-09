# Pipeline de Liquibase (absorbe `liquibase-pipeline`)

Toda la lógica vive en el Taskfile y en contenedores fijados por digest; el YAML de CI solo llama a `task`. Los nombres de tareas son la convención del harness; ajústalos al Taskfile real del repo si difieren.

## Estructura del repo `schema` (Liquibase)
```
changelog/
  db.changelog-master.yaml  # prod y todos los ambientes: includeAll de changes/ (solo DDL y datos de referencia)
  db.changelog-e2e.yaml     # incluye el maestro + includeAll de seeds/e2e/
  changes/NNNN-<slug>.sql   # SQL formateado, un archivo por cambio
  seeds/e2e/NNNN-<slug>.sql # solo context:e2e; solo los incluye db.changelog-e2e.yaml
scripts/check-changesets.mjs  # task check:sql (y sus tests)
Dockerfile                  # Liquibase 5.x + driver PostgreSQL (lpm) + LIQUIBASE_SEARCH_PATH
compose.yaml                # Postgres efímero para DB-proof local
Taskfile.yml                # CTR: podman si existe, si no docker ($CTR lo fuerza)
```

## Etapas
| Etapa | Comando Liquibase | Dónde | Notas |
|---|---|---|---|
| Formato | `task check:sql` | PR, local | Cabecera, `--rollback`, ids, context, `CONCURRENTLY`, clasificación |
| Validar | `validate` | PR, local | Sintaxis, checksums, ids duplicados (necesita BD: usa la efímera) |
| Plan | `update-sql --contexts=<env>` | PR | La salida es el SQL que revisa squawk y se adjunta al PR (`task db:plan`) |
| Lint | `squawk <archivo.sql>` | PR | Sobre la salida de `update-sql` |
| DB-proof | `update` → `tag` → `rollback --tag` → `update` | PR (Postgres efímero) | Ver abajo |
| Tag | `tag <release>` | deploy | Punto de retorno antes de aplicar |
| Update | `update --contexts=<env>` | deploy (one-shot) | Nunca desde el runner contra una BD remota |
| Rollback | `rollback --tag=<release>` | manual por runbook | Lo decide una persona; preferir roll-forward con changeset nuevo |

En la documentación del acuerdo, "rollback-to-tag" es `rollback --tag=<tag>` en la CLI.

## DB-proof (PR)
1. Levantar Postgres efímero (`compose.yaml` con `COMPOSE_PROJECT_NAME` único y sin puerto fijo, o Testcontainers).
2. Aplicar el maestro de `main`/`develop` (estado base) y `tag base`.
3. `update` con la rama del PR.
4. `rollback --tag=base` y comparar el esquema contra el estado base (p. ej. `pg_dump --schema-only` antes y después, o `diff` de Liquibase).
5. `update` de nuevo: prueba que el rollback deja la BD re-migrable.
6. Repetir con `db.changelog-e2e.yaml` y `--contexts=e2e` para validar los seeds.

## Reglas de contexts
- `task db:update` exige `--contexts`; sin él falla (evita que corran seeds por omisión).
- Ambientes: `dev`, `staging`, `prod`, `e2e`. Los seeds solo con `e2e`.
- La CI (`check:sql`) falla si un `INSERT`/`COPY` no tiene context, o si un seed de `seeds/e2e/` no es `context:e2e`.

## Deploy (§18)
En el host, vía `aws ssm send-command` lanzado por el workflow (nunca por el agente):
1. Contenedor one-shot de Liquibase (imagen oficial fijada por digest) con el changelog del release: `tag <versión>` y `update --contexts=<env>`.
2. Si falla, el deploy se detiene y `back` no se actualiza.
3. Recién después, `compose pull && up -d` del `back` por digest y healthcheck.

Credenciales de BD: por variables de entorno inyectadas desde SSM/vault en el host. Nunca en el changelog, el Taskfile ni el repo.

## Coordinación con `back`
1. PR en el repo `schema` (tier medio mínimo) → merge por una persona.
2. En `back`: BD local migrada con ese changelog → `prisma db pull` → `prisma generate` → ajustes de código → PR con `Refs: <KEY>-<n>`.
3. En el deploy, Liquibase corre antes que `back`. En un contract (drop), el `back` que ya no usa el objeto debe estar desplegado **antes** del release que lo elimina.
