# OIDC de GitHub Actions hacia AWS (§18, §28)

Los roles y el proveedor OIDC se crean con OpenTofu en `infra/tofu/modules/iam-oidc` y los aplica una persona. El agente redacta el módulo y el plan; nunca hace `apply` ni llamadas `aws iam` mutantes (hook).

## Claims y límites
- AWS IAM compara en la trust policy `token.actions.githubusercontent.com:aud` y `:sub`.
- Para exigir también el workflow (`job_workflow_ref`), una persona personaliza la plantilla del claim `sub` del repo con la API de GitHub (`/repos/{owner}/{repo}/actions/oidc/customization/sub`) para incluir `repo`, `ref` y `job_workflow_ref`. La trust policy compara entonces el `sub` completo. Verifica en la documentación vigente de AWS y GitHub qué claims evalúa IAM antes de aplicar; si IAM evaluara `job_workflow_ref` directamente, úsalo como condición aparte.
- Sin environment `production` restringido (privado Free, §28 U3), el `sub` se basa en `ref`, no en `environment`.

## Roles por ambiente
| Rol | Debe coincidir | Nunca |
|---|---|---|
| `deploy-dev` | `ref:refs/heads/develop` + `cd-dev.yml@refs/heads/develop` | ramas `feature/**`, `fix/**` |
| `deploy-staging` | `ref:refs/tags/v*` + `cd-staging.yml@refs/tags/v*`; el job verifica que el commit del tag está en `main` | tags fuera de `main` |
| `deploy-prod` | `ref:refs/heads/main` + `cd-prod.yml@refs/heads/main`; el job verifica `.github/prod-approvers` y la attestation | cualquier otro workflow o rama |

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
Permisos del rol de prod: `ssm:SendCommand` limitado al documento y a las instancias etiquetadas del ambiente, `ecr:` de solo lectura si el host no tira con su instance profile. Nada de `iam:*` ni `*`.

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
    - uses: aws-actions/configure-aws-credentials@<sha40> # vX.Y.Z
      with:
        role-to-assume: ${{ vars.AWS_ROLE_PROD }}   # ARN como variable, no secreto
        aws-region: ${{ vars.AWS_REGION }}
    - run: task deploy TARGET=aws-ec2-ssm ENV=prod
```

## Secretos de CI (solo nombres)
- Inventario: `gh secret list` y `gh variable list` (permitidos), más `grep -rhoE 'secrets\.[A-Z0-9_]+' .github/workflows | sort -u`.
- Los ARN de roles y la región son `vars`, no secretos.
- Secretos de aplicación en SSM Parameter Store/Secrets Manager del cliente, leídos en el host por el instance profile; nunca pasan por el runner ni por el agente.
- Rotación: la hace una persona; el runbook lo documenta `handoff-docs`.
