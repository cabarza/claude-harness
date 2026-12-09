---
name: threat-model
description: Usar cuando harness triage (o una persona) marca un change como tier alto: auth/authz, datos personal/sensitive nuevos, breaking change, crypto, CORS/CSP, permisos móviles, deep links, terceros que reciben datos, pipelines o IaC. Keywords: threat model, threat.md, STRIDE, LINDDUN, trust boundary, data flow, mitigations, tier alto, high risk.
---

# Modelo de amenazas (STRIDE + LINDDUN-lite)

## Principio
Pensar como atacante **antes** del fan-out y convertir cada amenaza relevante en una mitigación con un test o gate que la verifique. Una amenaza sin verificación es una esperanza.

## Cuándo
- Tier **alto** según `harness triage` o porque una persona lo subió (§4). Solo entonces.
- Antes de que `test-writer` e `implementer` empiecen: los cambios de tier alto van en serie y con el threat model primero (§21).

## Cuándo no
- Tier bajo o medio: basta `secure-by-design` y el bloque de datos de `privacy-by-design`.
- Auditoría completa del sistema: esto modela **el change**, no toda la arquitectura.

## Reglas
1. **Ubicación y tamaño.** `threat.md` en la carpeta del change (con hub de specs, `<proyecto>-docs/openspec/changes/<PROJ-n>-<slug>/threat.md`), **una página o menos**. Su existencia es gate de tier alto en la etapa PR (§11).
2. **Alcance acotado.** Solo los elementos que el change crea o modifica: procesos, almacenes, flujos de datos y actores, más las fronteras de confianza que cruzan.
3. **Activos.** Lista lo que vale proteger (datos por clasificación, credenciales, dinero, disponibilidad) enlazando con el bloque de datos de la propuesta.
4. **Fronteras de confianza** explícitas: dispositivo ↔ API, API ↔ BD, API ↔ tercero, CI ↔ nube. Un diagrama Mermaid de ≤ 10 nodos o una lista.
5. **STRIDE por elemento que cruza frontera:** Spoofing, Tampering, Repudiation, Information disclosure, Denial of service, Elevation of privilege. Solo las amenazas **plausibles**; no se llenan celdas por llenar.
6. **LINDDUN-lite** solo si hay datos `personal`/`sensitive`: Linking, Identifying, Detecting, Data disclosure, Unawareness (el titular no sabe o no puede intervenir) y Non-compliance (retención, base legal). Non-repudiation solo si aplica.
7. **Cada amenaza ⇒ mitigación ⇒ verificación.** La verificación es un escenario `SC-*` (con su test), una regla de gate existente (Spectral, Semgrep, gitleaks, `harness triage`, ZAP baseline) o, como último recurso, un ítem de revisión humana nombrado.
8. **Riesgo aceptado** explícito: amenaza, por qué se acepta y quién lo acepta. Nunca implícito.
9. **Validación humana.** En el MVP lo redacta el agente principal y **una persona lo valida** antes del fan-out, dejando su nombre/fecha en el archivo (el subagente `threat-modeler` llega en fase 2). La aprobación del PR sigue siendo de CODEOWNERS (§4).
10. **Las mitigaciones entran al plan.** Toda mitigación nueva aparece como SC en la spec o como tarea en `tasks.md`; `harness spec-coverage` cierra el ciclo.

## Patrón
`threat.md` para un change ficticio que agrega OTP por SMS:

```markdown
# Threat model PROJ-30-otp-sms
**Tier:** alto (código de auth, dato sensitive) · **Validado por:** <persona>, <fecha>

## Activos
- Sesión del titular y acceso a su saldo (crítico) · `user.phone` (sensitive) · cuota del proveedor SMS ($).

## Fronteras
App Expo ⇄ API NestJS (Internet) · API ⇄ PostgreSQL (red privada) · API ⇄ proveedor SMS (tercero).

## Amenazas
| # | Elemento | STRIDE/LINDDUN | Amenaza | Mitigación | Verificación |
|---|---|---|---|---|---|
| T1 | POST /v1/otp/verify | S | Fuerza bruta del código de 6 dígitos | 5 intentos por desafío, luego invalidar; rate limit por usuario e IP | SC-PROJ-30-3, SC-PROJ-30-4 |
| T2 | POST /v1/otp/send | D | SMS pumping agota la cuota | Rate limit por usuario/IP/prefijo; tope diario | SC-PROJ-30-6 |
| T3 | Tabla `otp_challenge` | I | Código legible en BD o logs | Guardar hash con TTL 5 min; redact en logs | Semgrep taint + SC-PROJ-30-5 |
| T4 | API ⇄ SMS | Data disclosure | Proveedor recibe más datos de los necesarios | Solo número y texto genérico | Revisión: payload en test de integración con WireMock |
| T5 | Cambio de teléfono | E | Atacante con sesión robada cambia el 2FA | Re-autenticación + OTP al número anterior | SC-PROJ-30-7 |
| T6 | Respuesta de send | Identifying | Enumerar números registrados | Respuesta idéntica exista o no | SC-PROJ-30-8 |

## Riesgos aceptados
- SIM swapping: fuera del alcance del change; se registra para el ticket de 2FA con app autenticadora. Acepta: <persona>.
```

## Checklist de revisión
- [ ] Existe `threat.md` en el change, cabe en una página y tiene validación humana con fecha.
- [ ] Activos y fronteras coinciden con el contrato y el bloque de datos.
- [ ] STRIDE en cada elemento que cruza frontera; LINDDUN si hay datos personales.
- [ ] Toda amenaza tiene mitigación y verificación concreta (SC, gate o revisión nombrada).
- [ ] Los SC nuevos están en la spec y las tareas en `tasks.md`.
- [ ] Riesgos aceptados con responsable.

## Errores comunes
| Error | Corrección |
|---|---|
| Tabla STRIDE completa con "N/A" | Solo amenazas plausibles del change |
| Mitigación "validar bien el input" | Mitigación concreta + SC o gate que la pruebe |
| Modelar todo el sistema | Solo los elementos que el change toca |
| Hacerlo después de implementar | Antes del fan-out; los tests de mitigación son parte de los tests en rojo |
| Riesgo aceptado sin nombre | Persona responsable y motivo |
| Threat model en tier medio "por si acaso" | Solo tier alto; en medio, checklist de `secure-by-design` |

## Referencias
- `references/plantilla.md`: plantilla vacía de `threat.md` y preguntas guía STRIDE/LINDDUN.
- Skills: `secure-by-design`, `privacy-by-design`, `change-proposal`, `test-strategy`.
- Acuerdo §4, §6, §11, §21.
