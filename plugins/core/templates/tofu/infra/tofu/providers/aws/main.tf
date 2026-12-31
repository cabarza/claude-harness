# Lo mínimo para que la CI despliegue (§18, §31): registry, roles OIDC por repo y ambiente, e instance profile
# de los hosts. La red, las instancias EC2, Caddy, la BD, S3 + CloudFront y SES van en módulos aparte.
# `tofu apply` lo ejecuta solo una persona (task infra:bootstrap); el agente prepara el plan (§11).
locals {
  container_repos = [for r in var.repos : r.name if r.kind == "container"]
  host_envs       = distinct(flatten([for r in var.repos : r.envs if r.kind == "container"]))
}

module "ecr" {
  source  = "../../modules/ecr"
  project = var.project
  names   = local.container_repos
}

module "github_oidc" {
  source              = "../../modules/github-oidc"
  project             = var.project
  github_owner        = var.github_owner
  create_provider     = var.create_oidc_provider
  repos               = var.repos
  ecr_repository_arns = module.ecr.repository_arns
  static_targets      = var.static_targets
  rehearsal           = var.rehearsal
}

module "host_role" {
  source              = "../../modules/host-role"
  project             = var.project
  envs                = local.host_envs
  ecr_repository_arns = values(module.ecr.repository_arns)
}

module "budget" {
  source      = "../../modules/budget"
  project     = var.project
  monthly_usd = var.monthly_budget_usd
  emails      = var.budget_emails
}
