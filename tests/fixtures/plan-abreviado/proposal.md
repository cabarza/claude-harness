# ABC-117: Registro con link mágico
**Tier:** alto · **Ticket:** ABC-117

## Problema
Un visitante no puede crear cuenta.

## Alcance
- Incluye: pedir y verificar un link por email.

## Escenarios
- **SC-ABC-117-1:** WHEN se pide link válido THEN 202.
- **SC-ABC-117-2:** WHEN el email es inválido THEN 422.
- **SC-ABC-117-3:** WHEN el link vence THEN 410.
- **SC-ABC-117-4:** WHEN se verifica un link válido THEN 200 con sesión y consentimientos guardados.
- **SC-ABC-117-5:** al pedir un link se purgan los vencidos.
- **SC-ABC-117-6:** la app muestra el formulario.

## Datos personales
- email: personal; finalidad: autenticación; base: consentimiento.

## Contrato
- Nuevas: POST /auth/link.

## Liberación
- Ambiente: dev

## Infraestructura y configuración
ninguna

## Plan de hijos

Los escenarios van abreviados, como los escribe el agente en la práctica.

| Hijo | Repo / capa | Rutas | Escenarios | Depende de |
| --- | --- | --- | --- | --- |
| `--esquema` | liquibase | `changelog/changes/` | SC-4, 5 | — |
| `--api` | back | `contracts/`, `src/auth/` | SC-1 a 4 | --esquema |
| `--app` | front | `src/app/` | SC-6 | --api |
