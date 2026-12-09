# Marco legal operativo: Ley 21.719 (Chile) y GDPR

Resumen para decisiones de diseño. **No es asesoría legal**: ante dudas de interpretación, decide una persona con asesoría y queda registrado en la propuesta o en un ADR.

## Ley 21.719 (Chile)
- Modifica la Ley 19.628 sobre protección de la vida privada. Publicada en diciembre de 2024; **entra en vigencia el 1 de diciembre de 2026**.
- Crea la **Agencia de Protección de Datos Personales** como autoridad de control.
- Recoge los principios habituales: licitud y lealtad, finalidad, proporcionalidad (minimización), calidad, responsabilidad, seguridad, transparencia y confidencialidad.
- **Bases de licitud** (resumen): consentimiento; obligación legal; ejecución de un contrato o medidas precontractuales a petición del titular; interés legítimo del responsable (ponderado frente a los derechos del titular); otras previstas en la ley. Verifica el texto vigente antes de invocar una base distinta de contrato u obligación legal.
- **Derechos del titular:** acceso, rectificación, supresión, oposición, portabilidad y bloqueo; además, reglas sobre decisiones basadas únicamente en tratamiento automatizado.
- **Datos sensibles:** trato reforzado. Ojo: la definición chilena (Ley 19.628) incluye históricamente la **situación socioeconómica** además de salud, biometría, origen, creencias, vida sexual, etc. Para una app financiera, confirma con asesoría si los datos financieros del usuario caen en esa categoría; si hay duda, clasifícalos como `sensitive`.
- **Brechas de seguridad:** se notifican a la Agencia sin dilaciones indebidas y, en ciertos casos, a los titulares afectados.
- Contempla un modelo de prevención de infracciones (cumplimiento voluntario) que la Agencia puede certificar.

## GDPR (referencia de buenas prácticas)
| Tema | Artículo | Uso en el harness |
|---|---|---|
| Principios (minimización, limitación del plazo) | Art. 5 | Líneas 3 y 4 del bloque de datos |
| Bases jurídicas: consentimiento, contrato, obligación legal, intereses vitales, misión pública, interés legítimo | Art. 6 | Línea 2 del bloque |
| Categorías especiales | Art. 9 | Clasificación `sensitive` |
| Plazo de respuesta a derechos: 1 mes (prorrogable) | Art. 12 | Diseño de export/borrado automatizable |
| Derechos: acceso, rectificación, supresión, limitación, portabilidad, oposición, decisiones automatizadas | Art. 15–22 | Regla 10 de la skill |
| Protección de datos desde el diseño y por defecto | Art. 25 | Esta skill |
| Seguridad del tratamiento (seudonimización, cifrado) | Art. 32 | Reglas 6 y 7 |
| Notificación de brechas a la autoridad: 72 h | Art. 33 | Runbook de incidentes (`handoff-docs`) |
| Evaluación de impacto (DPIA) para alto riesgo | Art. 35 | `threat-model` con LINDDUN en tier alto |

## Traducción a decisiones de diseño
| Obligación | Decisión técnica | Evidencia |
|---|---|---|
| Finalidad y base legal | Línea 2 del bloque de datos | `proposal.md` |
| Minimización | Campo justificado o eliminado; derivados en vez de crudos | Línea 3 + revisión |
| Plazo de conservación | Job de purgado por retención | Test del job (`SC-*`) |
| Acceso y portabilidad | Export por titular en formato estructurado (JSON) | Escenario `SC-*` |
| Supresión | Borrado o anonimización en cascada, incluidas copias derivadas | Escenario `SC-*` |
| Seguridad | Cifrado de campo `sensitive`, enmascarado, authz por titular | Spectral, Semgrep, tests |
| Encargados / terceros | Datos seudónimos; tercero declarado en la línea 5 | Tier alto (`harness triage`) |
| Brechas | Logs de seguridad sin PII que permitan acotar el alcance | Runbook |
