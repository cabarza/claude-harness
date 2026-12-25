# release-promotion: un release del producto, una aprobación

Estado: aprobado por el FDE el 2026-12-24.

## Intención
Pasar a producción, con una sola aprobación de una persona, las versiones de todos los repos que ya están juntas en staging, y desplegarlas en orden. Hoy cada repo se promueve por su cuenta: el orden esquema → API → web depende de que alguien lo recuerde y ningún registro dice qué combinación se aprobó.

## Objetivos
- Un PR por release, con la versión anterior y la nueva de cada repo y los tickets que entran.
- Despliegue en orden. Si un componente falla, los siguientes no salen.
- Producción recibe exactamente el artefacto probado en staging, sin recompilar.
- Nada llega a producción sin un PR mergeado por una persona autorizada, aunque el coordinador falle o alguien use mal sus credenciales.

## Fuera de alcance
- `tofu apply` de producción: sigue en `infra-apply.yml` con aprobación humana (§32 S7). La infraestructura que necesite un release se aplica antes.
- Revertir migraciones automáticamente, canary o blue/green, y publicación en tiendas móviles.
- Cambiar qué dispara el despliegue a staging en cada proyecto.

## Lo que no puede pasar
- Que el merge bot o el agente aprueben un release.
- Que el repo coordinador tenga un rol de despliegue en AWS.
- Que un despliegue manual en un repo se salte el release aprobado.

## Enfoques
| | Enfoque | A favor | En contra |
|---|---|---|---|
| **1 (elegido)** | El repo de infra coordina y cada repo se despliega solo | El coordinador no tiene permisos en AWS; cada rol solo despliega lo suyo | Más piezas y una GitHub App adicional |
| 2 | El repo de infra despliega todo | Una sola corrida y menos piezas | Un repo acumula los permisos de producción y copia los scripts de los demás |

Decisión del FDE (2026-12-24): 1. También decidió que la unidad de aprobación es el producto completo y no cada repo.

## Diseño

### Archivos en el repo de infra
`deploy/release.yaml` (lo edita una persona por PR) lista los componentes **en orden de despliegue**:

```yaml
components:
  - { name: esquema, repo: acme-db,  staging: cd-staging.yml, prod: cd-prod.yml }
  - { name: api,     repo: acme-api, staging: cd-staging.yml, prod: cd-prod.yml }
  - { name: web,     repo: acme-app, staging: cd-staging.yml, prod: cd-prod.yml }
```

`releases/prod.lock` (JSON, lo escribe solo el workflow) guarda lo aprobado: por componente, `version`, `commit`, `digest` (imagen o SHA-256 del bundle) y el `run` de staging que lo probó. `releases/staging.lock` tiene el mismo formato y se usa solo para ensayos.

### 1. Preparar: `release-candidate.yml`
Lo lanza una persona a mano. Por cada componente toma la última corrida de staging y su artefacto `release-lock` (versión, commit y digest), que cada workflow de staging publica **después** de su prueba de humo. No abre el PR si:
- la última corrida de staging de un componente falló o sigue en curso;
- un componente nunca se promovió y no tiene artefacto vigente;
- el último despliegue del coordinador falló y no se relanzó ni se mergeó su PR de corrección. Así el lock siempre dice lo que corre.

Si el artefacto expiró y la corrida es la misma del lock actual, conserva esa versión como «sin cambios».

El PR va hacia `main` e incluye la tabla de versiones, los tickets de `Refs:` entre el commit anterior y el nuevo, un aviso si cambia el esquema y los enlaces a las corridas. Hay un solo PR abierto a la vez: volver a lanzar el workflow lo actualiza.

«Probadas juntas» significa que las versiones conviven en staging y que cada una pasó su prueba de humo. No se repite el E2E contra staging: ya corrió en local antes de `develop` (§32 S10).

### 2. Aprobar
Una persona de `.github/prod-approvers` mergea el PR. El merge bot nunca mergea hacia `main` y el guard impide que el agente mergee o edite `releases/*.lock`.

### 3. Desplegar: `release-deploy.yml`
Se dispara cuando cambia `releases/*.lock` en `main`. Recorre todos los componentes en orden, incluidos los que no cambiaron:
1. lanza el workflow de producción del repo, en su `main`, con un único dato: el commit del release;
2. espera el resultado, con un límite de 50 minutos para todo el release (la credencial de la App dura una hora);
3. si falla, se detiene. Si se agota el tiempo no abre el PR de corrección, porque el despliegue podría seguir en curso: se relanza.

Recorrer todos evita omitir algo que quedó pendiente de un release fallido.

