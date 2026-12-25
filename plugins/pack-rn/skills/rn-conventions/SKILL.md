---
name: rn-conventions
description: Usar cuando se crea o modifica la app Expo (React Native + web) - pantallas, rutas de expo-router, features, llamadas a la API, formularios, textos traducidos, testID o builds. Keywords - Expo, React Native, expo-router, app/, _layout.tsx, orval, cliente generado, OpenAPI, TanStack Query, react-hook-form, zod, i18n, es-CL, expo-localization, testID, Maestro, expo export web, EAS.
---

# Convenciones Expo / React Native

## Principio
Una sola base de código para Android, iOS y web. Las rutas son finas, la lógica vive en features, el acceso a la API es siempre el cliente generado desde el contrato publicado y cada elemento con el que interactúa un test tiene un `testID` estable.

## Cuándo
- Código del repo con rol `app`: `app/**` (rutas), `src/features/**`, `src/shared/**`.
- Consumir un endpoint nuevo o cambiado, formularios, textos visibles, builds web o Android.

## Cuándo no
- Almacenamiento de tokens, permisos, deep links, logs/analytics: mobile-security-privacy.
- Layout, breakpoints, safe areas, accesibilidad: responsive-ui.
- Seguridad específica del navegador (CSP, XSS) en el build web: react-conventions.
- Releases EAS (canales, runtimeVersion): skills oficiales `expo:eas-*`.

## Reglas
1. **expo-router:** archivos en `app/` solo componen pantallas (importan de `src/features/<feature>/`), declaran layout y leen parámetros. Grupos `(auth)`/`(app)` para separar flujos; la redirección por sesión vive en el `_layout.tsx` del grupo.
2. **Estructura por feature:** `src/features/<feature>/{components,hooks,screens,schemas}`, más `src/shared/` (ui, i18n, utils). Una feature no importa internals de otra; solo lo que exporta su `index.ts`. Gate: lint de imports.
3. **Cliente API generado** con orval desde el artefacto OpenAPI publicado por el repo `api` (versión fijada en `package.json`/config de orval), en `src/api/generated/`. **Nunca se edita a mano** ni se copia el YAML al repo para retocarlo; si falta algo, se cambia el contrato en `back`. Gate: CI regenera y falla si hay diff.
4. **Estado del servidor con TanStack Query** (hooks generados por orval). Sin `fetch` ni `axios` sueltos en componentes; sin copiar datos del servidor a un store global. `queryKey` las genera orval; invalidar tras mutaciones.
5. **Estado local** con `useState`/`useReducer`; estado global de UI solo si varias features lo comparten, y nunca con datos personales persistidos.
6. **Formularios** con react-hook-form + zod (`@hookform/resolvers/zod`); el schema refleja los límites del contrato. Errores del servidor (problem+json) se mapean a campos cuando traen `errors`.
7. **i18n es-CL:** todo texto visible pasa por i18n (i18next + `expo-localization`); claves por feature. Montos con `Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' })` y fechas con `Intl`/`toLocaleDateString('es-CL')`; nunca formateo manual. Gate: lint de strings literales en JSX si está configurado.
8. **`testID` estable** en todo elemento que use un E2E: `<feature>.<pantalla>.<elemento>` en kebab-case. En web, react-native-web lo expone como `data-testid` (Playwright `getByTestId`); en Maestro se usa `id:`. Nunca selectores por texto traducido. Gate: los E2E de `e2e-from-spec`.
9. **Tests:** Jest + React Native Testing Library para lógica y componentes (con MSW/handlers generados por orval para la API); E2E con Playwright sobre el build web y Maestro en Android (sin iOS en CI, U4). Cada test nombra su `SC-<KEY>-<n>-<m>`.
10. **Build web:** `npx expo export --platform web` produce el artefacto estático que prueba Playwright y que se despliega. Verifica que compile en cada PR.
11. **EAS:** el agente nunca ejecuta `eas submit` (deny por hook); `eas build`/`eas update` piden confirmación porque consumen cuota. El APK de Maestro en CI se construye con `expo prebuild` + Gradle.
12. **Variables `EXPO_PUBLIC_*`** son públicas (van en el bundle): solo URLs y flags no sensibles. Ver mobile-security-privacy. En **web**, la URL de la API se lee al abrir la app con `apiUrl()` (`src/config/runtime-config.ts`, desde `/config.js`) y no de `EXPO_PUBLIC_API_URL`: el bundle probado en staging es el que va a producción.
13. **pnpm** como gestor; dependencias nativas con `npx expo install` para versiones compatibles con el SDK.

