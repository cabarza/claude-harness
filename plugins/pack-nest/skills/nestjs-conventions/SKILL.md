---
name: nestjs-conventions
description: Usar cuando se crea o modifica código del back NestJS - módulos, controllers, services, DTOs, pipes, exception filters, config, acceso a datos con Prisma o tests (Jest, Supertest, Testcontainers). Keywords - NestJS, @Module, @Controller, DTO, class-validator, zod, ValidationPipe, ExceptionFilter, problem+json, RFC 9457, Prisma, prisma db pull, ConfigModule, nestjs-pino, contracts/openapi.yaml.
---

# Convenciones NestJS

## Principio
El contrato `contracts/openapi.yaml` manda y el esquema lo manda Liquibase. El back implementa ambos: controllers finos, lógica en services por dominio, errores RFC 9457 y Prisma solo como cliente generado por introspección.

## Cuándo
- Endpoints, módulos, DTOs, pipes, filters, interceptors o config del repo con rol `api`.
- Ajustar el back a un cambio de contrato o de esquema.
- Tests unitarios y de integración del back.

## Cuándo no
- Authn/authz, CORS, rate limit, uploads, secretos: nestjs-security.
- Diseño del contrato (paginación, versionado, clasificación): api-first.
- Cambios de esquema: liquibase-migrations (el PR de `liquibase` va antes).

## Reglas
1. **Contract-first.** Edita primero `contracts/openapi.yaml` (con su change-id) y después el código. Nunca generes el contrato desde decoradores. Gate: Spectral + oasdiff en CI; jest-openapi en los tests de integración.
2. **Un módulo por dominio** (`src/<dominio>/`: `*.module.ts`, `*.controller.ts`, `*.service.ts`, `dto/`, `*.repository.ts` opcional). Sin imports circulares entre dominios; lo compartido va en `src/common/`. Gate: lint (`import/no-cycle` o equivalente).
3. **Controllers finos:** parsean, delegan en un service y devuelven un DTO de respuesta. Sin Prisma ni reglas de negocio en el controller. Gate: revisión + lint de imports.
4. **DTOs alineados al contrato:** mismo nombre de campos, tipos, `required`, formatos y límites (`maxLength`, `minimum`). Con class-validator (decoradores) o zod (`ZodValidationPipe`), uno solo por repo. Nunca devuelvas entidades Prisma: mapea a un DTO de respuesta con solo los campos del contrato.
5. **`ValidationPipe` global** con `whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`. Gate: test de integración que envía un campo extra y espera 400.
6. **Errores RFC 9457:** un `ExceptionFilter` global responde `application/problem+json` con `type`, `title`, `status`, `detail`, `instance`. Nunca filtra stack, SQL ni mensajes de Prisma. Errores de validación con la lista de campos inválidos (sin eco de valores). Gate: jest-openapi valida las respuestas de error.
7. **Prisma por introspección:** `prisma db pull` contra una BD migrada por Liquibase → `prisma generate`. Prohibido `prisma migrate *` y `prisma db push`; no edites a mano `schema.prisma` salvo `@map`/nombres de relación que `db pull` conserve. Gate: pendiente; hoy ningún hook ni check lo bloquea, así que el revisor verifica que no exista `prisma/migrations/`.
8. **Config tipada:** `@nestjs/config` con validación al arrancar (zod o Joi); la app no levanta si falta una variable. Nada de `process.env` fuera del módulo de config.
9. **Logging estructurado sin PII:** `nestjs-pino` (o logger JSON equivalente) con `redact` de `authorization`, `cookie`, contraseñas, tokens y campos `personal`/`sensitive`. Nunca loguees bodies completos. Gate: Semgrep taint (§5).
10. **Tests:** unit con Jest (services con dependencias simuladas); integración con Supertest + Testcontainers (Postgres con el changelog de Liquibase aplicado) + jest-openapi. Cada test lleva su `SC-<KEY>-<n>-<m>` en el nombre. Gate: `harness spec-coverage`, diff-coverage ≥ 80 %, `harness test-integrity`.
11. **pnpm** como gestor de paquetes; nada de `npm install`/`yarn` (el hook pregunta).

