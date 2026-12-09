---
name: privacy-by-design
description: Usar cuando un cambio crea, lee, guarda, expone o envía datos de personas (perfil, email, teléfono, RUT, montos, ubicación, dispositivo) o hay que llenar el bloque de datos de una propuesta. Keywords: PII, datos personales, Ley 21.719, GDPR, base legal, retención, borrado, masking, field encryption, data subject rights, logs, analytics, Sentry, AsyncStorage.
---

# Privacidad por diseño

## Principio
El mejor dato personal es el que no se recoge. Lo que se recoge tiene finalidad, base legal, plazo y dueño, y no sale de su frontera (ni a logs, ni a analytics, ni al dispositivo) sin una decisión explícita.

## Cuándo
- Propuesta de tier medio o alto: llenar el bloque de datos de 5 líneas (§5).
- Campo nuevo `personal`/`sensitive` en API, evento o tabla; tercero nuevo que recibe datos; logs, analytics, crash reporting o almacenamiento en el cliente.
- Pedidos de derechos del titular (acceso, rectificación, supresión, portabilidad, oposición) o purgado por retención.

## Cuándo no
- Controles técnicos generales (authz, validación, secretos): `secure-by-design`.
- Detalle de BD (RLS, pgcrypto, remarks, purgado): `postgres-data-protection`. Móvil: `mobile-security-privacy`.
- Interpretación legal definitiva: la decide una persona con asesoría; esta skill da el marco operativo.

## Reglas
1. **Clasifica todo.** Taxonomía única `public | internal | personal | sensitive`: en OpenAPI (`x-data-classification`, gate Spectral), en BD (`remarks` de cada columna, validado en CI) y en el bloque de datos. `personal` = identifica o se refiere a una persona identificable. `sensitive` = categorías especiales de la ley, credenciales y datos cuyo abuso causa daño directo (documento de identidad completo, datos de pago). **Los montos, saldos y movimientos financieros de una persona son `sensitive` por defecto** (situación socioeconómica, §29 P9) hasta que una opinión legal diga otra cosa.
2. **Minimización.** Cada campo nuevo justifica en la línea 3 del bloque por qué es imprescindible para la finalidad. Prefiere derivados (rango de edad en vez de fecha de nacimiento, últimos 4 dígitos en vez del número completo).
3. **Base legal y finalidad** antes de recoger. Referencia: Ley 21.719 (Chile, vigente desde el 1-dic-2026) y GDPR como estándar. Un dato recogido para una finalidad no se reutiliza para otra (p. ej. marketing) sin nueva base. Ver `references/marco-legal.md`.
4. **Retención explícita** por dato o entidad (plazo o evento) con mecanismo de borrado automatizado y probado (job de purgado + test). "Para siempre" no es un plazo.
5. **Fuera de logs, analytics, crash reports y storage del cliente.** Ningún dato `personal`/`sensitive` llega a loggers, `console`, analytics, Sentry/crash reporting, `localStorage` ni AsyncStorage. Gate: Semgrep con taint sobre lo marcado por el codegen (§5). Tokens en el dispositivo solo en secure storage (`mobile-security-privacy`).
6. **Enmascarado en la salida** cuando el consumidor no necesita el valor completo (`***1234`, `j***@dominio`). Se enmascara en el servidor, no en la UI.
7. **Cifrado de campo** para `sensitive` en reposo (además del cifrado de disco), con llave fuera de la BD y rotable. Búsqueda por igualdad mediante hash con clave (HMAC), nunca por el valor en claro.
8. **Exposición mínima.** Cada operación que devuelve `personal`/`sensitive` tiene `security` con scope propio y solo el titular (o un rol justificado) la ve. Nada personal en query/path (gate Spectral, `api-first`).
9. **Terceros.** Todo tercero nuevo que recibe datos (analytics, email, webhooks salientes) es tier alto (`harness triage`) y se declara en la línea 5 con qué datos recibe. Se envían identificadores seudónimos, no PII directa.
10. **Derechos del titular.** Todo dato `personal` nuevo es localizable por titular (para acceso/portabilidad) y borrable o anonimizable (supresión), incluidas copias derivadas (caches, índices, exports). Se cubre con un escenario `SC-*` cuando el cambio crea la entidad.
11. **Datos de prueba sintéticos.** Nunca datos reales en tests, seeds, fixtures, capturas ni tickets (`test-strategy`).

## Patrón
Bloque de datos (§5) bien llenado, para una propuesta que agrega el teléfono para OTP (ficticio):

```markdown
## Datos
1. `user.phone` (sensitive: canal de autenticación), `otp.attempts` (internal), `otp.codeHash` (sensitive, hash con TTL).
2. Finalidad: segundo factor de autenticación. Base legal: ejecución del contrato (seguridad de la cuenta); no se usa para marketing.
3. Minimización: solo el número en E.164; no se pide nombre del operador ni se guarda el OTP en claro; el código vive 5 min.
4. Retención: teléfono mientras la cuenta exista, borrado con la cuenta; OTP y contadores se purgan a las 24 h (job + SC-PROJ-30-5).
5. Exposición: solo el titular vía `getMyProfile` (`security: bearer [profile:read]`), enmascarado `+56 9 ****1234`; al proveedor SMS solo el número y el texto, sin otros datos.
```

Si el cambio no toca datos personales, el bloque es una sola línea: `N/A: no toca datos personales`.

Redacción de logs del lado back (complemento del gate Semgrep, no su sustituto):

```ts
// nestjs-pino: redacta campos conocidos en request/response logs.
LoggerModule.forRoot({
  pinoHttp: {
    redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'req.body.phone', 'req.body.password'], censor: '[REDACTED]' },
  },
});
```

## Checklist de revisión
- [ ] Bloque de datos con 5 líneas coherentes con el contrato y los `remarks`, o `N/A` verdadero.
- [ ] Cada campo `personal`/`sensitive` nuevo tiene justificación de minimización, base legal y retención con mecanismo de borrado.
- [ ] Sin PII en logs, analytics, crash reports, storage del cliente, mensajes de error ni URLs.
- [ ] `sensitive` cifrado a nivel de campo o justificado por qué no; enmascarado donde no se necesita completo.
- [ ] Terceros nuevos declarados, con datos seudónimos y tier alto.
- [ ] La entidad nueva es exportable y borrable por titular (escenario SC si aplica).
- [ ] Datos de prueba sintéticos.

## Errores comunes
| Error | Corrección |
|---|---|
| "Base legal: consentimiento" para todo | Usa la base que corresponde (contrato, obligación legal…); el consentimiento debe poder retirarse |
| Retención "indefinida" | Plazo o evento + job de purgado con test |
| `logger.info({ user })` | Loguea `userId` seudónimo, nunca el objeto |
| Email como `distinct_id` en analytics | Identificador seudónimo aleatorio |
| Enmascarar con CSS en la UI | Enmascarar en el servidor; el valor completo no viaja |
| Borrar la fila pero no exports/caches | Inventaria copias derivadas en la línea 4 |
| Datos de un usuario real para "reproducir un bug" | Reproducir con datos sintéticos |

## Referencias
- `references/marco-legal.md`: Ley 21.719 y GDPR en lo operativo (bases, derechos, brechas).
- Skills: `change-proposal`, `api-first`, `secure-by-design`, `threat-model` (LINDDUN), `postgres-data-protection`, `mobile-security-privacy`.
- Acuerdo §4, §5, §10.
