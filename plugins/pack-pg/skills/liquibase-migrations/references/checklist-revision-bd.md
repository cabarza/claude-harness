# Checklist de revisión de BD (Liquibase + PostgreSQL)

La usan `/review` y el subagente `db-migration-reviewer` cuando el diff toca un changelog. Cada ítem que falla es un finding con severidad.

## Bloqueantes (tier alto si fallan)
- [ ] **Inmutabilidad:** ningún changeset existente cambió (ni `id`, ni `author`, ni contenido). Los arreglos van en changesets nuevos.
- [ ] **Formato:** cada `.sql` empieza con `--liquibase formatted sql` (si no, es un único changeset sin rollback) y `task check:sql` está en verde.
- [ ] **Rollback:** cada changeset tiene `--rollback` (o `<rollback>` en XML/YAML) que deja el esquema como estaba. En SQL Liquibase nunca lo infiere.
- [ ] **DB-proof en verde:** `validate` → `update` → `rollback --tag` → `update` en Postgres efímero.
- [ ] **Expand/contract:** ningún `drop*`, `renameColumn`, `renameTable`, `modifyDataType` ni NOT NULL sobre un objeto que el código desplegado todavía lee o escribe. El PR indica en qué release se hace el contract.
- [ ] **Sin DML masivo sin filtro:** ni `DELETE`/`UPDATE` sin `WHERE`, ni `TRUNCATE`.
- [ ] **Clasificación:** cada columna nueva tiene `COMMENT ON COLUMN … IS '<public|internal|personal|sensitive>: …'` (o `remarks` en XML/YAML), una por columna. Si hay `personal`/`sensitive`, el PR trae bloque de datos (§5) y la spec justifica la minimización.
- [ ] **Seeds aislados:** ningún `INSERT`/`COPY` con datos de prueba fuera de `changelog/seeds/e2e/` (`context:e2e`); todos con context. Sin datos reales.

## Bloqueos y disponibilidad
- [ ] Índices sobre tablas existentes con `CREATE INDEX CONCURRENTLY IF NOT EXISTS`, `runInTransaction:false`, uno por changeset.
- [ ] Un índice `CONCURRENTLY` que falla queda `INVALID`: el rollback o un changeset posterior lo elimina antes de reintentar.
- [ ] FKs nuevas sobre tablas con datos: `NOT VALID` + `VALIDATE CONSTRAINT` en changeset separado.
- [ ] NOT NULL: CHECK `NOT VALID` → `VALIDATE` → `SET NOT NULL` → drop del CHECK.
- [ ] Cambios de tipo que reescriben la tabla (`modifyDataType` a un tipo no compatible) van por columna nueva + backfill.
- [ ] Backfills grandes en lotes, idempotentes y fuera del changeset de DDL.
- [ ] Cuando aplique, `lock_timeout`/`statement_timeout` acotados para que un DDL no quede esperando indefinidamente.

## Diseño
- [ ] Nombres en `snake_case`, tablas en singular o plural según la convención ya usada en el repo (no mezclar).
- [ ] PK explícita; FKs con índice en la columna referenciante.
- [ ] Tipos: `text`/`varchar(n)` con razón, `timestamptz` para instantes, `numeric` para dinero (nunca `float`), `uuid` o `bigint identity` según convención.
- [ ] Constraints de dominio (`CHECK`, `UNIQUE`) en la BD, no solo en el back.
- [ ] Preconditions con `onFail:HALT` salvo justificación.

## Pipeline y multirepo
- [ ] squawk sobre `update-sql` sin hallazgos abiertos (o ignorados con justificación).
- [ ] El archivo nuevo está en la carpeta correcta (`changes/` para todos los ambientes, `seeds/e2e/` solo E2E) y su prefijo `NNNN` lo ordena después de los existentes.
- [ ] Labels con el ticket (`<KEY>-<n>`) para poder filtrar.
- [ ] Existe (o está planificado y enlazado) el PR de `back` que hace `prisma db pull` después del merge.
- [ ] Nada en el PR ejecuta Liquibase contra un ambiente remoto; eso lo hace el deploy.
