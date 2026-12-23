---
name: repo-standards
description: Usar cuando se crea o ajusta un repo, el README.md, commits, ramas, PRs, versiones o el gestor de paquetes. Disparadores - README, CHANGELOG, release-please, semver, Conventional Commits, commitlint, lefthook, título de PR, git flow, feature/<TICKET>, fix/, develop, packageManager, pnpm, Corepack, package-lock.json, yarn.lock, branch naming.
---

# Estándares de repo: README, commits, ramas, versiones y pnpm

## Principio
Todo repo del harness se ve igual desde fuera: mismo README, mismo flujo git, mismos commits y versiones generadas por máquina. Nada se integra sin PR aprobado por una persona (§28 U1).

## Cuándo
- Crear un repo, su README o sus archivos de estándares (`lefthook.yml`, `commitlint.config.*`, `release-please-config.json`).
- Crear una rama, redactar un commit o el título de un PR.
- Agregar dependencias o tocar `package.json`/lockfiles en repos Node (front **y** back NestJS).

## Cuándo no
- Contenido técnico del README de un stack concreto: va en la skill del stack.
- Workflows de CI en detalle: `ci-pipelines`. Release a ambientes: `container-deploy`.
- Repos de un cliente FDE con convenciones propias: manda el perfil (`engagement-bootstrap`), que solo puede endurecer.

## Reglas
1. **README estándar** con un único H1 y estas secciones `##`: Propósito, Arquitectura y stack, Requisitos, Inicio rápido (`task setup`, `task dev`), Comandos (Taskfile), Variables de entorno (**solo nombres**), Pruebas, Despliegue, Versionado, Contribución, Licencia y ownership. Gate: `harness readme-check` + markdownlint en `ci.yml`.
2. **CHANGELOG.md nunca a mano.** Lo genera release-please; tampoco se tocan `version` ni `.release-please-manifest.json`. Gate: hook de archivos protegidos (`policy.mjs`).
3. **Semver con release-please:** un paquete por repo (multirepo) o modo manifest (monorepo). `feat` → minor, `fix` → patch, `!`/`BREAKING CHANGE:` → major. El tag `v*` lo crea release-please al mergear su PR; el agente no crea tags ni releases (hook).
4. **Conventional Commits** con footer `Refs: <TICKET>` obligatorio. Local: lefthook + commitlint (`commit-msg`). Gate real: `harness merge-gate` valida el título del PR (no hay workflow aparte).
5. **Ramas** (gate: `harness branch-check`, local y CI):
   - padre `feature/<TICKET>-<slug>` desde `develop`;
   - hijo `feature/<TICKET>-<slug>--<parte>` desde su padre (`--`, nunca `/`);
   - fix urgente `fix/<TICKET>-<slug>` desde `main`, solo si `develop` no es liberable.
   TICKET `PROJ-123` o `GH-<n>`; slug y parte en kebab-case.
6. **Integración siempre por PR que mergea una persona:** hijo → padre, padre → `develop` (squash), `develop` → `main` (merge commit), PR de release-please. El agente abre PRs; nunca mergea, aprueba ni usa `--auto` (hook `bash-guard`).
7. **Sin plan de pago (§28 U3):** no hay rulesets ni required checks. La persona configura a mano solo squash/merge commit y borrado de ramas mergeadas; `guard-direct-push.yml` detecta pushes a `main`/`develop` sin PR y abre un issue. Es detectivo: el riesgo va al `/handoff`.
8. **pnpm en todos los repos Node**, incluido el back NestJS: `packageManager: "pnpm@<versión exacta>"` + Corepack, `pnpm install --frozen-lockfile` en CI, y la CI falla si existe `package-lock.json` o `yarn.lock`. Hook: `ask` ante `npm install`/`yarn`.
9. **Dependencias nuevas antes del fan-out:** las agrega el orquestador en la rama padre; los hijos no tocan el lockfile.
10. **Nunca `--no-verify`** ni `core.hooksPath` alternativo (hook deny/ask).

## Patrón
Commit de una rama hija y su PR al padre:

```bash
harness branch-check --base feature/PROJ-42-login-otp      # valida nombre y base
git commit -m "feat(auth): enviar OTP por correo

Genera y envía el código de 6 dígitos con expiración de 5 min.

Refs: PROJ-42"                                            # commitlint lo valida en commit-msg
git push -u origin feature/PROJ-42-login-otp--back           # rama no protegida: permitido
gh pr create --base feature/PROJ-42-login-otp \
  --title "feat(auth): enviar OTP por correo (PROJ-42)" \
  --body-file .github/pull_request_template.md              # la persona revisa checks y mergea
```

`commitlint.config.mjs` mínimo:

```js
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'trailer-exists': [2, 'always', 'Refs:'],   // exige el footer Refs: <TICKET>
    'header-max-length': [2, 'always', 100],
  },
};
```

## Checklist de revisión
- [ ] `harness readme-check` en verde; variables de entorno sin valores.
- [ ] Sin cambios manuales en `CHANGELOG.md`, versiones ni manifest.
- [ ] Rama y base válidas (`harness branch-check`); título del PR Conventional con ticket.
- [ ] Commits con `Refs:`; breaking changes marcados con `!` o `BREAKING CHANGE:`.
- [ ] `packageManager` fijado; un solo lockfile (`pnpm-lock.yaml`).
- [ ] El PR apunta a la base correcta (hijo → padre, padre → `develop`, fix → `main`).

## Errores comunes
| Error | Corrección |
|---|---|
| Editar `CHANGELOG.md` para "dejarlo bonito" | Mejorar los mensajes de commit/título del PR; release-please regenera |
| `feature/PROJ-42/back` como rama hija | `feature/PROJ-42-login-otp--back` |
| `npm install` en el back NestJS | `pnpm add`; borrar `package-lock.json` generado |
| Varios commits sin `Refs:` | Corregir el título del PR (el squash usa el título) |
| `fix/` desde `develop` | `fix/` solo desde `main`; si no es urgente, es una feature padre |
| Pedir al agente que mergee "solo el hijo" | Siempre lo mergea una persona (§28 U1) |

## Referencias
- `references/readme-template.md`: plantilla del README estándar.
- `references/git-flow.md`: tabla de ramas, PRs y release-please, `lefthook.yml` y `release-please-config.json`.
- Skills relacionadas: `ci-pipelines`, `container-deploy`, `engagement-bootstrap`.
