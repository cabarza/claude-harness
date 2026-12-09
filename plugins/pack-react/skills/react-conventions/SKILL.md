---
name: react-conventions
description: Usar cuando se escribe o revisa código React que corre en navegador (Expo web o app React) - estado, API, error boundaries, HTML dinámico, tokens de sesión, CSP, storage o analytics. Keywords - React, Expo web, TanStack Query, orval, ErrorBoundary, dangerouslySetInnerHTML, DOMPurify, XSS, CSP, Content-Security-Policy, localStorage, sessionStorage, cookie httpOnly, CSRF, analytics.
---

# Convenciones React (web)

## Principio
En el navegador todo script que corre en la página puede leer lo que la página guarda: los tokens no viven en storage accesible desde JS, el HTML dinámico no se inyecta sin sanear y un error en un componente no tumba la aplicación entera.

## Cuándo
- Build web de la app Expo (`expo export --platform web`) o cualquier app React web.
- Manejo de sesión en web, HTML enriquecido, enlaces externos, headers del hosting, analytics.
- Organización de estado y errores en componentes React (también aplica en nativo cuando la regla no es específica del navegador).

## Cuándo no
- Estructura Expo, expo-router, i18n y `testID`: rn-conventions.
- Almacenamiento seguro en nativo, permisos, deep links: mobile-security-privacy.
- Layout y accesibilidad: responsive-ui.

## Reglas
1. **Estado:** servidor con TanStack Query (hooks generados por orval desde el artefacto OpenAPI; nunca editados a mano); local con `useState`/`useReducer`; global de UI mínimo. Derivar en render en vez de sincronizar con `useEffect`. Gate: CI regenera el cliente y falla si hay diff.
2. **Error boundaries por ruta o sección**, no solo en la raíz, con reintento que resetea las queries (`QueryErrorResetBoundary`). En expo-router, cada ruta puede exportar `ErrorBoundary`. El fallback no muestra stack ni mensajes del servidor.
3. **Sin `dangerouslySetInnerHTML`** salvo contenido HTML que lo requiera, siempre saneado con DOMPurify justo antes de renderizar. Nunca `eval`, `new Function` ni `innerHTML` directo. Gate: Semgrep (reglas React de XSS).
4. **URLs dinámicas** (`href`, `src`, redirecciones post-login): validar protocolo (`https:` o rutas internas) y, para redirecciones, que el destino esté en una lista permitida. Enlaces externos con `rel="noopener noreferrer"`.
5. **Tokens en web: nunca en `localStorage`, `sessionStorage` ni IndexedDB.** Access token en memoria; refresh en cookie `HttpOnly; Secure; SameSite` que pone el back, con `Path` acotado al endpoint de refresh. Requiere CORS con `credentials` y lista de orígenes, y protección CSRF (ver nestjs-security). Gate: Semgrep taint §5.
6. **Sin PII en storage del navegador** ni en la URL (query params quedan en historial, logs y `Referer`). Preferencias no personales sí pueden ir en `localStorage`.
7. **CSP** en los headers del hosting del build web: `default-src 'self'`, `script-src` sin `'unsafe-inline'` ni `'unsafe-eval'`, `connect-src` solo a la API y terceros aprobados, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`. Además `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`. Verifica la CSP contra el build real (Playwright sin violaciones en consola). Cambiar CSP es tier alto.
8. **Analytics sin PII:** eventos con nombres y propiedades fijas, sin emails, nombres, RUT, montos asociados a la persona ni URLs con ids; id de usuario pseudónimo. Un tercero nuevo es tier alto y exige bloque de datos.
9. **Dependencias:** sin scripts de terceros por `<script>` sin SRI; preferir paquetes npm fijados por lockfile (pnpm).
10. **Tests:** Vitest/Jest + Testing Library con handlers MSW generados por orval; Playwright para E2E con `getByTestId`; cada test nombra su `SC-*`.

## Patrón
Sección con error boundary que reintenta las queries fallidas (`src/shared/ui/QueryBoundary.tsx`):
```tsx
import { Suspense, type ReactNode } from 'react';
import { QueryErrorResetBoundary } from '@tanstack/react-query';
import { ErrorBoundary } from 'react-error-boundary';
import { useTranslation } from 'react-i18next';
import { Button, LoadingState, Text, View } from '@/shared/ui';

export function QueryBoundary({ children, testID }: { children: ReactNode; testID: string }) {
  const { t } = useTranslation('common');
  return (
    <QueryErrorResetBoundary>
      {({ reset }) => (
        <ErrorBoundary
          onReset={reset} // al reintentar, las queries con error vuelven a ejecutarse
          onError={(error) => reportError(error)} // reporte sin PII: solo nombre y stack, sin props ni datos
          fallbackRender={({ resetErrorBoundary }) => (
            <View testID={`${testID}.error`} role="alert">
              {/* Mensaje genérico: nunca error.message del servidor */}
              <Text>{t('errors.generic')}</Text>
              <Button testID={`${testID}.retry`} onPress={resetErrorBoundary} title={t('actions.retry')} />
            </View>
          )}
        >
          <Suspense fallback={<LoadingState testID={`${testID}.loading`} />}>{children}</Suspense>
        </ErrorBoundary>
      )}
    </QueryErrorResetBoundary>
  );
}

declare function reportError(error: unknown): void; // wrapper del crash reporter con scrubbing
```
Las queries dentro de la sección usan `useSuspenseQuery` (o `throwOnError: true`) para que el boundary capture el error.

## Checklist de revisión
Resumen; la completa que carga `/review` está en [references/checklist-revision-web.md](references/checklist-revision-web.md).
- [ ] Cliente generado sin ediciones; datos del servidor vía TanStack Query.
- [ ] Error boundaries por sección con reintento y mensaje genérico.
- [ ] Sin `dangerouslySetInnerHTML` sin DOMPurify; URLs dinámicas validadas.
- [ ] Ningún token ni PII en `localStorage`/`sessionStorage`/IndexedDB ni en la URL.
- [ ] CSP y headers de seguridad presentes y probados contra el build.
- [ ] Analytics sin PII.

## Errores comunes
| Error | Corrección |
|---|---|
| `localStorage.setItem('accessToken', …)` | Memoria + refresh en cookie httpOnly |
| `<div dangerouslySetInnerHTML={{ __html: bio }} />` | Texto plano, o `DOMPurify.sanitize(bio)` si debe ser HTML |
| `window.location.href = params.next` | Validar contra lista de rutas internas |
| Un único boundary en la raíz | Boundary por ruta/sección con reset de queries |
| `script-src 'unsafe-inline'` "para que funcione" | Ajustar el build o usar hashes/nonces |
| `track('login', { email })` | `track('login', { method: 'password' })` |
| `useEffect` que copia datos de una query a estado | Derivar en render o `select` de la query |

## Referencias
- [references/checklist-revision-web.md](references/checklist-revision-web.md): checklist del front web para `/review`.
- Skills relacionadas: rn-conventions, mobile-security-privacy, responsive-ui, nestjs-security (CORS y CSRF), secure-by-design, privacy-by-design.
- Acuerdo §4 (CORS/CSP y terceros son tier alto), §5, §19 (estrategia React), §29 P4.
