---
name: api-first
description: Usar cuando se crea o modifica una API HTTP o su contrato: openapi.yaml, contracts/, endpoints, DTOs, errores, paginación, versionado, codegen del cliente (openapi-typescript, orval) o fallos de Spectral u oasdiff. Keywords: OpenAPI 3.1, contract-first, RFC 9457 problem+json, cursor pagination, x-data-classification, breaking change, operationId.
---

# API contract-first (OpenAPI 3.1)

## Principio
El contrato se escribe y se revisa **antes** que el código, y es la única fuente: back implementa contra él y front consume el cliente generado. Si no está en el contrato, no existe.

## Cuándo
- Operación, parámetro, schema, código de respuesta o requisito de seguridad nuevo o modificado.
- Errores de Spectral u oasdiff en CI; regenerar el cliente TS del front.

## Cuándo no
- Eventos asíncronos (AsyncAPI): fase 3, `asyncapi-events`.
- Detalle de guards, DTOs y pipes de NestJS: `nestjs-conventions` / `nestjs-security`.

## Reglas
1. **Ubicación.** Con repos separados (§29), la fuente es `<proyecto>-back/contracts/openapi.yaml` (§29 P2). La CI lo publica como artefacto versionado; front genera su cliente desde ese artefacto, **nunca** desde una copia editada a mano. El contrato se edita en serie, nunca en paralelo (§21).
2. **`openapi: 3.1.x`**, schemas en `components/schemas`, `$ref` en vez de copiar. Gate: Spectral (`spectral:oas` + reglas PII del harness).
3. **`operationId` estable** en camelCase verbo+recurso (`listBudgets`). Renombrarlo es breaking para el cliente generado. Los tests se etiquetan con su operationId (§7).
4. **`x-change-id: <TICKET>-<slug>`** en toda operación nueva o modificada (trazabilidad §7).
5. **`security` explícito por operación.** Prohibido `security: []` salvo endpoints públicos justificados en la propuesta. Gate: `harness triage` sube a **alto** ante `security: []` o scopes modificados; Spectral marca personal/sensible sin `security`.
6. **`x-data-classification`** (`public | internal | personal | sensitive`) en **cada propiedad** de cada schema y en cada parámetro (en el objeto parameter). Gate: Spectral (warning en el piloto, error en fase 2, §5). Añadir `personal`/`sensitive` sube a tier alto (`harness triage`).
7. **Nada personal o sensible en query ni path** (quedan en logs, proxies e historial). Identificadores opacos (UUID) en path; filtros personales por body (`POST …/search`). Gate: Spectral.
8. **Errores RFC 9457.** Toda respuesta 4xx/5xx es `application/problem+json` con `type` (URI estable), `title`, `status`; `detail` sin datos personales ni trazas internas. Documenta 400/401/403/404/422/429 según aplique.
9. **Paginación por cursor** en colecciones: query `cursor` (opaco) + `limit` (con `maximum`), respuesta `{ items, nextCursor }`. Sin `offset` en colecciones que crecen.
10. **Versionado mayor en la ruta** (`/v1/…`). Cambios aditivos dentro de la versión; un breaking crea `/v2` o se negocia por expand/contract. Gate: `oasdiff breaking --fail-on ERR` en CI; un breaking es **tier alto** (§4).
11. **Límites en todo input:** `maxLength`, `maximum`, `maxItems`, `pattern`/`format`, `additionalProperties: false` en bodies de entrada (evita mass assignment, API3:2023).
12. **Codegen.** Front genera sus tipos/cliente TS desde el artefacto publicado (`dist/contracts/openapi.json` de `back`): el scaffold usa `openapi-typescript` (`pnpm api:gen`); orval es la opción prevista en §19 si se necesitan handlers MSW generados. El codegen propaga la clasificación como JSDoc/decorador para que Semgrep siga la PII (§5). El código generado no se edita.

