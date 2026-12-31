---
name: e2e-from-spec
description: Usar cuando un escenario SC-* describe un recorrido de usuario y necesita test E2E: Playwright en web (incluido el build web de Expo) o Maestro en Android; o cuando un E2E falla, es flaky o cambió un selector. Keywords: end-to-end, Playwright, Maestro, Given/When/Then, testID, getByRole, compose.e2e.yaml, flaky, self-healing selectors, e2e-web, e2e-mobile.
---

# E2E desde la spec (Playwright y Maestro)

## Principio
Un E2E es la traducción literal de un escenario `SC-*`: GIVEN prepara datos vía API, WHEN es la acción del usuario, THEN es la aserción visible. Si el test necesita algo que la spec no dice, falta un escenario, no un truco en el test.

## Cuándo
- `test-writer` en modo `e2e-web` o `e2e-mobile` (oleada 2, §21) para SC con recorrido de UI.
- E2E rojo, flaky o con selector roto; `/verify --e2e`.

## Cuándo no
- Reglas de negocio, contrato o authz: van en unit/integración (`test-strategy`). E2E solo para lo que exige el recorrido completo.
- iOS: fuera de la CI por ahora (§28 U4). Accesibilidad y multi-viewport en detalle: `responsive-ui`.

## Reglas
1. **El ID SC va en el nombre del test** (`test('SC-PROJ-12-4 …')`, `name:` del flow Maestro) y el runner emite JUnit. Gate: `harness spec-coverage`.
2. **Un escenario ⇒ un test**, con los pasos GIVEN/WHEN/THEN como `test.step` (Playwright) o comentarios del flow (Maestro). No se agrupan varios SC en un test.
3. **Selectores por rol y nombre accesible** primero (`getByRole`, `getByLabel`), `testID` estable después. Nunca CSS por clase, XPath ni texto que cambie con el copy. En Expo, `testID` llega como `data-testid` al build web (sirve `getByTestId`) y como id en Android (`tapOn: id:`).
4. **Web = Playwright** sobre el build web de Expo (`expo export --platform web`) o la app React. Chromium en PR; Firefox/WebKit semanal (§19).
5. **Móvil = Maestro CLI** sobre APK de `expo prebuild` + Gradle en emulador Android de un runner Linux con KVM. Sin Maestro Cloud, sin runners macOS, sin iOS (§28 U4). Detalle: `references/maestro.md`.
6. **Ambiente efímero en local:** `compose.e2e.yaml` del repo del front levanta PG, Liquibase (context `e2e`), API, front web, MinIO y Mailpit; `harness e2e run --change <id>` lo levanta, corre `e2e/` y lo destruye. No corre en la CI de GitHub ni contra dev compartido. Correos: `e2e/support/mailpit.ts`. El proyecto activa la exigencia con `e2e: required` en `.harness/client.yaml`. Si el front no tiene `@playwright/test` en su `package.json`, excluye `e2e/` de `tsconfig.json`, de ESLint y de Jest (`testPathIgnorePatterns`, si su `testMatch` no está acotado a `src/` y `test/`).
7. **Datos propios por test:** GIVEN crea usuario y datos vía API con factories de semilla fija; los seeds de catálogo vienen de `changelog/seeds/e2e/*.sql` del repo de esquema. Tests independientes del orden; datos sintéticos siempre.
8. **Sin sleeps.** Prohibido `waitForTimeout`, `setTimeout` o esperas fijas: usa aserciones con auto-wait (`await expect(locator).toBeVisible()`) o `extendedWaitUntil` con condición en Maestro.
9. **Flaky:** `retries: 1` + `failOnFlakyTests: true`; `forbidOnly` en CI. Un flaky se arregla; si no se puede todavía, `harness quarantine add` (ticket, vence en 14 días) en un PR que mergea una persona; nunca subir `retries` (`test-strategy`).
10. **Self-healing solo de selectores**, en un commit propio `test(e2e): heal selector`, sin tocar `expect`/`assert`, pasos ni snapshots. Si cambia una aserción o un paso, es un cambio de spec (nuevo SC y `test-writer`). Hoy `harness test-integrity` no compara aserciones en ese commit: lo verifica `/review`.
11. **Sin PII en artefactos:** traces, videos y screenshots solo con datos sintéticos; `trace: 'retain-on-failure'`.
12. **Tests fijados:** los E2E de `test-writer` se fijan con `harness lock-tests` como cualquier otro test; el implementer no los edita (hook PreToolUse).

