---
name: liquibase-migrations
description: Usar cuando se crea o revisa un changeset de Liquibase o se cambia el esquema PostgreSQL (tabla, columna, índice, constraint, seed E2E) o su pipeline. Keywords - liquibase, changelog, changeSet, rollback, preconditions, expand/contract, CREATE INDEX CONCURRENTLY, remarks, contexts, labels, formatted sql, --rollback, seeds/e2e, check:sql, updateSQL, rollback-to-tag, squawk, prisma db pull, migration, schema.
---

# Migraciones Liquibase (PostgreSQL)

## Principio
El repo con rol `schema` es el único dueño del esquema. Cada changeset es inmutable, reversible y se prueba en un Postgres efímero antes de tocar un ambiente real. Los cambios destructivos se hacen en dos releases (expand/contract).

**Formato por defecto: SQL con formato de Liquibase** (`--liquibase formatted sql`): un archivo `changelog/changes/NNNN-<slug>.sql` por cambio, que el maestro YAML incluye con `includeAll`. Es el SQL que se ejecuta, el que revisa squawk y el que lee una persona en el PR. Si el cliente ya usa XML o YAML, se adopta su formato (precedencia del perfil): las reglas son las mismas y la tabla de equivalencias está al final.

## Cuándo
- Crear, modificar o revisar archivos bajo `changelog/**`, `db/changelog/**` o `*changelog*.{sql,yaml,xml}`.
- Cambios de esquema que pide una spec (el PR de `liquibase` va **antes** que el de `back`).
- Seeds de E2E, contexts/labels, pipeline `validate`/`updateSQL`/`tag`/`update`/`rollback`.

## Cuándo no
- Modelo Prisma del back: se regenera con `prisma db pull` (ver nestjs-conventions).
- Roles, RLS, cifrado de columnas (postgres-data-protection, fase 2) o tuning de consultas (postgres-performance, fase 3).
- Ejecutar migraciones en ambientes remotos: lo hace el deploy (contenedor one-shot), nunca el agente.

## Reglas
1. **Nunca edites un changeset ya mergeado.** Corrige con uno nuevo. Gate: `harness triage` marca `liquibase-modificado` (tier alto); el checksum lo detecta `validate`.
2. **Todo changeset lleva `--rollback`** explícito: Liquibase nunca infiere el rollback de SQL. El archivo empieza con `--liquibase formatted sql`; sin esa cabecera Liquibase lo aplica como **un único changeset sin rollback**. Gate: `task check:sql` (CI), triage `liquibase-sin-rollback` / `liquibase-sql-sin-formato` y DB-proof (regla 10).
3. **`--changeset <author>:<KEY>-<n>-<nn>-<verbo-objeto> labels:<KEY>-<n>`**, `author` = equipo o persona, un cambio lógico por changeset. Archivo `NNNN-<slug>.sql` (correlativo, minúsculas). Gate: `check:sql` (formato e ids únicos).
4. **Preconditions** en todo cambio que dependa del estado: `--preconditions onFail:HALT onError:HALT` + `--precondition-sql-check expectedResult:<n> <consulta>`; `MARK_RAN` solo para objetos que pueden preexistir por diseño.
5. **Destructivo = expand/contract** (drop, rename, `modifyDataType`, NOT NULL): release N agrega y hace backfill; release N+1, ya sin lectores del objeto viejo, lo elimina. Nunca en un mismo PR. El hook pide confirmación (`ask`) y triage lo sube a tier alto: no lo repitas, cúmplelo.
6. **NOT NULL en tablas existentes:** `ADD CONSTRAINT … CHECK (col IS NOT NULL) NOT VALID` → `VALIDATE CONSTRAINT` (otro changeset) → `SET NOT NULL` → drop del CHECK. `ADD COLUMN … NOT NULL` sin `DEFAULT` sobre una tabla con datos es tier alto.
7. **Índices sobre tablas con datos:** `CREATE INDEX CONCURRENTLY IF NOT EXISTS` en un changeset con `runInTransaction:false`, un índice por changeset, rollback `DROP INDEX CONCURRENTLY IF EXISTS`. Gate: `check:sql` y squawk `require-concurrent-index-creation`.
8. **Cada columna nueva lleva `COMMENT ON COLUMN <tabla>.<col> IS '<clase>: <descripción>'`** en el mismo changeset, con clase `public|internal|personal|sensitive` (§5). Una columna `personal`/`sensitive` sube el PR a tier alto y exige bloque de datos. Gate: `check:sql` (exige el comentario con clase; que haya uno por columna lo revisa una persona).
9. **Contexts y labels:** DDL sin context (corre en todos); datos de referencia (catálogos) con context explícito que nombre los ambientes, p. ej. `context:"dev or staging or prod or e2e"`; seeds de prueba solo en `changelog/seeds/e2e/*.sql` con `context:e2e`, que **el maestro de prod no incluye** (los incluye `db.changelog-e2e.yaml`). Todo `INSERT`/`COPY` sin context hace fallar `check:sql`. `task db:update` falla sin `--contexts`.
10. **DB-proof antes del PR:** en Postgres efímero (compose o Testcontainers) correr `validate` → `update` → `rollback --tag=<base>` → `update`. Si el rollback no deja el esquema igual, el changeset no está listo. Gate: job `db-proof` de la CI.
11. **Lint SQL con squawk** sobre la salida de `update-sql` (`task sql`), que ya incluye las sentencias de Liquibase. Un hallazgo se corrige o se ignora con justificación en el PR.
12. **Solo BD local o efímera para el agente.** `liquibase update|rollback|tag|drop-all` contra una URL no local está bloqueado por hook; sin `--url` explícito pide confirmación.
13. **Deploy:** contenedor one-shot `liquibase tag <release>` + `update --contexts=<env>` antes de levantar `back` (§18). La imagen se fija por digest.
14. **Secuencia multirepo:** PR del repo `schema` mergeado y publicado → en el repo `api`, `prisma db pull` contra una BD migrada → PR del repo `api` con `Refs: <KEY>-<n>`. Todo PR de `liquibase` es tier medio como mínimo (P3).