## Patrón
Pantalla con query generada, estados de carga/error, montos es-CL y `testID` (`src/features/budgets/screens/BudgetListScreen.tsx`):
```tsx
import { FlatList, Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
// Generado por orval (no editar) con un mutator propio que devuelve el body ya tipado.
import { useListBudgets } from '@/api/generated/budgets';
import { ErrorState, LoadingState } from '@/shared/ui';

const clp = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' });

export function BudgetListScreen() {
  const { t } = useTranslation('budgets');
  const { data, isPending, isError, refetch } = useListBudgets({ limit: 20 });

  if (isPending) return <LoadingState testID="budgets.list.loading" />;
  if (isError) return <ErrorState testID="budgets.list.error" onRetry={refetch} />; // sin mostrar detalle técnico

  return (
    <FlatList
      testID="budgets.list"
      data={data.items}
      keyExtractor={(g) => g.id}
      ListEmptyComponent={<Text testID="budgets.list.empty">{t('empty')}</Text>}
      renderItem={({ item }) => (
        <Pressable
          testID={`budgets.list.item-${item.id}`}
          accessibilityRole="button"
          onPress={() => router.push(`/budgets/${item.id}`)}
        >
          <View>
            <Text>{item.name}</Text>
            <Text>{clp.format(item.targetAmount)}</Text>
          </View>
        </Pressable>
      )}
    />
  );
}
```
La ruta `app/(app)/budgets/index.tsx` solo hace `export { BudgetListScreen as default } from '@/features/budgets/screens/BudgetListScreen';`.

## Checklist de revisión
Resumen; la completa que carga `/review` está en [references/checklist-revision-movil.md](references/checklist-revision-movil.md).
- [ ] `src/api/generated/` sin cambios manuales; regenerado desde la versión del artefacto indicada.
- [ ] Sin `fetch`/`axios` en componentes; datos del servidor vía TanStack Query.
- [ ] Textos por i18n; montos y fechas con `Intl` es-CL.
- [ ] `testID` en los elementos que usan los E2E; ningún selector por texto.
- [ ] Estados de carga, vacío y error cubiertos.
- [ ] El build web (`expo export`) compila.

## Errores comunes
| Error | Corrección |
|---|---|
| Editar un archivo en `src/api/generated/` | Cambiar el contrato en el repo `api` y regenerar |
| `useEffect` + `fetch` + `useState` para datos del servidor | Hook de TanStack Query generado |
| Lógica de negocio dentro de `app/` | Mover a `src/features/<feature>/` |
| `'$' + monto.toFixed(0)` | `Intl.NumberFormat('es-CL', { currency: 'CLP' })` |
| Playwright con `getByText('Guardar')` | `getByTestId('budgets.form.submit')` |
| `eas build` para correr Maestro en CI | `expo prebuild` + Gradle |

## Referencias
- [references/checklist-revision-movil.md](references/checklist-revision-movil.md): checklist del front móvil/web para `/review`.
- Skills relacionadas: mobile-security-privacy, responsive-ui, react-conventions, e2e-from-spec, api-first; oficiales `expo:expo-router`, `expo:expo-data-fetching`, `expo:eas-*`.
- Acuerdo §19 (estrategia RN y E2E), §28 U4, §29 P2 y P4.
