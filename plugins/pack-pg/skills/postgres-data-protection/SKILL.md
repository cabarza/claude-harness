---
name: postgres-data-protection
description: Usar cuando una tabla PostgreSQL guarda datos personales o financieros, o cuando se crean o revisan roles, permisos, RLS, cifrado de columnas o purgado por retención. Keywords - GRANT, REVOKE, role, least privilege, row level security, RLS, CREATE POLICY, BYPASSRLS, set_config, pgcrypto, field encryption, HMAC, retention, purge, pg_stat_statements, log_statement, personal, sensitive.
---

# Protección de datos en PostgreSQL

## Principio
La base es la última barrera. Si un endpoint olvida un filtro o alguien inyecta SQL, los permisos, las políticas y el cifrado limitan lo que se puede leer.

## Cuándo
- Tabla o columna nueva `personal` o `sensitive`.
- Alta de un servicio que se conecta a la base, o cambio de roles y permisos.
- Datos que se borran o anonimizan al vencer su plazo.

## Cuándo no
- Forma del changeset, rollback, índices: `liquibase-migrations`. Todo lo de aquí se entrega con esas reglas.
- Qué se puede recoger, base legal y plazo: `privacy-by-design`. Aquí se aplica lo ya decidido.
- Autorización en la API: `nestjs-security`. RLS la refuerza, no la reemplaza.

## Reglas
1. **Un rol por uso.** Dueño y migraciones (`<app>_owner`, solo el contenedor de Liquibase), aplicación (`<app>_api`), purgado (`<app>_purge`) y lectura (`<app>_readonly`, si hace falta). La aplicación **nunca** se conecta como dueño ni como superusuario: el dueño y quien tiene `BYPASSRLS` se saltan RLS sin aviso.
2. **Los roles son del servidor, no de la base.** Los crea la infraestructura, con la contraseña desde el gestor de secretos. Los changesets solo tienen `GRANT`, `REVOKE` y políticas. Nunca una contraseña en un changeset.
3. **Permisos explícitos por tabla**, en el changeset que la crea, y solo las operaciones que se usan. Sin `GRANT ALL` ni `ALTER DEFAULT PRIVILEGES` para la aplicación: una tabla nueva quedaría abierta sin que nadie lo decida. Una bitácora recibe `SELECT, INSERT`, sin `UPDATE` ni `DELETE`.
4. **RLS en las tablas con datos de una persona o de un tenant.** `ENABLE ROW LEVEL SECURITY` y una política por operación, con `TO <rol>`. Sin política que aplique, no se ve ninguna fila.
5. **Identidad por transacción.** `set_config('app.user_id', <id>, true)` dentro de la misma transacción que la consulta. Con `false`, el valor queda en la conexión del pool y lo hereda la siguiente petición.
6. **`NULLIF(current_setting('app.user_id', true), '')` en la política.** Una conexión reutilizada devuelve `''`, no `NULL`, y la conversión a `uuid` falla.
7. **`FORCE ROW LEVEL SECURITY` solo si el dueño también debe quedar sujeto.** Un backfill de Liquibase como dueño afectaría 0 filas sin dar error. Con la regla 1 no hace falta.
8. **Vistas con `security_invoker = true`** (PostgreSQL 15 o superior). Sin eso la vista lee con los permisos de su dueño y se salta RLS. Las funciones `SECURITY DEFINER` son tier alto y fijan `search_path`.
9. **Cifra en la aplicación los campos `sensitive`** cuya exposición causa daño directo, con cifrado autenticado (AES-256-GCM), nonce aleatorio, identificador de llave junto al valor y la llave fuera de la base. `pgcrypto` recibe la llave dentro del SQL: puede quedar en logs y en `pg_stat_activity`. Lo que se suma, ordena o filtra en SQL (montos) no se cifra por campo: disco cifrado, RLS y permisos, y se anota en el bloque de datos.
10. **Búsqueda exacta sobre un campo cifrado:** columna aparte con HMAC-SHA-256 y llave propia. Un hash sin llave de un teléfono o un RUT se revierte probando todos los valores.
11. **Purgado con rol propio, por lotes y probado.** Una política que solo le muestra lo vencido limita el daño de un error en el job. Incluye las copias derivadas y anota que los respaldos conservan el dato hasta que vencen.
12. **Fuera de los logs.** Consultas siempre parametrizadas; `log_parameter_max_length = 0` y `log_parameter_max_length_on_error = 0`. `log_statement = all` nunca en un ambiente con datos reales. Los mensajes de error de restricciones incluyen valores: no se devuelven al cliente.
13. **Conexión cifrada y verificada** (`sslmode=verify-full`) en todo ambiente remoto.

