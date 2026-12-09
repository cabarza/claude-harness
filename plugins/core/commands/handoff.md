---
description: Genera el paquete de traspaso del proyecto (ADRs, runbooks, estado, ownership, secretos por nombre y revocación)
argument-hint: <TICKET> [--out <ruta en el hub>]
---

Usa la skill `handoff-docs`. Genera el paquete en el hub de specs, en `handoff/<fecha>/` o en la ruta de `--out`, dentro de una rama `feature/<TICKET>-handoff` (ticket de traspaso).

1. **Reúne el estado con herramientas deterministas:**
   - PRs abiertos de cada repo (`gh pr list --state open`).
   - Changes abiertos en `openspec/changes/`.
   - Tags y releases (`gh release list`).
   - Bitácora resumida de `<config>/harness/audit/<cliente>.jsonl`: solo conteos por tipo de comando y repo, sin los comandos completos.
   - Nombres de los secretos (`gh secret list`), nunca sus valores.
2. **Escribe los documentos que indica la skill:**
   - runbooks;
   - mapa de verificación;
   - ownership y CODEOWNERS;
   - inventario de secretos;
   - checklist de revocación.
3. **Abre el PR hacia `develop`** y resume a la persona lo que falta decidir:
   - si se entregan o se eliminan los archivos de Claude;
   - la revocación de accesos.
