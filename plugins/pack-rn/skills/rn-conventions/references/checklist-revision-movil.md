# Checklist de revisión del front Expo (móvil + web)

La carga `/review` cuando el diff toca el repo con rol `app`. Incluye ítems de rn-conventions y mobile-security-privacy; los de layout y accesibilidad están en responsive-ui y los de navegador en react-conventions.

## Estructura y datos
- [ ] Rutas en `app/` sin lógica de negocio; la pantalla vive en `src/features/<feature>/`.
- [ ] Ninguna feature importa internals de otra.
- [ ] `src/api/generated/` sin ediciones manuales; la versión del artefacto OpenAPI está fijada y el PR la menciona si cambió.
- [ ] Datos del servidor solo vía TanStack Query; mutaciones invalidan las queries afectadas.
- [ ] Estados de carga, vacío y error en cada pantalla con datos remotos.
- [ ] Formularios con schema zod alineado a los límites del contrato; errores problem+json mapeados a campos.

## Textos y formato
- [ ] Sin strings visibles hardcodeados; claves i18n por feature.
- [ ] Montos CLP y fechas con `Intl` es-CL.

## Tests
- [ ] `testID` estables (`<feature>.<pantalla>.<elemento>`) en todo lo que usan Playwright o Maestro.
- [ ] Tests unitarios con RNTL y handlers MSW generados; cada escenario nombra su `SC-*`.
- [ ] E2E del escenario afectado en Playwright (web) y, si toca móvil, en Maestro Android.

## Seguridad y privacidad
- [ ] Tokens solo en `expo-secure-store` (nativo); nada sensible en AsyncStorage, MMKV sin cifrar ni `localStorage`.
- [ ] Ninguna variable `EXPO_PUBLIC_*` contiene un secreto.
- [ ] Permisos nuevos justificados en el PR, con texto de uso en es-CL y pedidos en el momento de uso (tier alto).
- [ ] Deep links: parámetros validados con zod; ninguna acción sensible se ejecuta solo por abrir un link.
- [ ] Sin PII ni tokens en `console.*`, analytics ni crash reports.
- [ ] Sin `eas submit`; `eas build`/`update` solo con confirmación humana.

## Build
- [ ] `npx expo export --platform web` compila.
- [ ] Dependencias nativas añadidas con `npx expo install`; si requieren config plugin, está en `app.config.*`.
