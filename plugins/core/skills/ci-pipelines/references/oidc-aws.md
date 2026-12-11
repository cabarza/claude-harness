# OIDC de GitHub Actions hacia AWS (§18, §28)

Los roles y el proveedor OIDC se crean con OpenTofu en `infra/tofu/modules/github-oidc` (repo de infraestructura, `harness scaffold tofu`): un rol por repo y ambiente. Los aplica una persona. El agente redacta el módulo y el plan; nunca hace `apply` ni llamadas `aws iam` mutantes (hook).

## Claims y límites
- AWS IAM compara en la trust policy `token.actions.githubusercontent.com:aud` y `:sub`.
- Para exigir también el workflow, una persona personaliza la plantilla del claim `sub` de cada repo (acuerdo §31 D5):
  ```sh
  gh api -X PUT repos/<owner>/<repo>/actions/oidc/customization/sub -F use_default=false \
    -f 'include_claim_keys[]=repo' -f 'include_claim_keys[]=ref' -f 'include_claim_keys[]=job_workflow_ref'
  ```
  El `sub` queda `repo:<owner>/<repo>:ref:<ref>:job_workflow_ref:<owner>/<repo>/.github/workflows/<archivo>@<ref>` y la trust policy lo compara completo. El agente no puede ejecutarlo (deny de `gh api` mutante).
- Sin environment `production` restringido (privado Free, §28 U3), el `sub` se basa en `ref`, no en `environment`.

## Roles por ambiente
| Rol | Debe coincidir | Nunca |
|---|---|---|
| `<proyecto>-<repo>-dev-deploy` | `ref:refs/heads/develop` + `cd-dev.yml@refs/heads/develop` | ramas `feature/**`, `fix/**` |
| `<proyecto>-<repo>-staging-deploy` | `ref:refs/tags/*` + `cd-staging.yml@refs/tags/*`; el job verifica que el commit del tag está en `main` | tags fuera de `main` |
| `<proyecto>-<repo>-prod-deploy` | `ref:refs/heads/main` + `cd-prod.yml@refs/heads/main`; el job verifica `.github/prod-approvers` y que el tag de release apunta al digest del lock | cualquier otro workflow o rama |

## Trust policy de prod (ejemplo con `sub` personalizado)
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Federated": "arn:aws:iam::<account-id>:oidc-provider/token.actions.githubusercontent.com" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": "repo:<org>/<repo>:ref:refs/heads/main:job_workflow_ref:<org>/<repo>/.github/workflows/cd-prod.yml@refs/heads/main"
      }
    }
  }]
}
```
El módulo usa `StringLike` porque staging acepta cualquier tag. Permisos de los roles de contenedores: `ssm:SendCommand` limitado a `AWS-RunShellScript` y a las instancias con `Project` y `Env` del ambiente, lectura de ECR, publicación en ECR solo en dev y staging, y `ssm:PutParameter` solo en `/<proyecto>/<ambiente>/deploy/<repo>`. Los de sitios estáticos: escritura en su bucket e invalidación de su distribución. Nada de `iam:*` ni `*`.

## Job que asume el rol
```yaml
deploy:
  runs-on: ubuntu-latest
  permissions: { contents: read, id-token: write }
  steps:
    - uses: actions/checkout@<sha40> # vX.Y.Z
      with: { persist-credentials: false }
    - name: Autor del merge autorizado
      env: { ACTOR: "${{ github.actor }}" }
      run: grep -qxF "$ACTOR" .github/prod-approvers
    - run: deploy/scripts/load-env.sh prod >> "$GITHUB_ENV"   # AWS_ROLE y AWS_REGION, versionados en deploy/
    - uses: aws-actions/configure-aws-credentials@<sha40> # vX.Y.Z
      with:
        role-to-assume: ${{ env.AWS_ROLE }}
        aws-region: ${{ env.AWS_REGION }}
    - run: task deploy:run ENV=prod LOCK=deploy/envs/prod.lock
```

## Secretos de CI (solo nombres)
- Inventario: `gh secret list` y `gh variable list` (permitidos), más `grep -rhoE 'secrets\.[A-Z0-9_]+' .github/workflows | sort -u`.
- Los ARN de roles y la región no son secretos: van en `deploy/deploy.env` y `deploy/envs/<ambiente>.env`, y se cambian por PR.
- Secretos de aplicación en SSM Parameter Store/Secrets Manager del cliente, leídos en el host por el instance profile; nunca pasan por el runner ni por el agente.
- Rotación: la hace una persona; el runbook lo documenta `handoff-docs`.
