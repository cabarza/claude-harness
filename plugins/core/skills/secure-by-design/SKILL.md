---
name: secure-by-design
description: Usar cuando se diseña, implementa o revisa código expuesto a red o a input externo: endpoints, auth/authz, guards, tokens, validación, llamadas salientes, CORS, headers, rate limit, secretos o dependencias nuevas. Keywords: OWASP ASVS L2, API Security Top 10, BOLA, BFLA, IDOR, SSRF, injection, helmet, throttler, secrets, security review.
---

# Seguro por diseño (ASVS L2 + OWASP API Top 10)

## Principio
Denegar por defecto, validar en la frontera y autorizar **cada objeto y cada función** en el servidor. El cliente nunca es una frontera de confianza.

## Cuándo
- Operación nueva o modificada, código de auth/authz, input externo (HTTP, archivos, webhooks, deep links).
- Llamadas salientes a URLs, cambios de CORS/CSP/headers, dependencias nuevas o de versión mayor.
- `/review` de cualquier diff de tier medio o alto.

## Cuándo no
- Datos personales (base legal, retención, enmascarado): `privacy-by-design`.
- Modelo de amenazas formal de tier alto: `threat-model`.
- Detalle por framework: `nestjs-security`, `react-conventions`, `mobile-security-privacy`. CI y supply chain: `ci-pipelines`, `supply-chain`.

## Reglas
Lo que ya bloquean los hooks (leer `.env*`/llaves, leer o tocar secretos de CI, `--no-verify`, desplegar) no se repite aquí: ver `plugins/core/lib/policy.mjs` y `bash-guard.mjs`.

1. **Autenticación en todas las operaciones** salvo las públicas justificadas en la propuesta. Gate: `security` por operación en OpenAPI (`api-first`); `harness triage` sube a alto ante `security: []`, scopes cambiados o código en `**/auth/**`, guards y strategies.
2. **BOLA / IDOR (API1).** Toda consulta a un recurso de usuario filtra por el sujeto del token en la misma query (`where: { id, ownerId }`). Recurso ajeno ⇒ **404**, no 403, para no revelar existencia. Gate: test de integración con dos usuarios por cada operación con id (escenario `SC-*` de autorización).
3. **BFLA (API5).** Autorización por función con guard declarativo y deny-by-default (rol/scope requerido explícito). Nunca decidir permisos con flags que manda el cliente.
4. **Propiedades (API3).** DTO de entrada con lista blanca (`whitelist` + `forbidNonWhitelisted`); DTO de salida explícito, nunca la entidad de BD. Gate: `additionalProperties: false` en el contrato + validador OpenAPI en tests de integración.
5. **Validación en la frontera** de tipo, longitud, rango y formato; rechazo con 400/422 problem+json. Consultas siempre parametrizadas (Prisma/query builder); prohibido concatenar SQL o usar `$queryRawUnsafe` con input. Gate: Semgrep.
6. **Consumo de recursos (API4).** Límite de tamaño de body, `limit` con máximo en colecciones, timeouts en llamadas salientes y rate limit por usuario/IP en login, OTP, registro y operaciones costosas (429 con `Retry-After`).
7. **Flujos de negocio sensibles (API6).** Operaciones de dinero o de cuenta son idempotentes (`Idempotency-Key`) y con límites por usuario; las anomalías se registran sin PII.
8. **SSRF (API7).** No se hacen requests a URLs que vengan del usuario. Si es inevitable: allowlist de hosts y esquemas, resolver DNS y bloquear rangos privados, link-local y metadata (169.254.169.254), sin seguir redirecciones.
9. **Secretos.** Solo por variables de entorno inyectadas desde el vault/OIDC (§11); nunca en código, tests, fixtures, logs, mensajes de error ni en el bundle del cliente. Gate: gitleaks en CI.
10. **Errores y logs.** Respuestas sin stack traces, SQL ni detalles internos; logs estructurados sin tokens, contraseñas ni PII (`privacy-by-design`). Gate: Semgrep taint (§5).
11. **Configuración (API8).** Headers de seguridad (helmet o equivalente: HSTS, `X-Content-Type-Options`, `frame-ancestors`), CORS con allowlist explícita de orígenes (nunca `*` con credenciales), métodos y headers mínimos. Cambiar CORS/CSP es tier alto (`harness triage`).
12. **Inventario (API9).** Toda ruta expuesta está en el contrato; sin endpoints de debug ni versiones viejas olvidadas. Gate: validador OpenAPI + Schemathesis (tier medio/alto).
13. **Consumo de terceros (API10).** Las respuestas de APIs externas se validan igual que el input del usuario; webhooks entrantes con verificación de firma y anti-replay.
14. **Credenciales y sesión.** Contraseñas con argon2id o bcrypt (nunca hash rápido); tokens con expiración corta y verificación de firma, `alg` fijado y `aud`/`iss` validados.
15. **Dependencias.** Pinning por lockfile, sin paquetes abandonados; CVE crítico con fix ⇒ bloquea (Trivy/OSV, §11). Dependencia nueva = tier medio (`harness triage`).

