# Backlog en entregas verticales

El objetivo es poner algo útil en manos del usuario lo antes posible y aprender de su uso. Por eso la unidad de entrega es la **rebanada vertical**: una historia que cruza todas las capas que necesita (esquema, API, app y despliegue) y termina con algo que un usuario puede usar en un ambiente real.

## Reglas
1. **Historia = rebanada vertical.** Cada historia del MVP describe algo que un usuario hace o ve ("me registro con mi email", "creo un presupuesto"). Las subtareas por repo (`[liquibase]`, `[back]`, `[front]`) viven dentro de la historia y salen en el mismo change (plan de hijos `--esquema` → `--api` → `--app`).
2. **Primero el esqueleto andante.** La primera entrega es la más delgada posible que atraviesa todo y llega a un ambiente desplegado:
   - un changeset mínimo aplicado por el pipeline;
   - la API con `health` y su contrato publicado;
   - la app con una pantalla que llama a la API;
   - el pipeline que despliega los tres a staging (o dev) sin intervención manual, salvo las aprobaciones.

   Nada de lo que viene después se considera entregado hasta que este camino existe.
3. **Cimientos a demanda.** Prisma, almacenamiento de archivos, colas, email, observabilidad, el sistema de diseño completo: cada uno entra en la **primera historia que lo necesita** y solo con lo que esa historia usa. No hay épicas de "cimientos" que se completan antes de la primera funcionalidad.
4. **Esquema por historia.** Cada historia trae los changesets de sus tablas. No se modela el esquema completo por adelantado: los cambios siguientes son aditivos (expand/contract).
5. **Orden por valor y aprendizaje.** El orden del backlog sigue el recorrido del usuario y el riesgo de producto: primero lo que permite validar la propuesta de valor con usuarios reales, después lo que lo hace cómodo.
6. **Liberación continua.** Cada historia mergeada en `develop` se despliega a dev; cada release va a staging y a prod con el flujo de promoción. Lo que no está listo para todos se oculta con un flag o se libera a un grupo piloto, no se retiene en una rama.
7. **Hitos de usuario, no de capa.** Los hitos del plan se expresan por lo que el usuario puede hacer (beta cerrada: registrarse y crear su primer presupuesto; piloto: un mes completo de uso con datos reales). Diseño, legal e infraestructura se planifican para llegar justo antes del hito que los necesita.
8. **Done = liberado.** Una historia está terminada cuando su change está archivado y el código está desplegado al menos en el ambiente donde la usan los usuarios del hito actual.

## Cómo revisar un backlog existente
Señales de un backlog horizontal:

| Señal | Ejemplo | Cómo reordenarlo |
| --- | --- | --- |
| Épicas por capa o por repo | "Cimientos — Backend", "Esquema completo" | Repartir sus historias en las rebanadas que las usan; dejar en la épica solo el esqueleto andante |
| Historias de una sola capa sin usuario | "Integrar Prisma", "Cliente de API generado" | Pasar a subtarea de la primera historia de usuario que la necesita |
| Esquema modelado completo al inicio | "Esquema de presupuestos, categorías, movimientos y alertas" | Partir por historia: cada una agrega las tablas que usa |
| Pipelines de deploy al final | "Pipeline de back" después de las funcionalidades | Mover al esqueleto andante |
| Primer usuario real en la última etapa | "Piloto" como épica final | Definir hitos de usuario intermedios (beta cerrada) con un subconjunto de historias |

Al proponer el reordenamiento:
- No se borran tickets: se re-parentan, se convierten en subtareas o se cierran con un comentario que apunta a la historia que los absorbe.
- El reordenamiento lo aprueba la persona dueña del producto; el agente lo propone como tabla (ticket, historia destino, hito).

## Lo que no cambia
- El ciclo `propose → apply → verify → archive` por ticket.
- El orden de los hijos dentro de un change: esquema → API → app.
- Los gates por tier y la integración por PR aprobado por una persona.
