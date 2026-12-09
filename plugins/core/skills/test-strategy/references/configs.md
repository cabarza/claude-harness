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
// jest.config.js (<proyecto>-front)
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

El esquema lo aplica Liquibase, como en producción (§29 P3); Prisma nunca migra. El changelog viene del repo `<proyecto>-liquibase` (checkout en CI; la ruta llega por variable).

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

```js
// stryker.config.mjs
export default {
  packageManager: 'pnpm',
  testRunner: 'jest',                        // 'vitest' en web
  mutate: ['src/**/*.ts', '!src/**/*.spec.ts', '!src/**/generated/**'],
  incremental: true,                         // reutiliza resultados previos (archivo de incremental en caché de CI)
  thresholds: { high: 80, low: 60, break: 60 },   // break = gate de tier alto (§19)
  reporters: ['clear-text', 'html', 'json'],
};
```

- En el PR se limita a la lógica cambiada pasando `--mutate` con los archivos del diff; el job tiene timeout de 5 min.
- Tier medio: se ejecuta sin `break` (solo reporte). Primeros 5 PRs: solo aviso.
- `thresholds` no se baja: lo bloquean el hook y `harness test-integrity`.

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

## 6. Seeds de E2E: `changelog-e2e.xml`

```xml
<!-- <proyecto>-liquibase/changelog/changelog-e2e.xml: raíz de E2E que incluye al maestro; el maestro de prod NO la incluye (§19) -->
<databaseChangeLog xmlns="http://www.liquibase.org/xml/ns/dbchangelog"
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
    xsi:schemaLocation="http://www.liquibase.org/xml/ns/dbchangelog http://www.liquibase.org/xml/ns/dbchangelog/dbchangelog-latest.xsd">
  <include file="db.changelog-master.yaml" relativeToChangelogFile="true"/>
  <changeSet id="e2e-seed-001-plans" author="harness" context="e2e">
    <insert tableName="plan">
      <column name="code" value="BASIC"/>
    </insert>
    <rollback><delete tableName="plan"><where>code = 'BASIC'</where></delete></rollback>
  </changeSet>
</databaseChangeLog>
```

- Los seeds son catálogos y cuentas de prueba sintéticas; los datos de cada escenario los crea el propio test vía API.
- La CI falla si encuentra un `insert` sin context y `task db:update` exige `--contexts` (§19).
