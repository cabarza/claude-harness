# Gates del contrato: Spectral, oasdiff, publicación y codegen

## 1. Spectral: reglas de PII (§5)

El ruleset del scaffold está en `plugins/core/templates/nest/.spectral.yaml` y es la fuente; no lo copies aquí. Severidad `warn` durante el piloto; pasa a `error` en la fase 2 (§5).

| Regla del scaffold | Qué comprueba | §5 |
|---|---|---|
| `harness-property-classified` | Toda propiedad de schema tiene `x-data-classification` | schema nuevo sin clasificar |
| `harness-classification-values` | Solo `public, internal, personal, sensitive` | taxonomía |
| `harness-no-pii-in-params` | Parámetros de query/path sin `personal`/`sensitive` (clasificación en el objeto parameter) | PII en query/path |
| `harness-operation-id` | Toda operación tiene `operationId` | trazabilidad |

**Falta en el scaffold** la regla "personal/sensitive en una operación sin `security`" de §5. Mientras no exista, la cubren `harness triage` (sube a alto ante `security: []`) y la revisión. Boceto de función custom para añadirla (`functionsDir` + `functions: [piiRequiresSecurity]` y una regla con `given: "$"`):

```js
// spectral-functions/piiRequiresSecurity.js
const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'options', 'head', 'trace'];
const hasPii = (node, seen = new Set()) => {
  if (!node || typeof node !== 'object' || seen.has(node)) return false;
  seen.add(node);
  if (['personal', 'sensitive'].includes(node['x-data-classification'])) return true;
  return Object.values(node).some((v) => hasPii(v, seen));
};
export default function piiRequiresSecurity(doc) {
  const out = [];
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const m of METHODS) {
      const op = item?.[m];
      if (!op) continue;
      const sec = op.security ?? doc.security ?? [];           // security efectiva
      const empty = sec.length === 0 || sec.every((r) => Object.keys(r).length === 0);
      if (empty && hasPii({ req: op.requestBody, res: op.responses, params: op.parameters })) {
        out.push({ message: `${m.toUpperCase()} ${path} expone datos personal/sensitive sin security`, path: ['paths', path, m] });
      }
    }
  }
  return out;
}
```

Local: `task contract:lint` (o `pnpm contract:lint`) en `piggy-bank-back`.

## 2. oasdiff: breaking changes

Compara contra el contrato de la base del PR (no contra una copia local):

Local: `task contract:diff` del scaffold de `back` (extrae `contracts/openapi.yaml` de la base con `git show` y corre `oasdiff breaking … --fail-on ERR` en contenedor). Para el cuerpo del PR, `oasdiff changelog <base> <head>`.

- `ERR` = breaking: tier **alto** (§4), threat model si toca seguridad, y plan de versión mayor o expand/contract.
- `WARN` (p. ej. deprecaciones) se revisa en el PR; no bloquea.
- La imagen de oasdiff debe ir fijada por digest como el resto de herramientas de CI (§11); en el Taskfile del scaffold hoy va sin tag ni digest.

## 3. Publicación del contrato (§11 etapa 4, §29 P2)

- Solo la CI de `piggy-bank-back` publica, en el merge a `main`, con versión semver.
- El contrato se publica **antes** que los consumidores.
- El mecanismo concreto (paquete npm privado, asset de release) lo define `ci-pipelines`; el agente no publica nada (los hooks deniegan releases y push de tags).

## 4. Codegen en front

`back` empaqueta el contrato (`pnpm contract:bundle` → `dist/contracts/openapi.json`, con Redocly) y la CI lo publica. `front` lo descarga con versión fijada en `contracts/openapi.json` y genera:

```bash
pnpm api:gen     # scaffold expo: openapi-typescript ./contracts/openapi.json -o src/api/schema.d.ts
```

- Lo generado no se edita a mano; la CI lo regenera y compara (`git diff --exit-code`) para detectar desincronización.
- Si hacen falta handlers MSW generados para tests de componentes, §19 prevé orval (`mock: true`); es una decisión del repo `front` que no debe duplicar el cliente.
- La clasificación se propaga como JSDoc (`@pii personal`) para que Semgrep siga la taint (§5). Si el generador no la emite, se añade con un post-proceso del codegen, no a mano.