## Patrón
Filtro RFC 9457 global y bootstrap (`src/main.ts` + `src/common/problem-details.filter.ts`):
```ts
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Request, Response } from 'express';
import { AppModule } from './app.module';

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const isHttp = exception instanceof HttpException;
    const status = isHttp ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const body = isHttp ? exception.getResponse() : undefined;
    // Detalle solo de errores HTTP controlados; un 500 nunca expone el motivo.
    const errors = typeof body === 'object' && body && 'message' in body && Array.isArray(body.message) ? body.message : undefined;
    if (!isHttp) this.logger.error({ err: exception, path: req.route?.path }, 'unhandled'); // ruta plantilla, sin ids

    res.status(status).type('application/problem+json').json({
      type: `https://errors.example.invalid/${status}`, // URI estable por tipo de error (definida en el contrato)
      title: HttpStatus[status] ?? 'Error',
      status,
      detail: isHttp && status < 500 ? (errors ? 'Validation failed' : exception.message) : 'Unexpected error',
      instance: req.url,
      ...(errors && { errors }), // mensajes de class-validator: nombran el campo, no repiten el valor
    });
  }
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.enableShutdownHooks(); // cierra Prisma y conexiones en SIGTERM del contenedor
  await app.listen(Number(process.env.PORT ?? 3000)); // única excepción: el puerto lo lee el bootstrap
}
void bootstrap();
```
Si el filtro necesita dependencias (config, logger inyectado), regístralo como `APP_FILTER` en `AppModule` en vez de `useGlobalFilters`.

## Checklist de revisión
Resumen; la completa que carga `/review` está en [references/checklist-revision-back.md](references/checklist-revision-back.md).
- [ ] El contrato cambió primero y el código coincide (jest-openapi en verde).
- [ ] Controller sin lógica ni Prisma; DTO de respuesta explícito.
- [ ] Errores como problem+json, sin stack ni detalles internos.
- [ ] Sin `prisma migrate`/`db push`; `schema.prisma` regenerado con `db pull`.
- [ ] Config validada; sin `process.env` disperso.
- [ ] Logs sin PII ni secretos.
- [ ] Tests con `SC-*` y Testcontainers para lo que toca BD.

## Errores comunes
| Error | Corrección |
|---|---|
| Jest no carga `@nestjs/*` 12 ("Must use import to load ES Module") | Son ESM-only: transformarlos con SWC en `jest.config` (`transformIgnorePatterns` que excluya `@nestjs`, `path-to-regexp` y demás ESM). Lo ajusta el orquestador antes de los tests, no el implementer |
| `pnpm test -- --ci` en scripts o Taskfile | pnpm 10 pasa el `--` y Jest toma `--ci` como patrón ("No tests found", exit 0): `pnpm test --ci` |
| Devolver el objeto de Prisma tal cual | DTO de respuesta con los campos del contrato |
| `ValidationPipe` sin `whitelist` | Pipe global con `whitelist` + `forbidNonWhitelisted` + `transform` |
| `throw new Error()` en un service | Excepción HTTP de Nest o de dominio mapeada en el filtro |
| `prisma migrate dev` para agregar una columna | PR en el repo `schema` → `prisma db pull` |
| Generar el OpenAPI con `@nestjs/swagger` y commitearlo como fuente | El YAML es la fuente; los decoradores, si se usan, no lo reemplazan |
| `console.log(req.body)` | Logger estructurado con `redact` y sin bodies |
| Mock de Prisma en tests de integración | Testcontainers con el esquema real de Liquibase |

## Referencias
- [references/checklist-revision-back.md](references/checklist-revision-back.md): checklist del back para `/review`.
- Skills relacionadas: nestjs-security, api-first, liquibase-migrations, test-strategy, privacy-by-design.
- Acuerdo §5 (clasificación y Semgrep), §19 (estrategia NestJS), §29 P2 y P3.