### 4. Verificar en cada repo: `harness promote verify`
`cd-prod.yml` no confía en quien lo lanza. Antes de pedir credenciales de AWS lee el repo de infra y exige que:
- el lock del commit indicado sea idéntico al que está hoy en `main`, para que no se pueda repetir un release viejo;
- el último commit que cambió ese lock venga de un PR mergeado desde una rama `release/*` o `revert-*`, cuyo `merged_by` sea una persona de `.github/prod-approvers` del propio repo. Una promoción `develop → main` que arrastre el lock no cuenta;
- el lock tenga una entrada para este repo; el digest sale de ahí, no de un parámetro.

Después sigue la comprobación actual: el tag de release apunta a ese digest en el registry (en sitios estáticos, SHA-256 del bundle). Si el digest ya está en producción, un contenedor no se redespliega y solo corre la prueba de humo; un sitio estático se vuelve a publicar, porque es idempotente.

### Si algo falla
| Falla en | Qué queda en producción |
|---|---|
| Esquema | API y web anteriores. Liquibase se detiene en el changeset que falló |
| API | Esquema nuevo; la API vuelve sola a su digest anterior; web anterior |
| Web | Esquema y API nuevos; la web vuelve a publicar la versión anterior, que lee del `release.lock` guardado en el bucket |

`release-deploy.yml` abre un PR que deja el lock igual a lo que corre de verdad. La persona elige: relanzar la corrida si fue algo pasajero, o mergear ese PR. Para volver atrás más tarde se revierte el PR del release; el esquema no retrocede. Por eso toda migración debe funcionar con la API anterior y toda API con la web anterior.

### Web: configuración al abrir la aplicación
Una web que fija la URL de la API al compilar no puede promover el mismo bundle. La plantilla `expo` pasa a leer `window.__APP_CONFIG__` desde `/config.js` en web, como ya hace el despliegue estático (§31 D6). En móvil sigue `EXPO_PUBLIC_*`.

### Credenciales
| Credencial | Dónde vive | Permisos |
|---|---|---|
| App de despliegue (nueva) | Solo en el repo de infra | Actions: read and write, en los repos de componentes; no se instala en infra, donde podría lanzar `infra-apply.yml` |
| App de release (existente) | Donde ya está | Leer el lock y el PR del release; abrir los PRs del repo de infra |

La crea y configura una persona. Quien obtenga la llave de la App de despliegue puede relanzar el release aprobado, pero no elegir otra versión.

### Proyectos sin coordinador
La variable de repo `RELEASE_REPO` activa este modo. Con ella, `cd-staging.yml` ya no abre su PR de promoción y `cd-prod.yml` rechaza el camino por `deploy/envs/prod.lock`. Sin ella, todo funciona como hoy.

### Ensayo
El mismo flujo con `releases/staging.lock` despliega en staging. Requiere que el rol de staging acepte también `cd-prod.yml` en `main`; el módulo `github-oidc` lo permite solo si se activa `rehearsal`, apagado por defecto. En un ensayo se fuerza el redespliegue aunque el digest ya esté en staging.

### Dónde vive el código
La lógica va en `harness promote <candidate|verify|deploy>`, con tests; los workflows solo la llaman, con el CLI fijado por tag. `harness sync` propaga los dos workflows del coordinador.

## Riesgos aceptados
- En GitHub Free no hay protección de ramas (§28 U3). Quien pueda escribir en `main` de un repo puede cambiar su `cd-prod.yml` o sus aprobadores. El `merged_by` detiene un push directo al lock, no ese caso.
- Entre el despliegue de la API y el de la web, la web anterior usa la API nueva durante unos minutos.
- El coordinador consume minutos de Actions mientras espera.

## Criterios de aceptación
1. Un ensayo completo en staging despliega los componentes en orden con una sola aprobación.
2. Un ensayo con la API fallando a propósito no despliega la web, devuelve la API a su versión anterior y abre el PR de corrección.
3. Se rechaza lanzar `cd-prod.yml` a mano con un commit que no sea el release vigente, con un lock subido sin PR o con un PR mergeado por un bot.
4. La web publicada tiene el mismo SHA-256 que la probada en staging, sin contar `config.js`.
5. Un repo sin `RELEASE_REPO` se comporta igual que antes.

El primer despliegue real a producción queda para cuando el proyecto tenga su ambiente. Adoptarlo en un proyecto es un change propio en sus repos.

## Decisiones mías, para revisar
- El coordinador es el repo de infra y no el hub de specs, porque ya concentra el despliegue y su bot es más restrictivo.
- El PR de release se prepara a mano y no tras cada despliegue a staging, para no llenar de PRs ni gastar minutos.
- La App de despliegue es distinta de la de release, para que ningún repo de código pueda lanzar workflows en los demás.

## Queda a criterio de quien construye
Nombres internos, formato exacto de los mensajes y cómo asociar cada corrida lanzada con su release (por ejemplo, con `run-name`).
