# @@TICKET_KEY@@-<n>: <título>

**Tier:** bajo | medio | alto (de `harness triage`) · **Repos:** back, liquibase, front, landing · **Tickets incluidos:** ninguno

## Problema

<!-- Qué y por qué, en 3 líneas o menos. -->

## Alcance

- Incluye:
- No incluye:

## Escenarios

- **SC-@@TICKET_KEY@@-<n>-1:** WHEN … THEN …
- **SC-@@TICKET_KEY@@-<n>-2:** WHEN … THEN …

## Datos personales

1. Datos y clasificación:
2. Finalidad y base legal:
3. Minimización:
4. Retención y borrado:
5. Exposición:

<!-- O una sola línea: N/A: no toca datos personales -->

## Contrato

<!-- Operaciones nuevas o modificadas (operationId), ¿breaking? -->

## Liberación

- Ambiente:
- Visibilidad: <!-- todos, flag `<nombre>` o grupo piloto -->
- Bloqueos:

## Plan de hijos

| Hijo | Repo / capa | Rutas | Escenarios | Depende de |
| --- | --- | --- | --- | --- |
| `--esquema` | liquibase | `changelog/changes/` | SC-…-1 | — |
| `--api` | back | `src/<modulo>/` | SC-…-1, SC-…-2 | --esquema |
| `--app` | front | `app/<ruta>/` | SC-…-2 | --api |
