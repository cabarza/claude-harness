---
name: test-strategy
description: Usar cuando se planifican o escriben tests de un change, se decide qué nivel cubre cada escenario SC-*, falla spec-coverage o test-integrity, hay tests flaky, mutation score bajo o datos de prueba. Keywords: test pyramid, Jest, Vitest, jest-expo, RNTL, Testcontainers, Supertest, Stryker, mutation testing, flaky, quarantine, locked tests, test-writer, seeds.
---

# Estrategia de pruebas

## Principio
QA 100 % automático (§19): cada escenario `SC-*` tiene al menos un test **no trivial** que corrió y pasó. Los tests los escribe quien no implementa, se fijan en rojo y solo cambian si cambia la spec.

## Cuándo
- `/apply` oleada 2 (`test-writer`): decidir nivel y escribir los tests en rojo de cada SC.
- Fallos de `harness spec-coverage`, `harness test-integrity`, mutation o tests flaky en CI.
- Datos de prueba, seeds o configuración de runners (Jest, Vitest, Stryker).

## Cuándo no
- Pasar un SC a Playwright o Maestro: `e2e-from-spec`.
- Convenciones de código por stack: `nestjs-conventions`, `react-conventions`, `rn-conventions`.

## Reglas
1. **El ID SC va en el nombre del test** (`it('SC-PROJ-12-2 rechaza monto 0', …)`) y cada runner emite **JUnit XML**. Gate: `harness spec-coverage` = 100 % en la CI del PR padre; busca el ID en `name`/`classname` de los `<testcase>` y exige al menos uno en verde.
2. **Con hub de specs, la spec está en otro repo** (§29 P1): `harness spec-coverage --change <KEY>-<n>-<slug> --reports <dir>` toma el repo con rol `specs` del perfil (`harness project specs`). En CI, sin perfil, pasa `--specs <checkout del hub>/openspec`.
3. **Nivel más bajo que prueba el THEN.** Regla de negocio ⇒ unit; contrato, authz, BD ⇒ integración; recorrido de usuario ⇒ E2E. Un SC de authz (401/403/404) siempre tiene test de integración con dos usuarios.
4. **Pirámide por stack** (§19, §28 U5):

   | Stack | Unit | Integración | E2E |
   |---|---|---|---|
   | NestJS (`back`) | Jest (o Vitest si el repo ya lo usa) | Supertest + Testcontainers Postgres con esquema aplicado por Liquibase + validador de respuestas OpenAPI | Playwright vía web |
   | Expo (`front`, nativo) | jest-expo + React Native Testing Library + MSW (handlers tipados con el cliente generado) | — | Maestro Android |
   | Expo web / React | Vitest + Testing Library + MSW | — | Playwright + axe |
   | API | — | Schemathesis (tier medio y alto) | ZAP baseline (tier alto) |
5. **Nombres que los guardrails reconocen:** `*.spec.ts`, `*.test.ts(x)`, `*.int.spec.ts` o carpetas `test/`, `e2e/`, `.maestro/` (`isTestFile` en `lib/policy.mjs`). Un test con otro nombre escapa de `test-integrity` y de los locks.
6. **Separación test-writer / implementer** (tier medio y alto, §19): `test-writer` ve solo spec + contrato y commitea los tests en rojo como `test(SC-…): …`; el orquestador los fija con `harness lock-tests add <archivos>`. El hook PreToolUse deniega editar tests fijados y `.harness/locked-tests`; `harness test-integrity` (CI y SubagentStop) lo vuelve a comprobar. Se desbloquean solo con un cambio de spec y una nueva corrida de `test-writer` (`harness lock-tests remove`). Tier bajo: un solo agente con TDD.
7. **No debilitar tests:** `.only`, `.skip` sin cuarentena, bajar umbrales y actualizar snapshots sin label los bloquea el hook y `harness test-integrity`; no se repite aquí.
8. **Gates por momento:**

   | Momento | Qué corre |
   |---|---|
   | pre-commit / commit-msg (lefthook) | lint del staged y commitlint; rápido, sin suites |
   | pre-push (lefthook) | `task verify:changed`: lint, typecheck, tests cambiados y `harness test-integrity` (también lo corre SubagentStop) |
   | PR tier bajo | unit, diff-coverage ≥ 80 %, `spec-coverage`, `test-integrity` |
   | PR tier medio | + integración, validador OpenAPI, Schemathesis, E2E de los SC afectados + smoke, axe, Maestro si toca móvil, **mutation ≥ 60 %** (evidencia local) |
   | PR tier alto | + E2E completa con sharding, ZAP baseline |
   | `develop` / nightly | suite completa |
   | tag de release | `task release:verify` sobre el digest final (`cd-staging.yml`); el tag de release en el registry es la evidencia |
