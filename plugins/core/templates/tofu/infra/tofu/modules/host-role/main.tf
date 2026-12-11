# Instance profile de los hosts EC2 (§18): agente de SSM (deploy sin SSH), pull de ECR y lectura de los
# secretos del ambiente en SSM Parameter Store (/<proyecto>/<ambiente>/...). La instancia la crea otro módulo
# y debe llevar las etiquetas Project=<proyecto> y Env=<ambiente>: los roles de deploy envían comandos por ellas.
data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

data "aws_iam_policy_document" "ec2_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "host" {
  for_each           = toset(var.envs)
  name               = "${var.project}-${each.value}-host"
  assume_role_policy = data.aws_iam_policy_document.ec2_trust.json
  tags               = { Project = var.project, Env = each.value }
}

resource "aws_iam_role_policy_attachment" "ssm_core" {
  for_each   = aws_iam_role.host
  role       = each.value.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "host" {
  for_each = toset(var.envs)
  statement {
    sid       = "EcrAuth"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }
  statement {
    sid       = "EcrPull"
    actions   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability"]
    resources = var.ecr_repository_arns
  }
  statement {
    sid     = "EnvSecrets"
    actions = ["ssm:GetParametersByPath", "ssm:GetParameter", "ssm:GetParameters"]
    resources = [
      "arn:aws:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter/${var.project}/${each.value}",
      "arn:aws:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter/${var.project}/${each.value}/*",
    ]
  }
}

resource "aws_iam_role_policy" "host" {
  for_each = aws_iam_role.host
  name     = "host"
  role     = each.value.id
  policy   = data.aws_iam_policy_document.host[each.key].json
}

resource "aws_iam_instance_profile" "host" {
  for_each = aws_iam_role.host
  name     = each.value.name
  role     = each.value.name
}
