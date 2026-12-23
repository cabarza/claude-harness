# Menos minutos de GitHub Actions y E2E local con evidencia en el PR

Fecha: 2026-12-23. Estado: aprobado el 2026-12-23.

## Intención

El consumo de GitHub Actions está llegando al límite de 3.000 minutos al mes, demasiado para el trabajo que se hace.
Medición en los cinco repos con ejecuciones de PiggyBank, calculada job por job: 2.874 minutos facturables para 1.775
de ejecución real. Las ejecuciones empiezan el 9 de diciembre y unos 2.000 minutos son del 18 al 23.

Además, faltan pruebas end-to-end: el `test:e2e` del back solo imprime un mensaje y el front no tiene ninguna.

## Objetivos

- Gastar cerca de un 75 % menos: la CI de GitHub corre una vez por cambio, en el PR hacia `develop`. Al ritmo del
  18 al 23 de diciembre son unos 2.500 minutos al mes, con poco margen.
- Pruebas E2E web de la aplicación completa, en Docker local, al terminar el desarrollo y antes del PR a `develop`.
- El resultado queda en el PR y el merge bot lo exige.

## No objetivos

- E2E en GitHub Actions.
- E2E móvil (Maestro, Android) e iOS.
- Runners propios.
- Probar terceros reales (SES, S3): se usan Mailpit y MinIO.

## Alternativas consideradas

Minutos:

| Opción | Efecto | Decisión |
|---|---|---|
| Runner propio en Docker | 0 minutos hoy, pero depende de la máquina | Descartada |
| Recortar solo disparadores redundantes | ~42 % menos: no alcanza al ritmo actual | Descartada |
| CI solo en el PR hacia `develop`; PR hijos con evidencia local | ~75 % menos | **Elegida** |
| CI solo después de integrar | La más barata, pero nada verifica antes de llegar a `develop` | Descartada |

E2E:

| Opción | Costo | Decisión |
|---|---|---|
| En GitHub en los PR a `develop`, además de local | ~250 min/mes (estimado) | Descartada |
| Solo local, con el resultado en el PR | 0 minutos; la evidencia la produce la máquina | **Elegida** |

## Parte 1: minutos

Sobre los mismos 2.874 minutos:

| Qué | Hoy | Queda |
|---|---|---|
| CI en push a ramas y al integrar | 883 | 0 |
| CI, imagen y web en PR hijo → padre | 372 | 0 |
| Imagen y web en PR hacia `develop` | 237 | 0 |
| `pr-title`, `guard-direct-push`, `tracker-sync` | 504 | ~0 (salvo la revisión diaria: ~150 al mes con 5 repos) |
| CI en el PR hacia `develop` | 323 | 323 |
| Imagen y web al integrar (sin construir dos veces) | 382 | ~230 |
| Merge bot, deploy, infra y releases | 173 | ~180 |

- `ci.yml`: solo `pull_request` con `branches: [develop, main]`.
- `pr-title.yml` se elimina; el título lo valida el merge gate, sin minutos extra.
- `guard-direct-push.yml` pasa a una revisión diaria.
- `tracker-sync.yml` corre solo cuando mergea una persona, o en el PR de archivo; en el resto comenta el merge bot.
- La plantilla `expo` pierde el job `e2e-web`.
- La imagen y la web se siguen publicando al integrar: el despliegue está activado.

### Evidencia local en los PR hijos

`harness evidence run` exige el árbol limpio, corre `task ci` y, si pasa, escribe
`.harness/evidence/<rama>.json` con la huella del código (`git ls-tree -r HEAD` sin `.harness/evidence/`), la fecha y
los casos de los JUnit de esa corrida (nombre y estado). El merge bot, en un PR hijo → padre, bloquea si falta el
archivo o la huella no coincide, y cuenta esos casos para los escenarios. El bot se dispara con `pull_request_target`,
que desde diciembre de 2025 toma el workflow de la rama por defecto.

En el PR padre → `develop` el bot exige que la CI haya corrido de verdad: sin checks no hay merge.

**Riesgo aceptado:** en los PR hijos la verificación la reporta la máquina del agente. La verificación independiente
ocurre una vez, con todo junto, antes de llegar a `develop`. Un Dockerfile roto para arm64 se detecta al integrar.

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

`.harness/evidence/e2e-<change-id>.json` en la rama padre de cada repo involucrado:

- resultado por escenario (`SC-*`, pasó o falló, duración);
- huella del código de cada repo probado: hash de `git ls-tree -r HEAD` sin `.harness/evidence/`;
- fecha.

Solo datos sintéticos; sin trazas, capturas ni contenido de correos. Las trazas de Playwright quedan en local.

### Merge gate

Se activa por repo con `e2e: required` en `.harness/client.yaml`.

| PR | Regla |
|---|---|
| Padre → `develop` | `blocked` si falta la evidencia, algún escenario falló o la huella no coincide con `HEAD`. Los escenarios en verde de la evidencia cuentan junto con los JUnit de la CI. |
| Hijo → padre | No exige E2E (sí la evidencia de la parte 1). Un escenario cuyo test está en `e2e/` se informa como diferido al PR padre. |
| `develop` → `main` | Sin cambios: lo mergea una persona. |

- `.harness/evidence/**` queda dentro del alcance permitido del PR.
- Si `develop` se mezcla en la rama y cambia el código, la huella deja de coincidir y hay que repetir el E2E.
- `file-guard` impide que el agente edite la evidencia a mano: solo la escribe el comando.

**Riesgo aceptado:** la evidencia la produce la misma máquina donde trabaja el agente. La huella prueba que corresponde
a ese código, no que sea imposible falsificarla. El `file-guard` es una disciplina, no una barrera de servidor.

## Queda para el plan de implementación

- Forma exacta del JSON y de las opciones de `harness e2e`.
- Cómo se ubican las carpetas hermanas (`harness project`).
- Variables que la API necesita para arrancar en E2E y la URL del enlace del correo, apuntando al front local.

## Despliegue

Dos planes: primero los minutos (versión 0.2.19), después el E2E. En PiggyBank: `harness sync` en cada repo, `image.yml`
en back y liquibase, `web.yml` en front, y promover `develop → main` en cada repo para que el merge bot nuevo quede
activo, porque GitHub lo toma de la rama por defecto.
