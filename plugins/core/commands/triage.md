---
description: Clasifica el riesgo (bajo/medio/alto) del diff actual y explica qué gates aplica
argument-hint: [--base <rama>]
---

Ejecuta `harness triage --json $ARGUMENTS` en el repo actual. Después resume en 5 líneas o menos:

- **Tier y señales:** el tier resultante y las señales principales que lo explican.
- **Qué implica el tier:**
  - bajo: un solo agente trabajando con TDD;
  - medio: oleadas de subagentes, bloque de datos, revisores condicionales y mutation testing como gate (repos con `mutation: required`);
  - alto: threat model validado por una persona, ejecución secuencial y mutation testing como gate (igual que en medio).
- **Revisores condicionales:** cuáles se activarían en `/review`.

No modifiques nada.