## Patrón
Tabla nueva clasificada, índice concurrente y dato de referencia, todo reversible (`changelog/changes/0007-budget-currency.sql`):
```sql
--liquibase formatted sql

--changeset team-back:PROJ-42-01-add-budget-currency labels:PROJ-42
--preconditions onFail:HALT onError:HALT
--precondition-sql-check expectedResult:0 SELECT count(*) FROM information_schema.columns WHERE table_name = 'budget' AND column_name = 'currency'
-- Expand: columna nullable, sin bloqueo largo.
ALTER TABLE budget ADD COLUMN currency varchar(3);
COMMENT ON COLUMN budget.currency IS 'internal: código ISO 4217 del presupuesto';
--rollback ALTER TABLE budget DROP COLUMN currency;

--changeset team-back:PROJ-42-02-idx-budget-owner labels:PROJ-42 runInTransaction:false
-- Índice concurrente: fuera de transacción y solo uno por changeset.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_budget_owner_id ON budget (owner_id);
--rollback DROP INDEX CONCURRENTLY IF EXISTS idx_budget_owner_id;

--changeset team-back:PROJ-42-03-seed-currency labels:PROJ-42 context:"dev or staging or prod or e2e"
INSERT INTO currency (code, name) VALUES ('CLP', 'Peso chileno');
--rollback DELETE FROM currency WHERE code = 'CLP';
```
El maestro `changelog/db.changelog-master.yaml` incluye `changes/` con `includeAll` (orden alfabético: de ahí el prefijo `NNNN`). Comandos del pipeline y DB-proof en [references/pipeline.md](references/pipeline.md).

## Checklist de revisión
Resumen; la lista completa que carga `/review` está en [references/checklist-revision-bd.md](references/checklist-revision-bd.md).
- [ ] Ningún changeset existente modificado; ids únicos con el ticket.
- [ ] Rollback en cada changeset y DB-proof en verde.
- [ ] Destructivos partidos en expand/contract, con el release del contract anotado.
- [ ] `--liquibase formatted sql` y `task check:sql` en verde.
- [ ] Índices `CONCURRENTLY` + `runInTransaction:false`.
- [ ] `COMMENT ON COLUMN` con clasificación en cada columna nueva; bloque de datos si hay `personal`/`sensitive`.
- [ ] Seeds solo en `changelog/seeds/e2e/` con `context:e2e`; ningún `INSERT` sin context.
- [ ] squawk sin hallazgos abiertos; el PR de `back` referencia este cambio.

## Errores comunes
| Error | Corrección |
|---|---|
| Editar un changeset aplicado "porque era un typo" | Changeset nuevo; el checksum rompe `validate` en todos los ambientes |
| `renameColumn` directo | Columna nueva + backfill + lectura dual; drop en el release siguiente |
| `.sql` sin `--liquibase formatted sql` | Cabecera en la primera línea; sin ella es un único changeset sin rollback |
| Changeset sin `--rollback` "porque es un CREATE" | En SQL Liquibase nunca infiere el rollback: siempre explícito |
| `CREATE INDEX` sin `CONCURRENTLY` sobre tabla grande | `CONCURRENTLY` y `runInTransaction:false` |
| Varios `CONCURRENTLY` en un changeset | Uno por changeset: si falla a la mitad, el rollback queda ambiguo |
| `ADD COLUMN … NOT NULL` sin default | Nullable → backfill → CHECK `NOT VALID` → `VALIDATE` → `SET NOT NULL` |
| Seeds de prueba en el maestro de prod | `changelog/seeds/e2e/*.sql` con `context:e2e` |
| Columna sin clasificación | `COMMENT ON COLUMN t.c IS '<clase>: <descripción>'` |
| `prisma migrate` en el repo `api` para "arreglar" el esquema | El esquema solo cambia en el repo `schema`; el repo `api` hace `db pull` |
| Correr `update` desde el runner contra staging | Lo hace el contenedor one-shot del deploy |

## Si el cliente usa XML o YAML
Se adopta su formato; cada regla tiene su equivalente:

| SQL formateado (por defecto) | XML / YAML |
| --- | --- |
| `--changeset autor:id labels:… context:…` | `<changeSet id author labels context>` |
| `--rollback <sql>` | `<rollback>` (en `<sql>` siempre explícito) |
| `--preconditions onFail:HALT` + `--precondition-sql-check` | `<preConditions onFail="HALT">` |
| `runInTransaction:false` | `runInTransaction="false"` |
| `COMMENT ON COLUMN … IS '<clase>: …'` | `remarks="<clase>: …"` |
| `seeds/e2e/*.sql` con `context:e2e` | `changelog-e2e.xml` con `context="e2e"` |

`check:sql` solo valida `.sql`; con XML/YAML el gate de rollback es triage + DB-proof.

## Referencias
- [references/checklist-revision-bd.md](references/checklist-revision-bd.md): checklist de BD que usa `/review` y `db-migration-reviewer`.
- [references/pipeline.md](references/pipeline.md): Taskfile, DB-proof, squawk, contexts por ambiente y deploy one-shot.
- Skills relacionadas: nestjs-conventions (Prisma por introspección), privacy-by-design, container-deploy, test-strategy.
- Acuerdo §4 (triage), §5 (clasificación), §18 (deploy), §19 (datos de prueba), §29 P3.
