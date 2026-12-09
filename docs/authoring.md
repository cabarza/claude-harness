# Cómo escribir componentes del harness

Guía para quien agrega o modifica skills, agentes o comandos (personas o subagentes).

## Skills (`plugins/<plugin>/skills/<nombre>/SKILL.md`)

- **Frontmatter:** solo `name` (kebab-case, igual que la carpeta) y `description`.
- **`description`:** dice *cuándo* usarla, nunca *qué pasos sigue*.
  - Empieza con "Usar cuando…".
  - Incluye disparadores concretos y palabras clave en español y en inglés (nombres de librerías, archivos, errores).
  - Máximo unos 400 caracteres.
- **Cuerpo en español** y conciso: **≤ 150 líneas**. El detalle va en `references/*.md`, que el agente carga solo si lo necesita (optimización de tokens, §8). Los identificadores de código van en inglés.
- **Estructura:**
  1. `# Título`
  2. `## Principio`: 1–3 líneas.
  3. `## Cuándo` y `## Cuándo no`.
  4. `## Reglas`: verificables, numeradas e imperativas. Cada regla dice qué gate determinista la comprueba, si existe (lint, Spectral, Semgrep, `harness …`, test).
  5. `## Patrón`: un solo ejemplo excelente, ejecutable y comentado.
  6. `## Checklist de revisión`: lo que usa `/review`.
  7. `## Errores comunes`: tabla.
  8. `## Referencias`: enlaces a `references/` y a skills relacionadas (por nombre, sin `@`).
- **No dupliques** lo que ya imponen los hooks o la CI: referéncialo.
- **No uses** datos reales, secretos, nombres de clientes ni URLs internas.
- **Acuerdo:** respeta `docs/acuerdo-arquitectura-harness.md`, sobre todo las §28 y §29, que mandan sobre el resto.

## Agentes (`plugins/<plugin>/agents/<nombre>.md`)

- **Frontmatter:**
  - `name` y `description`;
  - `tools`: lista mínima;
  - `model`: `haiku` o `sonnet`;
  - `skills`: solo las del pack que corresponda.
- **El cuerpo es el system prompt** y contiene, en este orden:
  1. el rol;
  2. las entradas que recibe;
  3. los límites, con lo que nunca hace;
  4. el procedimiento;
  5. el **contrato de salida**: JSON o una tabla de findings con formato fijo.

## Comandos (`plugins/<plugin>/commands/<nombre>.md`)

- **Frontmatter:** `description` y `argument-hint`.
- **El cuerpo es el prompt** que ejecuta el agente principal y debe:
  - usar primero los scripts deterministas (`harness …`, `task …`) y después el LLM;
  - delegar en subagentes según §21, con un máximo de 3 en paralelo;
  - terminar con un resumen breve para la persona.
