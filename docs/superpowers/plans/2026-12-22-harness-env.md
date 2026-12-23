# `harness env` — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (ejecución nativa, ya acordada).

**Goal:** Cargar y documentar las variables de cada ambiente desde un manifiesto revisado por PR.

**Architecture:** `lib/vars.mjs` valida el manifiesto; `scripts/env.mjs` resuelve valores, compara, escribe y documenta; `bash-guard` decide cuándo se pide aprobación.

**Spec:** `docs/superpowers/specs/2026-12-22-harness-env-design.md`

## Global Constraints
Sin dependencias nuevas; mensajes en español; nunca se imprimen secretos ni outputs no declarados; `apply` solo usa `origin/develop`; versión 0.2.17 en la rama `feature/harness-secrets-stdin`.

## Review Focus
1. `--env staging --env prod`: el guard debe pedir confirmación (también en `secrets generate`).
2. Un `backend.tf` modificado en local no cambia de dónde sale el valor.
3. Un valor con espacios, comillas o `$` no se escribe en un `.env`.
4. Si un valor falla, no se escribe ninguno.
5. Aplicar dos veces no vuelve a escribir.

## Tasks
1. **Manifiesto** — `plugins/core/lib/vars.mjs`: `parseVars(text) -> { tofuDir, backend, vars, errors }`. Test: `tests/scripts/env.test.mjs`, un caso por cada rechazo de la spec.
2. **Comando** — `plugins/core/scripts/env.mjs` (`run(argv, ctx)`; `status|apply|docs`; `--env --dir --repos-dir --check`), registrado en `bin/harness.mjs`. Test con `gh` y `tofu` falsos y orígenes git locales; comprobación con `tofu` real y backend local.
3. **Guard** — `plugins/core/lib/bash-guard.mjs`: regla `env` y todos los `--env` en `secrets`. Test: `tests/hooks/bash-guard.test.mjs`.
4. **Documentación** — GUIA, acuerdo §32, skill `container-deploy`.