9. **Mutation testing local:** `harness mutation run --change <id>` en la rama padre introduce errores en las líneas de lógica que cambió el PR y mira si alguna prueba (unitaria o de integración) falla. Mínimo 60 % en tier medio y alto; los primeros 5 PRs solo avisan. Se exige con `mutation: required` en `.harness/client.yaml`. Si el puntaje es bajo, faltan aserciones: refuerza las pruebas desde la lista de no detectados. No excluyas mutantes para llegar; si uno de verdad no cambia el comportamiento, `// Stryker disable next-line <tipo>: <motivo>` (sin motivo cuenta como no detectado, y los motivos se ven en el PR).
10. **Flaky:** primero medir (`harness flaky check`) y arreglar la causa; nunca reintentar para "hacerlo pasar" ni `sleep`. Playwright: `retries: 1` + `failOnFlakyTests: true` (detecta, no deja pasar). Último recurso, `harness quarantine add`: marca `// @quarantine <ticket> <fecha>` en la línea de la prueba, vence en 14 días, máximo 5 pruebas o el 2 % (lo que sea menor) y la aprueba una persona en el PR. Vencida, la CI falla: se arregla, o se renueva con `remove` y `add`.
11. **Datos sintéticos:** factories con semilla fija (faker-js); cada test crea sus datos vía API o factory. Seeds de E2E solo en `changelog/seeds/e2e/*.sql` con `context:e2e`, que el changelog maestro de prod **no incluye**; `task db:update` sin `--contexts` falla. Nunca datos reales.
12. **No trivial:** cada test afirma el THEN observable (estado, respuesta, texto), no solo "no lanza". Sin mocks del sistema bajo prueba; MSW/WireMock solo para fronteras externas.

## Patrón
Test de integración NestJS del escenario `SC-PROJ-12-2` (escrito en rojo por `test-writer`):

```ts
// test/int/budgets.int.spec.ts  → reconocido por isTestFile; JUnit vía jest-junit
import request from 'supertest';
import { bootstrapTestApp, tokenFor, TestApp } from '../support/app';   // Testcontainers + Liquibase (globalSetup)
import { userFactory } from '../support/factories';                     // faker-js con seed fija

describe('POST /v1/budgets (createBudget)', () => {
  let t: TestApp;
  beforeAll(async () => { t = await bootstrapTestApp(); });
  afterAll(async () => { await t.close(); });

  it('SC-PROJ-12-2 rechaza amount = 0 con 422 problem+json', async () => {
    const user = await userFactory.create(t);                 // datos propios, sintéticos
    const res = await request(t.http)
      .post('/v1/budgets')
      .set('Authorization', `Bearer ${await tokenFor(t, user)}`)
      .send({ month: '2026-12', amount: 0 });

    expect(res.status).toBe(422);                             // THEN observable
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 422, type: expect.stringMatching(/invalid-amount$/) });
    expect(await t.db.budget.count({ where: { ownerId: user.id } })).toBe(0);   // sin efecto lateral
    t.expectMatchesContract(res, 'createBudget');        // validador OpenAPI de la respuesta
  });
});
```

## Checklist de revisión
- [ ] Cada SC del change aparece en el nombre de ≥ 1 test y `harness spec-coverage` da 100 %.
- [ ] El nivel elegido es el más bajo que prueba el THEN; authz con dos usuarios en integración.
- [ ] Tests en rojo commiteados por `test-writer` y fijados con `harness lock-tests` (tier medio/alto).
- [ ] `harness test-integrity` en verde; sin `.only`, `.skip` sin cuarentena ni umbrales rebajados.
- [ ] Integración contra Postgres real (Testcontainers) con esquema de Liquibase, nunca `prisma migrate`.
- [ ] Mutation ≥ 60 % en tier medio y alto, sin exclusiones para llegar.
- [ ] Datos sintéticos con semilla fija; seeds E2E solo en `changelog/seeds/e2e/*.sql` (`context:e2e`).
- [ ] Sin `sleep`/timeouts arbitrarios; las inestables, arregladas o en cuarentena vigente (`harness quarantine check`).

## Errores comunes
| Error | Corrección |
|---|---|
| ID SC solo en un comentario | Debe ir en el nombre del test (lo lee el JUnit) |
| `spec-coverage --specs` apuntando a una copia local de la spec | Sin `--specs`: usa el repo `specs` del perfil (`harness project specs`) |
| Mockear el repositorio en un test de integración | Postgres real con Testcontainers |
| `expect(res.status).toBeDefined()` | Afirmar el valor y el efecto del THEN |
| Implementer "arregla" el test fijado | Cambiar la spec y volver a correr `test-writer` |
| Seeds con `insert` sin context | `context:e2e` en `changelog/seeds/e2e/*.sql` |
| Subir `retries` para que pase | `retries: 1` + `failOnFlakyTests`; cuarentena si hace falta |
| Testcontainers falla al arrancar el contenedor Ryuk en la máquina local (Docker rootless o Podman) | `TESTCONTAINERS_RYUK_DISABLED=true` solo en local (en `.env` del desarrollador o la shell), nunca en la CI |
| Cambiar un test bloqueado y quitarlo de `locked-tests` para que pase el gate | Aprobación de la persona, cambio en la spec y label `spec-changed` puesto por ella en el PR; el test sigue bloqueado |

## Referencias
- `references/configs.md`: JUnit por runner, jest-expo, Testcontainers + Liquibase, Stryker, factories y seeds de E2E en SQL.
- Skills: `e2e-from-spec`, `change-proposal`, `api-first`, `liquibase-migrations`.
- Acuerdo §19, §21, §28 U4–U5, §29.
