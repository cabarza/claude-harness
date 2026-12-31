# Checklist de revisión del back (NestJS + Prisma)

La carga `/review` cuando el diff toca el repo con rol `api`. Incluye los ítems de nestjs-conventions y nestjs-security.

## Contrato
- [ ] `contracts/openapi.yaml` cambió en el mismo PR (o en uno anterior enlazado) con su change-id.
- [ ] Cada propiedad nueva tiene `x-data-classification`.
- [ ] Spectral y oasdiff sin errores; un breaking change está justificado y es tier alto.
- [ ] Los tests de integración validan las respuestas contra el contrato (jest-openapi), incluidos los errores.

## Estructura
- [ ] Código nuevo dentro del módulo de su dominio; sin imports circulares.
- [ ] Controllers sin Prisma ni reglas de negocio.
- [ ] Respuestas mapeadas a DTOs; nunca entidades Prisma ni campos fuera del contrato.
- [ ] DTOs de entrada con los mismos límites del contrato (longitudes, rangos, enums, formatos).
- [ ] Paginación con límite máximo en el servidor.

## Errores
- [ ] Todo error sale como `application/problem+json` (RFC 9457).
- [ ] Un 500 no expone stack, SQL, nombres de tablas ni mensajes de Prisma.
- [ ] Un recurso ajeno responde igual que uno inexistente (404), sin filtrar existencia.

## Datos y Prisma
- [ ] Sin `prisma migrate`, `prisma db push` ni carpeta `prisma/migrations/`.
- [ ] `schema.prisma` coincide con lo que produce `prisma db pull` sobre el esquema del PR de `liquibase` enlazado.
- [ ] Consultas que leen recursos de un usuario filtran por el dueño en el `where` (BOLA).
- [ ] Sin `$queryRawUnsafe`/`$executeRawUnsafe` con entrada del usuario; usar `$queryRaw` con template tag.
- [ ] Transacciones (`$transaction`) donde hay escrituras múltiples dependientes.

## Seguridad
- [ ] Cada endpoint nuevo tiene guard de authn; los públicos están marcados explícitamente y coinciden con `security: []` del contrato.
- [ ] Authz por rol/scope y por ownership del recurso.
- [ ] Rate limit más estricto en login, registro, recuperación de contraseña y uploads.
- [ ] Sin secretos ni URLs internas en el código; config validada al arrancar.
- [ ] Logs estructurados con `redact`; sin bodies, tokens ni campos `personal`/`sensitive`.
- [ ] Uploads con límite de tamaño, tipo verificado por contenido y bucket privado.

## Tests
- [ ] Cada `SC-*` afectado tiene un test que lo nombra.
- [ ] Integración con Testcontainers (Postgres con el changelog real), no con Prisma simulado.
- [ ] Hay tests negativos: 400 por campo extra, 401 sin token, 403/404 por recurso ajeno, 429 por rate limit.
- [ ] Sin `.only`, `.skip` sin cuarentena, ni umbrales rebajados (lo bloquea `test-integrity`).
