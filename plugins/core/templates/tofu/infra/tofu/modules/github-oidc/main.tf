# Roles que asumen los workflows de despliegue por OIDC (§18, §31). Uno por repo y ambiente, sin secretos.
# La trust policy compara el `sub` completo: repo, ref y workflow (job_workflow_ref). Para que GitHub lo emita,
# una persona personaliza la plantilla del claim en cada repo (ver README del repo de infraestructura).
# Ninguna rama feature/** ni otro workflow puede asumir estos roles.
data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

locals {
  account = data.aws_caller_identity.current.account_id
  region  = data.aws_region.current.region
  # Refs y workflows que pueden asumir el rol de cada ambiente. Con rehearsal, cd-prod.yml también despliega a
  # staging: es el ensayo de un release del producto. El rol de prod no cambia.
  triggers = {
    dev = [{ ref = "refs/heads/develop", workflow = "cd-dev.yml@refs/heads/develop" }]
    staging = concat(
      [{ ref = "refs/tags/*", workflow = "cd-staging.yml@refs/tags/*" }],
      var.rehearsal ? [{ ref = "refs/heads/main", workflow = "cd-prod.yml@refs/heads/main" }] : [],
    )
    prod = [{ ref = "refs/heads/main", workflow = "cd-prod.yml@refs/heads/main" }]
  }
  # Un sitio estático tiene rol solo cuando su bucket y distribución están en static_targets.
  roles = {
    for pair in flatten([for r in var.repos : [for e in r.envs : { repo = r.name, kind = r.kind, env = e }]]) :
    "${pair.repo}/${pair.env}" => pair
    if pair.kind == "container" || contains(keys(var.static_targets), "${pair.repo}/${pair.env}")
  }
  container_repo_arns = [for r in var.repos : var.ecr_repository_arns[r.name] if r.kind == "container"]
  provider_arn = var.create_provider ? aws_iam_openid_connect_provider.github[0].arn : (
    "arn:aws:iam::${local.account}:oidc-provider/token.actions.githubusercontent.com"
  )
}

resource "aws_iam_openid_connect_provider" "github" {
  count          = var.create_provider ? 1 : 0
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "trust" {
  for_each = local.roles
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [local.provider_arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values = [for t in local.triggers[each.value.env] : join(":", [
        "repo:${var.github_owner}/${each.value.repo}",
        "ref:${t.ref}",
        "job_workflow_ref:${var.github_owner}/${each.value.repo}/.github/workflows/${t.workflow}",
      ])]
    }
  }
}

resource "aws_iam_role" "deploy" {
  for_each             = local.roles
  name                 = "${var.project}-${replace(each.key, "/", "-")}-deploy"
  assume_role_policy   = data.aws_iam_policy_document.trust[each.key].json
  max_session_duration = 3600
  tags                 = { Project = var.project, Env = each.value.env, Repo = each.value.repo }
}

data "aws_iam_policy_document" "container" {
  for_each = { for k, v in local.roles : k => v if v.kind == "container" }

  # Deploy por SSM solo en las instancias del proyecto y del ambiente.
  statement {
    sid       = "SendCommandToEnvInstances"
    actions   = ["ssm:SendCommand"]
    resources = ["arn:aws:ec2:${local.region}:${local.account}:instance/*"]
    condition {
      test     = "StringEquals"
      variable = "ssm:resourceTag/Project"
      values   = [var.project]
    }
    condition {
      test     = "StringEquals"
      variable = "ssm:resourceTag/Env"
      values   = [each.value.env]
    }
  }
  statement {
    sid       = "RunShellScriptDocument"
    actions   = ["ssm:SendCommand"]
    resources = ["arn:aws:ssm:${local.region}::document/AWS-RunShellScript"]
  }
  statement {
    sid       = "ReadCommandResults"
    actions   = ["ssm:ListCommands", "ssm:ListCommandInvocations", "ssm:GetCommandInvocation"]
    resources = ["*"]
  }
  # Registro del digest desplegado (/<proyecto>/<ambiente>/deploy/<repo>) y lectura del de otros repos.
  statement {
    sid       = "DeployedDigests"
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter/${var.project}/${each.value.env}/deploy/*"]
  }
  statement {
    sid       = "RecordOwnDigest"
    actions   = ["ssm:PutParameter"]
    resources = ["arn:aws:ssm:${local.region}:${local.account}:parameter/${var.project}/${each.value.env}/deploy/${each.value.repo}"]
  }
  statement {
    sid       = "EcrAuth"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }
  # Lectura de las imágenes del proyecto (escaneo, E2E con la imagen de migraciones, evidencia en prod).
  statement {
    sid       = "EcrRead"
    actions   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability", "ecr:DescribeImages"]
    resources = local.container_repo_arns
  }
  # Publicar imágenes: solo dev y staging (prod promueve el digest ya publicado, nunca construye).
  dynamic "statement" {
    for_each = each.value.env == "prod" ? [] : [1]
    content {
      sid       = "EcrPushOwnRepo"
      actions   = ["ecr:InitiateLayerUpload", "ecr:UploadLayerPart", "ecr:CompleteLayerUpload", "ecr:PutImage"]
      resources = [var.ecr_repository_arns[each.value.repo]]
    }
  }
}

data "aws_iam_policy_document" "static" {
  for_each = { for k, v in local.roles : k => v if v.kind == "static" }
  statement {
    sid       = "ListSiteBucket"
    actions   = ["s3:ListBucket"]
    resources = [var.static_targets[each.key].bucket_arn]
  }
  statement {
    sid       = "WriteSite"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${var.static_targets[each.key].bucket_arn}/*"]
  }
  statement {
    sid       = "Invalidate"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = [var.static_targets[each.key].distribution_arn]
  }
}

resource "aws_iam_role_policy" "deploy" {
  for_each = local.roles
  name     = "deploy"
  role     = aws_iam_role.deploy[each.key].id
  policy   = each.value.kind == "container" ? data.aws_iam_policy_document.container[each.key].json : data.aws_iam_policy_document.static[each.key].json
}
