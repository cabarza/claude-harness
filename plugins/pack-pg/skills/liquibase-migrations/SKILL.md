---
name: liquibase-migrations
description: Usar cuando se crea o revisa un changeset de Liquibase o se cambia el esquema PostgreSQL (tabla, columna, índice, constraint, seed E2E) o su pipeline. Keywords - liquibase, changelog, changeSet, rollback, preconditions, expand/contract, CREATE INDEX CONCURRENTLY, remarks, contexts, labels, changelog-e2e.xml, updateSQL, rollback-to-tag, squawk, prisma db pull, migration, schema.
---

# Migraciones Liquibase (PostgreSQL)

## Principio
El repo con rol `schema` es el único dueño del esquema. Cada changeset es inmutable, reversible y se prueba en un Postgres efímero antes de tocar un ambiente real. Los cambios destructivos se hacen en dos releases (expand/contract).

## Cuándo
- Crear, modificar o revisar archivos bajo `db/changelog/**` o `*changelog*.{xml,yaml,sql}`.
- Cambios de esquema que pide una spec (el PR de `liquibase` va **antes** que el de `back`).
- Seeds de E2E, contexts/labels, pipeline `validate`/`updateSQL`/`tag`/`update`/`rollback`.

## Cuándo no
- Modelo Prisma del back: se regenera con `prisma db pull` (ver nestjs-conventions).
- Roles, RLS, cifrado de columnas (postgres-data-protection, fase 2) o tuning de consultas (postgres-performance, fase 3).
- Ejecutar migraciones en ambientes remotos: lo hace el deploy (contenedor one-shot), nunca el agente.

## Reglas
1. **Nunca edites un changeset ya mergeado.** Corrige con uno nuevo. Gate: `harness triage` marca `liquibase-modificado` (tier alto); el checksum lo detecta `validate`.
2. **Todo changeset lleva `<rollback>`** explícito (o vacío solo si es un `tag`/no-op justificado en comentario). Gate: triage `liquibase-sin-rollback` + DB-proof (regla 10).
3. **`id` = `<KEY>-<n>-<nn>-<verbo-objeto>`**, `author` = equipo o persona, un cambio lógico por changeset.
4. **Preconditions** en todo cambio que dependa del estado: `onFail="HALT"` por defecto; `MARK_RAN` solo para objetos que pueden preexistir por diseño.
5. **Destructivo = expand/contract** (drop, rename, `modifyDataType`, NOT NULL): release N agrega y hace backfill; release N+1, ya sin lectores del objeto viejo, lo elimina. Nunca en un mismo PR. El hook pide confirmación (`ask`) y triage lo sube a tier alto: no lo repitas, cúmplelo.
6. **NOT NULL en tablas existentes:** `ADD CONSTRAINT … CHECK (col IS NOT NULL) NOT VALID` → `VALIDATE CONSTRAINT` (otro changeset) → `SET NOT NULL` → drop del CHECK. `addColumn` NOT NULL sin `defaultValue` es tier alto (triage `liquibase-not-null`).
7. **Índices sobre tablas con datos:** `CREATE INDEX CONCURRENTLY IF NOT EXISTS` en un `<sql>` con `runInTransaction="false"`, un índice por changeset, rollback `DROP INDEX CONCURRENTLY IF EXISTS`. Gate: squawk `require-concurrent-index-creation`.
8. **Cada columna nueva lleva `remarks="<clase>: <descripción>"`**, con clase `public|internal|personal|sensitive` (§5). Una columna `personal`/`sensitive` sube el PR a tier alto y exige bloque de datos. Gate: validación de remarks en CI.
9. **Contexts y labels:** DDL sin context (corre en todos); datos de referencia (catálogos) con context explícito que nombre los ambientes, p. ej. `context="dev or staging or prod or e2e"`; seeds de prueba solo en `changelog-e2e.xml` con `context="e2e"`, que **el maestro de prod no incluye**. Todo `insert`/`loadData` sin context hace fallar la CI. `task db:update` falla sin `--contexts`.
10. **DB-proof antes del PR:** en Postgres efímero (compose o Testcontainers) correr `validate` → `update` → `rollback --tag=<base>` → `update`. Si el rollback no deja el esquema igual, el changeset no está listo. Gate: job `db-proof` de la CI.
11. **Lint SQL con squawk** sobre la salida de `update-sql` (no sobre el XML). Un hallazgo se corrige o se ignora con justificación en el PR.
12. **Solo BD local o efímera para el agente.** `liquibase update|rollback|tag|drop-all` contra una URL no local está bloqueado por hook; sin `--url` explícito pide confirmación.
13. **Deploy:** contenedor one-shot `liquibase tag <release>` + `update --contexts=<env>` antes de levantar `back` (§18). La imagen se fija por digest.
14. **Secuencia multirepo:** PR del repo `schema` mergeado y publicado → en el repo `api`, `prisma db pull` contra una BD migrada → PR del repo `api` con `Refs: <KEY>-<n>`. Todo PR de `liquibase` es tier medio como mínimo (P3).

