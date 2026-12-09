# Plantilla de threat.md

````markdown
# Threat model <TICKET>-<slug>
**Tier:** alto (<señales de harness triage>) · **Validado por:** <persona>, <AAAA-MM-DD>

## Activos
- <activo> (<clasificación o impacto>) · …

## Fronteras
<origen> ⇄ <destino> (<red / tercero>) · …

<!-- opcional, ≤ 10 nodos -->
```mermaid
flowchart LR
  app[App] -->|HTTPS + JWT| api[API]
  api -->|SQL| db[(PostgreSQL)]
  api -->|HTTPS| ext[Tercero]
```

## Amenazas
| # | Elemento | STRIDE/LINDDUN | Amenaza | Mitigación | Verificación |
|---|---|---|---|---|---|
| T1 | | | | | SC-<TICKET>-n / gate / revisión |

## Riesgos aceptados
- <amenaza>: <motivo>. Acepta: <persona>.
````

## Preguntas guía STRIDE (por elemento que cruza una frontera)

| Categoría | Pregunta | Mitigaciones típicas |
|---|---|---|
| **S**poofing | ¿Alguien puede hacerse pasar por un usuario, servicio o webhook? | Auth fuerte, verificación de firma, mTLS/OIDC entre servicios |
| **T**ampering | ¿Se puede alterar un dato en tránsito, en BD o en el cliente? | TLS, validación en servidor, integridad (HMAC), constraints de BD |
| **R**epudiation | ¿Puede alguien negar una acción de dinero o de cuenta? | Registro de auditoría append-only sin PII, con id de correlación |
| **I**nformation disclosure | ¿Qué se filtra en respuestas, errores, logs, URLs, caches? | DTOs de salida, problem+json genérico, redact, cifrado de campo |
| **D**enial of service | ¿Qué recurso se agota (CPU, BD, cuota de tercero, dinero)? | Rate limit, límites de tamaño/paginación, timeouts, topes |
| **E**levation of privilege | ¿Se puede acceder a objetos o funciones ajenas? | Authz por objeto (BOLA) y por función (BFLA), deny-by-default |

## Preguntas guía LINDDUN-lite (solo con datos personal/sensitive)

| Categoría | Pregunta | Mitigaciones típicas |
|---|---|---|
| **L**inking | ¿Se pueden cruzar datos de distintos contextos para perfilar al titular? | Identificadores seudónimos por contexto, sin joins innecesarios |
| **I**dentifying | ¿Se puede identificar o enumerar a una persona? | Respuestas uniformes, IDs opacos, agregados con umbral |
| **N**on-repudiation | ¿El sistema obliga al titular a dejar pruebas que no desea? | Solo si aplica; registrar lo mínimo |
| **D**etecting | ¿Se puede deducir que alguien es usuario por efectos laterales? | Mismos tiempos y mensajes exista o no la cuenta |
| **D**ata disclosure | ¿Se expone más dato del necesario (a terceros, logs, analytics)? | Minimización, enmascarado, datos seudónimos a terceros |
| **U**nawareness / unintervenability | ¿El titular sabe y puede ejercer sus derechos? | Aviso de privacidad, export y borrado por titular |
| **N**on-compliance | ¿Falta base legal, retención o registro? | Bloque de datos completo, job de purgado con test |