## Patrón
```yaml
openapi: 3.1.0
info: { title: Acme API, version: 1.4.0 }
paths:
  /v1/budgets:
    get:
      operationId: listBudgets          # estable: el cliente generado depende de él
      x-change-id: PROJ-12-presupuesto-mensual        # trazabilidad al change
      security: [{ bearer: [budgets:read] }]   # por operación, nunca heredado implícito
      parameters:
        # en parámetros la clasificación va en el objeto parameter (regla Spectral harness-no-pii-in-params)
        - { name: cursor, in: query, x-data-classification: internal, schema: { type: string, maxLength: 200 } }
        - { name: limit, in: query, x-data-classification: public, schema: { type: integer, minimum: 1, maximum: 100, default: 20 } }
      responses:
        '200':
          description: Página de presupuestos del titular
          content:
            application/json:
              schema:
                type: object
                required: [items]
                properties:
                  items: { type: array, maxItems: 100, items: { $ref: '#/components/schemas/Budget' }, x-data-classification: personal }
                  nextCursor: { type: [string, 'null'], x-data-classification: internal }
        '401': { $ref: '#/components/responses/Problem' }
        '429': { $ref: '#/components/responses/Problem' }
components:
  securitySchemes:
    bearer: { type: http, scheme: bearer, bearerFormat: JWT }   # en 3.1 el array del requisito admite roles/scopes
  responses:
    Problem:
      description: Error RFC 9457
      content: { application/problem+json: { schema: { $ref: '#/components/schemas/Problem' } } }
  schemas:
    Budget:
      type: object
      additionalProperties: false
      required: [id, month, amount]
      properties:
        id: { type: string, format: uuid, x-data-classification: internal }
        month: { type: string, pattern: '^\d{4}-(0[1-9]|1[0-2])$', x-data-classification: personal }
        amount: { type: integer, minimum: 1, maximum: 100000000, description: Monto en unidades mínimas, x-data-classification: personal }
    Problem:
      type: object
      required: [type, title, status]
      properties:
        type: { type: string, format: uri-reference, x-data-classification: public }
        title: { type: string, x-data-classification: public }
        status: { type: integer, x-data-classification: public }
        detail: { type: string, x-data-classification: public }   # sin PII ni stack traces
        instance: { type: string, x-data-classification: internal }
```
El esquema de autenticación concreto (emisor, formato del token) lo define `nestjs-security`.

## Checklist de revisión
- [ ] Spectral sin errores; cada propiedad tiene `x-data-classification`.
- [ ] `oasdiff breaking` limpio, o breaking justificado con tier alto y plan `/v2`/expand-contract.
- [ ] Cada operación: `operationId` estable, `x-change-id`, `security` con scopes mínimos.
- [ ] Ningún param query/path con dato `personal`/`sensitive`.
- [ ] Errores como `application/problem+json`; 401/403/404/422/429 documentados donde aplican.
- [ ] Colecciones con cursor + `limit` acotado; inputs con límites y `additionalProperties: false`.
- [ ] Cliente del front regenerado desde el artefacto publicado, sin ediciones manuales.

## Errores comunes
| Error | Corrección |
|---|---|
| `GET /users?email=…` | `POST /v1/users/search` con el email en el body |
| Renombrar `operationId` "por estilo" | Es breaking para el cliente; mantén el nombre |
| `{ "error": "…" }` ad hoc | `application/problem+json` con `type` estable |
| Copiar `openapi.yaml` al repo front | Consumir el artefacto publicado por la CI de back |
| `offset`/`page` en tablas grandes | Cursor opaco + `limit` con `maximum` |
| Propiedad sin clasificar "porque es obvia" | Toda propiedad lleva `x-data-classification` |
| Quitar un campo de respuesta | Breaking: deprecar (`deprecated: true`) y retirar en la versión mayor |

## Referencias
- `references/gates.md`: reglas Spectral de PII, comandos oasdiff y publicación/codegen en CI.
- Skills: `secure-by-design`, `privacy-by-design`, `change-proposal`, `test-strategy` (validador OpenAPI y Schemathesis).
- Acuerdo §4, §5, §7, §19, §21, §29 P2.