## Patrón
Columna nueva clasificada + índice concurrente, ambos reversibles (`db/changelog/changes/PROJ-42.xml`):
```xml
<databaseChangeLog
    xmlns="http://www.liquibase.org/xml/ns/dbchangelog"
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
    xsi:schemaLocation="http://www.liquibase.org/xml/ns/dbchangelog
      http://www.liquibase.org/xml/ns/dbchangelog/dbchangelog-latest.xsd">

  <!-- Expand: columna nullable, sin bloqueo largo. -->
  <changeSet id="PROJ-42-01-add-budget-currency" author="team-back" labels="PROJ-42">
    <preConditions onFail="HALT">
      <tableExists tableName="budget"/>
      <not><columnExists tableName="budget" columnName="currency"/></not>
    </preConditions>
    <addColumn tableName="budget">
      <column name="currency" type="varchar(3)"
              remarks="internal: código ISO 4217 del presupuesto"/>
    </addColumn>
    <rollback>
      <dropColumn tableName="budget" columnName="currency"/>
    </rollback>
  </changeSet>

  <!-- Índice concurrente: fuera de transacción y solo uno por changeset. -->
  <changeSet id="PROJ-42-02-idx-budget-owner" author="team-back"
             labels="PROJ-42" runInTransaction="false">
    <sql>CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_budget_owner_id
         ON budget (owner_id);</sql>
    <rollback>
      <sql>DROP INDEX CONCURRENTLY IF EXISTS idx_budget_owner_id;</sql>
    </rollback>
  </changeSet>
</databaseChangeLog>
```
El archivo se incluye en `db/changelog/db.changelog-master.xml` con `<include file="changes/PROJ-42.xml" relativeToChangelogFile="true"/>`. Comandos del pipeline y DB-proof en [references/pipeline.md](references/pipeline.md).

## Checklist de revisión
Resumen; la lista completa que carga `/review` está en [references/checklist-revision-bd.md](references/checklist-revision-bd.md).
- [ ] Ningún changeset existente modificado; ids únicos con el ticket.
- [ ] Rollback en cada changeset y DB-proof en verde.
- [ ] Destructivos partidos en expand/contract, con el release del contract anotado.
- [ ] Índices `CONCURRENTLY` + `runInTransaction="false"`.
- [ ] `remarks` con clasificación en cada columna nueva; bloque de datos si hay `personal`/`sensitive`.
- [ ] Seeds solo en `changelog-e2e.xml` con context `e2e`; ningún insert sin context.
- [ ] squawk sin hallazgos abiertos; el PR de `back` referencia este cambio.

## Errores comunes
| Error | Corrección |
|---|---|
| Editar un changeset aplicado "porque era un typo" | Changeset nuevo; el checksum rompe `validate` en todos los ambientes |
| `renameColumn` directo | Columna nueva + backfill + lectura dual; drop en el release siguiente |
| `createIndex` sobre tabla grande | `<sql>` con `CONCURRENTLY` y `runInTransaction="false"` |
| Varios `CONCURRENTLY` en un changeset | Uno por changeset: si falla a la mitad, el rollback queda ambiguo |
| `addColumn` NOT NULL sin default | Nullable → backfill → CHECK `NOT VALID` → `VALIDATE` → `SET NOT NULL` |
| Seeds de prueba en el maestro de prod | `changelog-e2e.xml` con `context="e2e"` |
| Columna sin `remarks` | `remarks="<clase>: <descripción>"` |
| `prisma migrate` en el repo `api` para "arreglar" el esquema | El esquema solo cambia en el repo `schema`; el repo `api` hace `db pull` |
| Correr `update` desde el runner contra staging | Lo hace el contenedor one-shot del deploy |

## Referencias
- [references/checklist-revision-bd.md](references/checklist-revision-bd.md): checklist de BD que usa `/review` y `db-migration-reviewer`.
- [references/pipeline.md](references/pipeline.md): Taskfile, DB-proof, squawk, contexts por ambiente y deploy one-shot.
- Skills relacionadas: nestjs-conventions (Prisma por introspección), privacy-by-design, container-deploy, test-strategy.
- Acuerdo §4 (triage), §5 (clasificación), §18 (deploy), §19 (datos de prueba), §29 P3.
