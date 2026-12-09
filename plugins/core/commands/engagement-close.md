---
description: Cierra el engagement localmente (verifica el handoff y guía el borrado de datos y credenciales locales)
argument-hint: <cliente>
---

1. Verifica que `/handoff` ya se ejecutó: el paquete de traspaso debe estar en el hub o entregado. Si no lo está, detente.
2. Lista lo que la persona debe borrar o revocar. **No lo borres tú**: los comandos destructivos y los secretos están fuera de tu alcance.
   - El config dir o el perfil del cliente.
   - La bitácora en `<config>/harness/audit/<cliente>.jsonl`, según la retención acordada.
   - `<config>/harness/secrets/`.
   - El token fine-grained del agente.
   - Los accesos del FDE.
   - Los worktrees y clones locales.
3. Entrega esa lista como checklist con casillas.
