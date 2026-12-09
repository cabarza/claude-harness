# E2E móvil con Maestro (solo Android)

Alcance del piloto (§19, §28 U4, §29 P4): **Maestro CLI** (Apache-2.0) en emulador Android sobre un runner Linux con KVM. Sin Maestro Cloud, sin runners macOS y sin iOS; el comportamiento específico de iOS no se verifica automáticamente (riesgo aceptado en U4).

## 1. Build del APK (sin cuota de EAS)

```bash
# Variante e2e: apunta al back del compose y nunca se publica.
APP_VARIANT=e2e pnpm expo prebuild --platform android --clean
cd android && ./gradlew assembleRelease          # APK en android/app/build/outputs/apk/release/
```

- `APP_VARIANT=e2e` lo lee `app.config.ts` para fijar la URL del API del ambiente efímero. Desde el emulador, el host del runner es `10.0.2.2`.
- Si el back del compose es HTTP, la variante e2e necesita permitir tráfico en claro **solo en esa variante** (p. ej. `expo-build-properties` con `usesCleartextTraffic` condicionado a `APP_VARIANT`). Cambiar permisos o config nativa es tier alto (`harness triage`): justifícalo en la propuesta y verifica que la variante de prod no lo herede.
- El release se firma con la configuración que traiga el proyecto para builds locales; nunca con llaves de tienda (esas no las toca el agente).

## 2. Emulador en la CI

- Runner Linux con KVM habilitado; emulador headless con una imagen de sistema fija (API level y arquitectura x86_64 declarados en el workflow).
- En GitHub Actions es habitual `reactivecircus/android-emulator-runner`, **fijado por SHA** como toda action (§11). Cambiar workflows es tier alto y pide confirmación (hook).
- El job levanta antes `compose.e2e.yaml` (PG + Liquibase context `e2e` + back + WireMock) en el mismo runner.

```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
maestro test .maestro/ --format junit --output reports/junit-maestro.xml --exclude-tags quarantine
```

El JUnit queda donde lo busca `harness spec-coverage` (`reports/**/*.xml`).

## 3. Flows

- Carpeta `.maestro/` (la reconocen `isTestFile` y `harness triage` como tests).
- Un flow por escenario; archivo `SC-<TICKET>-<n>-<slug>.yaml` y el mismo ID en `name:` (el nombre del testcase en el JUnit sale del flow).
- Selectores: `id:` = `testID` de React Native; texto solo si es parte del THEN.
- `launchApp` con `clearState: true` para independencia entre flows.
- Sin esperas fijas: `extendedWaitUntil` con condición y timeout como tope, nunca como espera.

```yaml
# .maestro/SC-PROJ-12-4-budget-progress.yaml
appId: com.example.acme          # appId de la variante e2e
name: SC-PROJ-12-4 la pantalla Presupuesto muestra el avance en porcentaje
tags: [budgets]
env:
  API_URL: http://10.0.2.2:3000
---
# GIVEN un titular con presupuesto 100000 y gasto 45000 (datos sintéticos vía API)
- runScript:
    file: scripts/create-user-with-budget.js
    env: { BUDGET: "100000", SPENT: "45000" }
- launchApp:
    clearState: true
# WHEN inicia sesión y abre la pestaña Presupuesto
- tapOn: { id: "login-email" }
- inputText: ${output.user.email}
- tapOn: { id: "login-password" }
- inputText: ${output.user.password}
- tapOn: { id: "login-submit" }
- tapOn: { id: "tab-budgets" }
# THEN ve 45 % de avance
- extendedWaitUntil:
    visible: { id: "budget-progress" }
    timeout: 10000
- assertVisible: "45 %"
```

```js
// .maestro/scripts/create-user-with-budget.js (Maestro JS: objeto http y output)
const email = `e2e-${Date.now()}@example.test`;       // sintético, dominio reservado
const password = 'E2e-' + Date.now();                  // credencial efímera del ambiente e2e
const res = http.post(`${API_URL}/test-support/users`, {
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password, budget: Number(BUDGET), spent: Number(SPENT) }),
});
if (res.status !== 201) throw new Error(`seed falló: ${res.status}`);
output.user = { email, password };
```

- El endpoint de soporte de pruebas solo existe en la imagen/config e2e y nunca en prod; si no se quiere exponer, el GIVEN usa la API pública (registro + creación del presupuesto).
- El login por UI solo se repite si el escenario lo exige; si no, preferir deep link de sesión e2e o un flow compartido con `runFlow`.

## 4. Flaky y cuarentena
- Maestro no tiene `failOnFlakyTests`: el job no reintenta flows; un flow que falla intermitentemente se reporta como issue y la persona decide la cuarentena (§11).
- Cuarentena: `tags: [quarantine]` + issue + caducidad de 14 días en el PR que la propone; el runner la excluye con `--exclude-tags quarantine`. Cuenta para el presupuesto del 2 % / 5 tests.
- Self-healing: solo cambia `id:`/selectores en un commit `test(e2e): heal selector`; nunca `assertVisible` ni pasos.

## 5. Errores comunes
| Error | Corrección |
|---|---|
| Probar contra el back de dev | Back del `compose.e2e.yaml` en el mismo runner (`10.0.2.2`) |
| `usesCleartextTraffic` en la config base | Solo en la variante e2e, con tier alto justificado |
| Flows que dependen del orden | `clearState: true` y datos propios por flow |
| Selector por texto de botón | `testID` estable (`tapOn: { id: … }`) |
| ID SC solo en el nombre del archivo | También en `name:` para el JUnit |
| Intentar E2E iOS | Fuera de alcance hasta que el usuario lo decida (§28 U4) |
