---
name: nestjs-security
description: Usar cuando se toca autenticación, autorización, guards, JWT, contraseñas, CORS, headers, rate limit, secretos, logging de seguridad o subida de archivos en el back NestJS. Keywords - NestJS guard, CanActivate, JWT, @nestjs/jwt, passport, BOLA, IDOR, ownership, helmet, @nestjs/throttler, CORS, argon2, SSM, S3, MinIO, presigned URL, upload, multer.
---

# Seguridad NestJS

## Principio
Denegar por defecto: todo endpoint exige identidad salvo que se marque público, y toda lectura o escritura de un recurso verifica que pertenece a quien lo pide. El resto (headers, rate limit, CORS, secretos) se configura una vez en el bootstrap y no se negocia por endpoint.

## Cuándo
- Código en `**/auth/**`, `*.guard.ts`, `*.strategy.ts`, `main.ts` (helmet, CORS, throttler) o endpoints con recursos de un usuario.
- Contraseñas, tokens, sesiones, uploads a S3/MinIO, nuevas variables secretas.
- Todo esto es tier alto por triage (§4): requiere threat model y aprobación humana.

## Cuándo no
- Estructura, DTOs, errores y Prisma en general: nestjs-conventions.
- Principios transversales (ASVS, API Top 10): secure-by-design; minimización y retención: privacy-by-design.
- Almacenamiento de tokens en el cliente: mobile-security-privacy y react-conventions.

## Reglas
1. **Guard de authn global** (`APP_GUARD`) y decorador `@Public()` explícito para las excepciones, que deben coincidir con `security: []` del contrato. Gate: Spectral (operación sin `security`) + test 401 por endpoint.
2. **Authz en dos niveles:** rol/scope con guard (`@Roles`/`@Scopes`) y **ownership** en el service: la consulta filtra por `ownerId` del usuario autenticado (`where: { id, ownerId }`). Recurso ajeno = 404, igual que inexistente. Gate: test de integración con dos usuarios (BOLA).
3. **El id de usuario sale del token**, nunca del body, query ni path. Gate: revisión + test.
4. **JWT:** algoritmo fijo en la verificación (sin `none` ni lista abierta), `exp` corto para el access token (minutos), `iss`/`aud` validados, refresh token rotado, de un solo uso y revocable en servidor. Clave por variable de entorno.
5. **Contraseñas con argon2id** (`argon2.hash(pw, { type: argon2.argon2id })` y `argon2.verify`). Nunca bcrypt nuevo, SHA ni cifrado reversible. Mensaje de error de login genérico.
6. **`helmet()`** en el bootstrap. Para una API JSON basta su configuración por defecto; no deshabilites headers sin justificación en el PR.
7. **Rate limit con `@nestjs/throttler`** global y límite más estricto (`@Throttle`) en login, registro, recuperación de contraseña y uploads. Detrás de un proxy, configura `trust proxy` para usar la IP real. Gate: test que espera 429.
8. **CORS restrictivo:** `origin` como lista explícita desde config (nunca `*` con `credentials: true`, ni reflejar el `Origin`), métodos y headers mínimos. Cambiar CORS es tier alto. Si el front web usa cookie httpOnly, `SameSite` + token anti-CSRF o verificación de `Origin`.
9. **Secretos solo por entorno** (inyectados desde SSM Parameter Store/vault en el host): nunca en código, tests, `compose.yaml` ni logs. El agente no lee `.env*` (lo bloquea el hook); en el README van solo los nombres. Gate: gitleaks en CI.
10. **Logging seguro:** registra eventos de seguridad (login fallido, 403, rate limit) con id de usuario pseudónimo y request id; nunca contraseñas, tokens, `Authorization`, cookies ni campos `personal`/`sensitive`. Gate: Semgrep taint (§5).
11. **Uploads:** preferir URL prefirmada (PUT) con expiración corta, `Content-Type` y tamaño acotados, key aleatoria generada por el servidor (sin nombre del usuario) y bucket privado. Si el archivo pasa por el back: límite de tamaño en multer, tipo verificado por *magic bytes* (no por extensión ni `mimetype` del cliente) y nunca rutas del sistema de archivos con el nombre original. Descargas con URL prefirmada de lectura tras verificar ownership.
12. **Errores sin oráculos:** sin stack, sin "usuario no existe" vs "contraseña incorrecta", sin detalles de Prisma (filtro de nestjs-conventions).

## Patrón
Guard global + `@Public()` + ownership en el service (BOLA):
```ts
import { CanActivate, ExecutionContext, Injectable, NotFoundException, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service'; // PrismaClient envuelto como provider

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true); // debe coincidir con `security: []` del contrato

@Injectable()
export class JwtAuthGuard implements CanActivate { // registrado como APP_GUARD en AppModule
  constructor(private readonly jwt: JwtService, private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest();
    const [scheme, token] = String(req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException();
    try {
      // Algoritmo, issuer y audience fijos: no se aceptan los que proponga el token.
      const payload = await this.jwt.verifyAsync<{ sub: string }>(token, {
        algorithms: ['HS256'], issuer: 'piggy-bank-back', audience: 'piggy-bank-app',
      });
      req.user = { id: payload.sub };
      return true;
    } catch {
      throw new UnauthorizedException(); // sin detalle: no distingue expirado de inválido
    }
  }
}

@Injectable()
export class GoalsService {
  constructor(private readonly prisma: PrismaService) {}

  async findOne(userId: string, goalId: string) {
    // Ownership en la consulta: un recurso ajeno es indistinguible de uno inexistente.
    const goal = await this.prisma.savingsGoal.findFirst({ where: { id: goalId, ownerId: userId } });
    if (!goal) throw new NotFoundException();
    return goal;
  }
}
```
El controller pasa `req.user.id` (de un decorador `@CurrentUser()`), nunca un `userId` recibido del cliente.

## Checklist de revisión
- [ ] Endpoints nuevos protegidos o `@Public()` coherente con el contrato.
- [ ] Ownership verificado en la consulta; test con un segundo usuario que espera 404.
- [ ] JWT con algoritmo, `iss`, `aud` y `exp` corto; refresh rotado y revocable.
- [ ] argon2id; errores de login genéricos.
- [ ] helmet, throttler (estricto en auth) y CORS con lista explícita.
- [ ] Sin secretos en código/tests/compose; gitleaks en verde.
- [ ] Logs sin tokens ni PII.
- [ ] Uploads acotados en tamaño y tipo, bucket privado, keys aleatorias.
La lista completa está en la checklist del back de nestjs-conventions.

## Errores comunes
| Error | Corrección |
|---|---|
| `findUnique({ where: { id } })` y luego comparar dueño en el controller | Filtro por `ownerId` en la consulta del service |
| Responder 403 a un recurso ajeno | 404: no confirmar que existe |
| `userId` en el body de la petición | Tomarlo del token |
| `jwt.verify` sin `algorithms` | Lista fija de algoritmos + `iss`/`aud` |
| `app.enableCors()` sin opciones | `origin` con lista desde config |
| Validar uploads por extensión | *Magic bytes* + tamaño máximo |
| Secreto de prueba "temporal" en un test | Variable de entorno generada en el setup del test |

## Referencias
- Checklist completa: `nestjs-conventions/references/checklist-revision-back.md`.
- Skills relacionadas: nestjs-conventions, secure-by-design, privacy-by-design, threat-model, react-conventions (cookies y CSRF en web).
- Acuerdo §4 (tier alto en auth/CORS/secretos), §5, §7 (hooks de secretos), §18 (SSM).