## Patrón
Tabla con dueño, permisos mínimos, RLS y purgado (`changelog/changes/0012-movement.sql`). Los roles ya existen:
```sql
--liquibase formatted sql

--changeset team-back:PROJ-60-01-create-movement labels:PROJ-60
--preconditions onFail:HALT onError:HALT
--precondition-sql-check expectedResult:2 SELECT count(*) FROM pg_roles WHERE rolname IN ('acme_api', 'acme_purge')
CREATE TABLE movement (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  amount numeric(14, 2) NOT NULL,
  expires_at timestamptz NOT NULL
);
COMMENT ON COLUMN movement.id IS 'internal: identificador';
COMMENT ON COLUMN movement.owner_id IS 'personal: titular del movimiento';
COMMENT ON COLUMN movement.amount IS 'sensitive: monto del movimiento';
COMMENT ON COLUMN movement.expires_at IS 'internal: fin del plazo de retención';
CREATE INDEX idx_movement_owner_id ON movement (owner_id);
CREATE INDEX idx_movement_expires_at ON movement (expires_at);
--rollback DROP TABLE movement;

--changeset team-back:PROJ-60-02-protect-movement labels:PROJ-60
ALTER TABLE movement ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON movement TO acme_api;
GRANT SELECT, DELETE ON movement TO acme_purge;
CREATE POLICY movement_owner_select ON movement FOR SELECT TO acme_api
  USING (owner_id = (SELECT NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY movement_owner_insert ON movement FOR INSERT TO acme_api
  WITH CHECK (owner_id = (SELECT NULLIF(current_setting('app.user_id', true), '')::uuid));
CREATE POLICY movement_expired_select ON movement FOR SELECT TO acme_purge USING (expires_at < now());
CREATE POLICY movement_expired_delete ON movement FOR DELETE TO acme_purge USING (expires_at < now());
--rollback DROP POLICY movement_expired_delete ON movement;
--rollback DROP POLICY movement_expired_select ON movement;
--rollback DROP POLICY movement_owner_insert ON movement;
--rollback DROP POLICY movement_owner_select ON movement;
--rollback REVOKE ALL ON movement FROM acme_purge, acme_api;
--rollback ALTER TABLE movement DISABLE ROW LEVEL SECURITY;
```
Consulta desde Prisma, con la identidad en la misma transacción:
```ts
const [, movements] = await prisma.$transaction([
  prisma.$executeRaw`SELECT set_config('app.user_id', ${userId}, true)`,
  prisma.movement.findMany({ take: 50 }),
]);
```
Job de purgado, como `acme_purge`; se repite hasta que borra 0:
```sql
DELETE FROM movement WHERE id IN (SELECT id FROM movement WHERE expires_at < now() LIMIT 1000);
```

**Activar RLS en una tabla que ya se usa** corta el acceso a todo lo que no fije la identidad. Va en dos releases: primero la aplicación fija `app.user_id` en todas sus consultas; después, el changeset activa RLS.

## Pruebas
Contra un Postgres real (Testcontainers) y **conectadas con el rol de la aplicación**: como dueño, todas pasan aunque la política esté mal.
- Un titular no ve ni inserta filas de otro.
- Sin identidad fijada: 0 filas, también en una conexión que ya se usó.
- `acme_api` no puede borrar; `acme_purge` borra lo vencido y no ve lo vigente.

## Checklist de revisión
- [ ] La aplicación no se conecta como dueño, superusuario ni con `BYPASSRLS`.
- [ ] Cada tabla nueva tiene sus `GRANT` mínimos; ninguna contraseña en el changelog.
- [ ] RLS con política por operación en tablas de una persona o tenant; vistas con `security_invoker`.
- [ ] La identidad se fija con `set_config(…, true)` en la misma transacción.
- [ ] Campos `sensitive` cifrados en la aplicación, o el motivo de no hacerlo en el bloque de datos.
- [ ] Retención con job por lotes y prueba.
- [ ] Las pruebas usan el rol de la aplicación.

## Errores comunes
| Error | Corrección |
|---|---|
| "RLS está activo", pero la aplicación usa el rol dueño | Rol propio para la aplicación |
| `SET app.user_id = …` en la conexión | `set_config(…, true)` dentro de la transacción |
| Quitar el filtro por titular "porque ya está RLS" | Se mantienen los dos |
| `GRANT ALL ON ALL TABLES` | Permisos por tabla y operación |
| `pgp_sym_encrypt(valor, 'llave')` | Cifrar en la aplicación |
| `DELETE` de todo lo vencido de una vez | Lotes: evita bloqueos largos |

## Referencias
- Skills: `liquibase-migrations`, `privacy-by-design`, `nestjs-security`, `threat-model`, `test-strategy`.
- Acuerdo §5 (clasificación), §7, §29 P9 (datos financieros).