## Patrón
`e2e/budgets.spec.ts` (Playwright sobre el build web de Expo):

```ts
import { test, expect } from '@playwright/test';
import { createUserWithBudget, loginAs } from './support/api';   // GIVEN vía API, datos sintéticos

test.describe('Presupuestos', () => {
  test('SC-PROJ-12-4 la pantalla Presupuesto muestra el avance en porcentaje', async ({ page, request }) => {
    const user = await test.step('GIVEN un titular con presupuesto 100000 y gasto 45000', () =>
      createUserWithBudget(request, { budget: 100_000, spent: 45_000 }));

    await test.step('WHEN abre la pestaña Presupuesto', async () => {
      await loginAs(page, user);                                    // sesión por API + storageState
      await page.getByRole('tab', { name: 'Presupuesto' }).click();       // rol + nombre accesible
    });

    await test.step('THEN ve 45 % de avance', async () => {
      const progress = page.getByTestId('budget-progress');           // testID de RN ⇒ data-testid
      await expect(progress).toHaveAttribute('aria-valuenow', '45'); // auto-wait, sin sleeps
      await expect(page.getByText('45 %')).toBeVisible();
    });
  });
});
```

`playwright.config.ts` (fragmento; la base del scaffold está en `plugins/core/templates/expo/e2e/playwright.config.ts`):
```ts
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: !!process.env.CI,           // en CI el reintento detecta el flaky, no lo deja pasar
  reporter: [['list'], ['junit', { outputFile: 'reports/e2e-web.xml' }]],
  use: { baseURL: process.env.E2E_BASE_URL, trace: 'retain-on-failure' },  // apunta al front del compose
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
```

## Checklist de revisión
- [ ] Cada SC con recorrido de UI tiene su E2E con el ID en el nombre; JUnit generado.
- [ ] GIVEN/WHEN/THEN del test coinciden con el texto del escenario.
- [ ] Selectores por rol/label/testID; sin CSS frágil ni XPath.
- [ ] Sin `waitForTimeout`, `sleep` ni esperas fijas.
- [ ] Datos creados por el test vía API; nada depende de otro test ni de datos reales.
- [ ] Corre con `harness e2e run` sobre `compose.e2e.yaml`, no contra ambientes compartidos.
- [ ] Commits `test(e2e): heal selector` solo cambian localizadores.
- [ ] Móvil: flow Maestro en Android con `clearState` y JUnit (ver `references/maestro.md`).

## Errores comunes
| Error | Corrección |
|---|---|
| `await page.waitForTimeout(2000)` | `await expect(locator).toBeVisible()` |
| `page.locator('.css-1x2y3z')` | `getByRole(...)` o `getByTestId(...)` |
| Login por UI en cada test | Sesión por API + `storageState`; la UI de login tiene su propio SC |
| "Heal" que cambia el texto esperado | Es cambio de spec: nuevo SC y `test-writer` |
| E2E apuntando a dev compartido | `harness e2e run` (ambiente efímero) |
| Un test que cubre SC-1, SC-2 y SC-3 | Un test por escenario |
| Subir `retries: 3` | `retries: 1` + `failOnFlakyTests` y cuarentena |

## Referencias
- `references/maestro.md`: Maestro en Android (build, emulador, flows, datos, JUnit).
- Skills: `test-strategy`, `change-proposal`, `responsive-ui`, `rn-conventions`.
- Acuerdo §19, §21, §28 U4, §29 P4.
