# Pipeline de Liquibase (absorbe `liquibase-pipeline`)

Toda la lógica vive en el Taskfile y en contenedores fijados por digest; el YAML de CI solo llama a `task`. Los nombres de tareas son la convención del harness; ajústalos al Taskfile real del repo si difieren.

## Estructura del repo `schema` (Liquibase)
```
db/changelog/
  db.changelog-master.xml   # prod y todos los ambientes: solo DDL y datos de referencia
  changelog-e2e.xml         # incluye el maestro + seeds con context="e2e"
  changes/<KEY>-<n>.xml       # un archivo por ticket
  seeds/e2e/*.xml           # solo los incluye changelog-e2e.xml
compose.yaml                # Postgres efímero para DB-proof local
Taskfile.yml
```

## Etapas
| Etapa | Comando Liquibase | Dónde | Notas |
|---|---|---|---|
| Validar | `validate` | PR, local | Sintaxis, checksums, ids duplicados |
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
6. Repetir con `changelog-e2e.xml` y `--contexts=e2e` para validar los seeds.

## Reglas de contexts
- `task db:update` exige `--contexts`; sin él falla (evita que corran seeds por omisión).
- Ambientes: `dev`, `staging`, `prod`, `e2e`. Los seeds solo con `e2e`.
- La CI falla si un `insert`/`loadData` no tiene context.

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
