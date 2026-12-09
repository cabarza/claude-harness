# Checklist extendido: ASVS L2 + OWASP API Security Top 10 (2023)

Uso: `/review` y `security-privacy-reviewer` recorren solo las áreas que toca el diff. Cada ítem indica el gate determinista que lo cubre, si existe; lo demás es revisión.

## Mapa API Top 10 (2023) → reglas de la skill

| ID | Riesgo | Regla | Gate |
|---|---|---|---|
| API1 | Broken Object Level Authorization | 2 | Test de integración con dos usuarios |
| API2 | Broken Authentication | 1, 14 | `harness triage` (alto en código de auth), tests |
| API3 | Broken Object Property Level Authorization | 4 | `additionalProperties: false` + validador OpenAPI |
| API4 | Unrestricted Resource Consumption | 6 | Spectral (`maximum` en `limit`), tests 429 |
| API5 | Broken Function Level Authorization | 3 | Tests por rol/scope |
| API6 | Unrestricted Access to Sensitive Business Flows | 7 | Tests de idempotencia y límites |
| API7 | Server Side Request Forgery | 8 | Semgrep, revisión |
| API8 | Security Misconfiguration | 11 | `harness triage` (alto en CORS/CSP), ZAP baseline (tier alto) |
| API9 | Improper Inventory Management | 12 | Validador OpenAPI, Schemathesis |
| API10 | Unsafe Consumption of APIs | 13 | Tests con WireMock, revisión |

## Autenticación y sesión (ASVS L2)
- [ ] Contraseñas: argon2id o bcrypt con coste adecuado; longitud mínima según la versión de ASVS adoptada, se permiten contraseñas largas y no se imponen reglas de composición.
- [ ] Comprobación contra contraseñas filtradas/comunes al registrarse o cambiarla.
- [ ] Bloqueo progresivo o rate limit en login, recuperación y OTP; mensajes que no revelan si la cuenta existe.
- [ ] Tokens: firma verificada, `alg` fijado en el servidor, `exp` corto, `aud` e `iss` validados; refresh rotado e invalidable.
- [ ] Cierre de sesión y cambio de contraseña invalidan sesiones/refresh tokens.
- [ ] Recuperación de cuenta con token de un solo uso, expiración corta y sin enumeración.

## Control de acceso
- [ ] Deny-by-default a nivel de módulo/controlador; las rutas públicas son excepción explícita.
- [ ] Autorización en el servidor para cada objeto (propietario o tenant en la query) y cada función (rol/scope).
- [ ] Operaciones administrativas separadas y con scope propio.
- [ ] Sin IDs secuenciales expuestos donde la enumeración importe (usar UUID).

## Validación, inyección y salida
- [ ] Validación por esquema en la frontera (DTO/zod/class-validator) con whitelist.
- [ ] Consultas parametrizadas; sin `eval`, `Function`, plantillas con input ni deserialización insegura.
- [ ] Subida de archivos: tamaño máximo, tipo por contenido (no por extensión), nombre generado, almacenamiento fuera del webroot.
- [ ] Redirecciones solo a destinos de una allowlist.
- [ ] Salida codificada según contexto en web (lo detalla `react-conventions`).

## Comunicación y configuración
- [ ] TLS en todos los ambientes expuestos; HSTS en web.
- [ ] Headers: `Content-Security-Policy` (web), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `frame-ancestors`/`X-Frame-Options`.
- [ ] CORS: allowlist por ambiente; nunca `*` con credenciales; preflight con métodos/headers mínimos.
- [ ] Sin endpoints de debug, Swagger UI ni stack traces en ambientes no locales (o protegidos).

## Secretos y criptografía
- [ ] Secretos solo por entorno/vault con OIDC (§11); nada en repo, imagen ni bundle del cliente.
- [ ] Algoritmos estándar de librerías mantenidas; sin crypto propia; aleatoriedad con CSPRNG.
- [ ] Rotación posible sin redeploy de código.
- [ ] Cambios en crypto o secretos son tier alto (`harness triage`).

## Logging y errores
- [ ] Eventos de seguridad registrados (login fallido, acceso denegado, cambios de permisos) sin PII ni tokens.
- [ ] Errores al cliente como problem+json genérico con un id de correlación.

## Dependencias y build
- [ ] Lockfile commiteado y `--frozen-lockfile` en CI.
- [ ] Sin CVE crítico con fix disponible (Trivy/OSV).
- [ ] Dependencia nueva: mantenida, licencia compatible, sin scripts de instalación sospechosos.
