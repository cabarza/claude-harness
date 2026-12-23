# Menos minutos de GitHub Actions y E2E local con evidencia en el PR

Fecha: 2026-12-23. Estado: por aprobar.

## Intención

El consumo de GitHub Actions está llegando al límite de 3.000 minutos al mes, demasiado para el trabajo que se hace.
Medición del 1 al 23 de diciembre en los cinco repos con ejecuciones de PiggyBank (calculada job por job): 2.874
minutos facturables para 1.775 de ejecución real.

Además, faltan pruebas end-to-end: el `test:e2e` del back solo imprime un mensaje y el front no tiene ninguna.

## Objetivos

- Bajar a cerca de 1.700 minutos al mes sin depender de la máquina de la persona para la CI.
- Pruebas E2E web de la aplicación completa, en Docker local, al terminar el desarrollo y antes del PR a `develop`.
- El resultado queda en el PR y el merge bot lo exige.

## No objetivos

- E2E en GitHub Actions.
- E2E móvil (Maestro, Android) e iOS.
- Runners propios.
- Probar terceros reales (SES, S3): se usan Mailpit y MinIO.

## Alternativas consideradas

Minutos:

| Opción | Costo | Decisión |
|---|---|---|
| Runner propio en Docker | 0 minutos hoy, pero depende de la máquina | Descartada |
| Recortar disparadores en runners de GitHub | ~1.700 min/mes | **Elegida** |
| CI solo después de integrar | La más barata, pero el merge bot se queda sin evidencia | Descartada |

E2E:

| Opción | Costo | Decisión |
|---|---|---|
| En GitHub en los PR a `develop`, además de local | ~250 min/mes (estimado) | Descartada |
| Solo local, con el resultado en el PR | 0 minutos; la evidencia la produce la máquina | **Elegida** |

## Parte 1: minutos

| Cambio | Ahorro estimado (min/mes) |
|---|---|
| `ci` deja de correr en push a ramas de trabajo: `push: branches: [develop]` + `pull_request` | ~650 |
| La imagen no se construye en PR | ~400 |
| La imagen se construye una sola vez al integrar (hoy el job `build` y el `publish` la construyen cada uno) | ~170 |
| `pr-title` solo en PR hacia `develop` y `main` | menor |

- `main` se verifica en el PR de promoción `develop → main`; no se agrega CI por push a `main`.
- Los PR hijo → padre conservan su CI: el merge bot la necesita.
- `concurrency` con `cancel-in-progress` solo para PR en las plantillas que no lo tienen.
- La plantilla `expo` pierde el job `e2e-web`.
- Repos existentes: `ci.yml` no es un archivo gestionado, así que `harness sync` reescribe solo sus disparadores
  (como hoy reescribe el tag del CLI). `pr-title.yml` se actualiza igual.
- `image.yml` del back y de liquibase son propios de PiggyBank: se cambian por PR en cada repo.

**Riesgo aceptado:** un Dockerfile roto para arm64 se detecta al integrar en `develop`, no en el PR. El E2E local
construye la imagen, pero para la arquitectura de la máquina.

## Parte 2: E2E local

### Ambiente

Vive en el repo del front: `e2e/` (Playwright) y `compose.e2e.yaml` con PostgreSQL, Liquibase (context `e2e`), API,
front web, Mailpit y MinIO. Usa las carpetas hermanas del back y de liquibase. Cada repo se toma en la rama padre del
change si existe; si no, en `develop`. Todo parte vacío, con datos sintéticos, y se destruye al terminar.

Primer recorrido de PiggyBank: registro → correo en Mailpit → verificación.

### Cuándo y cómo corre

1. `test-writer` escribe los E2E desde los escenarios `SC-*` en la oleada de tests; quedan bloqueados.
2. Al terminar `/apply`, con los hijos integrados en la rama padre, el agente corre `harness e2e --change <id>`.
3. El comando exige el árbol limpio en cada repo, levanta el ambiente, corre Playwright y escribe la evidencia.
4. `/review` comprueba que la evidencia esté vigente, la commitea y pone la tabla de resultados en el cuerpo del PR.

No corre en hooks ni en la CI. Si el E2E falla, no se abre el PR: se corrige y se repite.

### Evidencia

`.harness/e2e/<change-id>.json` en la rama padre de cada repo involucrado:

- resultado por escenario (`SC-*`, pasó o falló, duración);
- huella del código de cada repo probado: hash de `git ls-tree -r HEAD` sin `.harness/`;
- fecha.

Solo datos sintéticos; sin trazas, capturas ni contenido de correos. Las trazas de Playwright quedan en local.

### Merge gate

Se activa por repo con `e2e: required` en `.harness/client.yaml`.

| PR | Regla |
|---|---|
| Padre → `develop` | `blocked` si falta la evidencia, algún escenario falló o la huella no coincide con `HEAD`. Los escenarios en verde de la evidencia cuentan junto con los JUnit de la CI. |
| Hijo → padre | No exige E2E. Un escenario cuyo test está en `e2e/` se informa como diferido al PR padre. |
| `develop` → `main` | Sin cambios: lo mergea una persona. |

- `.harness/e2e/**` queda dentro del alcance permitido del PR.
- Si `develop` se mezcla en la rama y cambia el código, la huella deja de coincidir y hay que repetir el E2E.
- `file-guard` impide que el agente edite la evidencia a mano: solo la escribe el comando.

**Riesgo aceptado:** la evidencia la produce la misma máquina donde trabaja el agente. La huella prueba que corresponde
a ese código, no que sea imposible falsificarla. El `file-guard` es una disciplina, no una barrera de servidor.

## Queda para el plan de implementación

- Forma exacta del JSON y de las opciones de `harness e2e`.
- Cómo se ubican las carpetas hermanas (`harness project`).
- Variables que la API necesita para arrancar en E2E y la URL del enlace del correo, apuntando al front local.

## Despliegue

Versión 0.2.19 del harness. Después, en PiggyBank: `harness sync` en cada repo, `image.yml` en back y liquibase, y en el
front la suite E2E con `e2e: required` activado cuando el primer recorrido esté en verde.