## Patrón
Lectura protegida contra BOLA en NestJS + Prisma (el guard y los decoradores los define `nestjs-security`):

```ts
@Controller('v1/savings-goals')
@UseGuards(JwtAuthGuard, ScopesGuard)            // deny-by-default: sin token ⇒ 401
export class SavingsGoalsController {
  constructor(private readonly goals: SavingsGoalsService) {}

  @Get(':id')
  @RequireScopes('goals:read')                     // BFLA: función autorizada explícitamente
  async get(
    @Param('id', new ParseUUIDPipe()) id: string,  // validación en la frontera ⇒ 400
    @CurrentUser() user: AuthUser,                 // sujeto tomado del token, nunca del body/query
  ): Promise<SavingsGoalDto> {
    const goal = await this.goals.findOwned(id, user.id);
    if (!goal) throw new NotFoundException();      // ajeno o inexistente: misma respuesta (404)
    return SavingsGoalDto.from(goal);              // DTO de salida: no expone columnas internas
  }
}

// En el servicio: el filtro de propietario va EN la query, no después.
findOwned(id: string, ownerId: string) {
  return this.prisma.savingsGoal.findFirst({ where: { id, ownerId } });
}
```
Test asociado: el usuario B pide la meta del usuario A ⇒ 404 (`SC-<TICKET>-n`).

## Checklist de revisión
- [ ] Cada operación nueva tiene `security` y guard; las públicas están justificadas en la propuesta.
- [ ] Cada acceso por id filtra por propietario en la query y hay test con dos usuarios.
- [ ] Roles/scopes declarados por función; nada de permisos desde el cliente.
- [ ] DTOs de entrada con whitelist y de salida explícitos; límites de tamaño y paginación.
- [ ] Sin SQL concatenado ni raw unsafe con input.
- [ ] Rate limit en auth/OTP/registro y operaciones costosas; idempotencia en dinero.
- [ ] Sin URLs salientes controladas por el usuario, o con allowlist + bloqueo de rangos privados.
- [ ] Sin secretos ni PII en código, logs, errores o bundle; gitleaks y Semgrep limpios.
- [ ] Headers de seguridad y CORS con allowlist; cambios de CORS/CSP marcados tier alto.
- [ ] Dependencias nuevas justificadas, sin CVE crítico con fix.

## Errores comunes
| Error | Corrección |
|---|---|
| `findUnique({ where: { id } })` y luego comparar dueño | Filtro `{ id, ownerId }` en la misma query |
| 403 para recurso ajeno | 404: no revelar existencia |
| `userId` en el body para "crear a nombre de" | El sujeto sale siempre del token |
| `enableCors({ origin: true, credentials: true })` | Allowlist explícita de orígenes por ambiente |
| Devolver la entidad Prisma | DTO de salida con campos clasificados |
| `catch (e) { return e.message }` | problem+json genérico; detalle solo al log sin PII |
| `fetch(req.body.callbackUrl)` | Allowlist de hosts o no permitirlo |

## Referencias
- `references/checklist.md`: checklist extendido ASVS L2 / API Top 10 por área para `/review`.
- Skills: `api-first`, `privacy-by-design`, `threat-model`, `nestjs-security`, `mobile-security-privacy`, `supply-chain`.
- OWASP API Security Top 10 (2023) y OWASP ASVS nivel 2.
