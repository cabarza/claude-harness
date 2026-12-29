# Configuraciones de referencia

Bocetos para el piloto (todo TypeScript con pnpm, §28 U5). Las versiones de imágenes y paquetes se fijan en cada repo (digest/lockfile); aquí se omiten a propósito.

## 1. Reportes JUnit (los lee `harness spec-coverage`)

Por defecto `spec-coverage` busca `**/junit*.xml`, `**/*-junit.xml`, `test-results/**/*.xml` y `reports/**/*.xml`.

```js
// jest.config.js (NestJS)
module.exports = {
  reporters: ['default', ['jest-junit', { outputDirectory: 'reports', outputName: 'junit-unit.xml' }]],
};
```

```ts
// vitest.config.ts (web)
export default defineConfig({
  test: {
    reporters: ['default', 'junit'],
    outputFile: { junit: 'reports/junit-unit.xml' },
  },
});
```

```ts
// playwright.config.ts (fragmento; detalle en e2e-from-spec)
reporter: [['list'], ['junit', { outputFile: 'reports/e2e-web.xml' }]],
```

Maestro: `maestro test .maestro --format junit --output reports/junit-maestro.xml` (ver `e2e-from-spec/references/maestro.md`).

## 2. jest-expo + RNTL (front nativo)

```js
// jest.config.js (<repo app>)
module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['<rootDir>/test/setup.ts'],   // arranca el server MSW con handlers tipados con src/api/schema.d.ts
  reporters: ['default', ['jest-junit', { outputDirectory: 'reports', outputName: 'junit-native.xml' }]],
};
```

```tsx
it('SC-PROJ-12-4 muestra el avance del presupuesto en porcentaje', async () => {
  render(<BudgetsScreen />);                                  // datos servidos por MSW
  expect(await screen.findByText('45 %')).toBeOnTheScreen();
  expect(screen.getByRole('progressbar')).toBeOnTheScreen();
});
```

## 3. Integración NestJS: Testcontainers + Liquibase

El esquema lo aplica Liquibase, como en producción (§29 P3); Prisma nunca migra. El changelog viene del repo `<repo schema>` (checkout en CI; la ruta llega por variable).

```ts
// test/support/global-setup.ts (Jest globalSetup)
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Network, Wait } from 'testcontainers';

export default async function globalSetup() {
  const network = await new Network().start();
  const pg = await new PostgreSqlContainer(process.env.PG_IMAGE!)          // imagen fijada por digest
    .withNetwork(network).withNetworkAliases('db').start();

  await new GenericContainer(process.env.LIQUIBASE_IMAGE!)                // imagen oficial por digest (§28 U2)
    .withNetwork(network)
    .withCopyDirectoriesToContainer([{ source: process.env.LIQUIBASE_CHANGELOG_DIR!, target: '/liquibase/changelog' }])
    .withCommand([
      '--search-path=/liquibase/changelog',
      '--changelog-file=db.changelog-master.yaml',                           // sin seeds: cada test crea sus datos
      `--url=jdbc:postgresql://db:5432/${pg.getDatabase()}`,
      `--username=${pg.getUsername()}`, `--password=${pg.getPassword()}`,
      '--contexts=test', 'update',
    ])
    .withWaitStrategy(Wait.forOneShotStartup())
    .start();

  process.env.DATABASE_URL = pg.getConnectionUri();
  (globalThis as any).__PG__ = pg;                                        // se detiene en globalTeardown
}
```

Validador de respuestas contra el contrato: elige una librería que soporte **OpenAPI 3.1** (comprobar antes de adoptarla; varias solo soportan 3.0) y envuélvela en `expectMatchesContract(res, operationId)`.

## 4. Stryker (mutation)

La plantilla `nest` trae todo: `stryker.config.mjs`, `jest.mutation.cjs` (unitarias e integración en una sola configuración), `compose.mutation.yaml`, `scripts/mutation.mjs` y `test/support/shared-services.ts`. Lo corre `harness mutation run`, que llama a `task mutation` con dos variables: `HARNESS_MUTATE` (rangos `ruta:desde-hasta` separados por coma) y `HARNESS_MUTATION_REPORT` (dónde dejar el reporte JSON estándar). **Alcance:** hoy el harness solo mide JS/TS bajo `src/` en la raíz del repo; en Java o en un monorepo avisa qué quedó sin medir, pero no bloquea: ahí no actives `mutation: required`.

Para adoptarlo en un repo que ya existe:

1. Copia esos archivos, la tarea `mutation` del `Taskfile.yml` y `.stryker-tmp/` en `.gitignore`. Fija `@stryker-mutator/core` y `@stryker-mutator/jest-runner` en la misma versión exacta.
2. En los helpers de pruebas, usa primero `sharedDatabase()`, `sharedMinio()` y `sharedMailpit()`; si devuelven `null`, Testcontainers como siempre.
3. Datos únicos por prueba: cientos de copias corren a la vez contra los mismos servicios. Nada de buckets ni correos fijos.
4. Excluye en `testPathIgnorePatterns` lo que no ejercita lógica (p. ej. comparar el esquema).
5. Cuando una corrida completa funcione, agrega `mutation: required` a `.harness/client.yaml`.

- Las constantes de nivel de módulo obligan a correr todas las pruebas por cada error introducido: un cambio chico ahí puede tardar minutos.
- No subas `concurrency`: con la máquina saturada hay más tiempos agotados, que cuentan como detectados.
- El mínimo lo aplica `harness merge-gate`; por eso `thresholds.break` es `null`.

## 5. Factories con semilla fija

```ts
// test/support/factories.ts
import { faker } from '@faker-js/faker';
faker.seed(12345);                                  // reproducible
export const userFactory = {
  build: () => ({ email: faker.internet.email({ provider: 'example.test' }), name: faker.person.firstName() }),
  create: async (t: TestApp) => t.api.createUser(userFactory.build()),   // vía API, no SQL directo
};
```

Usa dominios reservados (`example.test`, `example.com`) y números de prueba; nunca datos reales.

## 6. Seeds de E2E: `changelog/seeds/e2e/*.sql`

```sql
--liquibase formatted sql
-- <repo schema>/changelog/seeds/e2e/0001-plans.sql: lo incluye db.changelog-e2e.yaml; el maestro de prod NO (§19)

--changeset harness:PROJ-7-01-seed-plan-basic labels:PROJ-7 context:e2e
INSERT INTO plan (code) VALUES ('BASIC');
--rollback DELETE FROM plan WHERE code = 'BASIC';
```

- Los seeds son catálogos y cuentas de prueba sintéticas; los datos de cada escenario los crea el propio test vía API.
- La CI (`check:sql`) falla si encuentra un `INSERT` sin context o un seed sin `context:e2e` y `task db:update` exige `--contexts` (§19).
