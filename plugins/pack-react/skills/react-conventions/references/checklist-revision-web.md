# Checklist de revisión del front web (React / Expo web)

La carga `/review` cuando el diff toca código que corre en navegador. Los ítems móviles están en `rn-conventions/references/checklist-revision-movil.md` y los de UI en responsive-ui.

## Estado y datos
- [ ] Cliente API generado (orval) sin ediciones manuales.
- [ ] Datos del servidor solo con TanStack Query; sin copiarlos a estado local o global.
- [ ] Mutaciones invalidan o actualizan las queries afectadas.
- [ ] Estados de carga, vacío y error explícitos.

## Errores
- [ ] Error boundary por ruta o sección, con reintento que resetea queries.
- [ ] Fallbacks con mensaje genérico; sin `error.message`, stack ni detalle del servidor en pantalla.
- [ ] El reporte de errores pasa por el wrapper con scrubbing.

## XSS y navegación
- [ ] Sin `dangerouslySetInnerHTML`, o con DOMPurify inmediatamente antes de renderizar.
- [ ] Sin `eval`, `new Function`, `innerHTML`, `document.write`.
- [ ] `href`/`src`/redirecciones dinámicas con protocolo validado y lista permitida.
- [ ] Enlaces externos con `rel="noopener noreferrer"`.

## Sesión y storage
- [ ] Ningún token en `localStorage`, `sessionStorage` ni IndexedDB.
- [ ] Refresh en cookie `HttpOnly; Secure; SameSite` puesta por el back; CORS con lista de orígenes y protección CSRF del lado del back.
- [ ] Sin PII en storage del navegador, en query params ni en títulos de página.
- [ ] Logout limpia la memoria de sesión y la caché de queries.

## Headers y terceros
- [ ] CSP sin `'unsafe-inline'`/`'unsafe-eval'` en `script-src`, `frame-ancestors 'none'`, `object-src 'none'`.
- [ ] HSTS, `nosniff` y `Referrer-Policy` configurados en el hosting.
- [ ] La suite Playwright no registra violaciones de CSP en consola.
- [ ] Scripts de terceros solo aprobados, con SRI si se cargan por `<script>`; tercero nuevo con bloque de datos (tier alto).
- [ ] Analytics con eventos sin PII e id pseudónimo.

## Tests
- [ ] Unit con Testing Library + MSW generado; E2E con `getByTestId`.
- [ ] Cada escenario nombra su `SC-*`; sin `.only` ni `.skip` sin cuarentena.
