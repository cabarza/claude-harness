variable "region" {
  description = "Región de AWS."
  type        = string
}

variable "project" {
  description = "Slug del proyecto (minúsculas y guiones): etiqueta Project y prefijo de roles y parámetros."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,30}$", var.project))
    error_message = "Usa minúsculas, dígitos y guiones (2 a 31 caracteres)."
  }
}

variable "github_owner" {
  description = "Dueño (org o usuario) de los repos en GitHub."
  type        = string
}

variable "create_oidc_provider" {
  description = "false si la cuenta ya tiene el proveedor OIDC de GitHub."
  type        = bool
  default     = true
}

variable "repos" {
  description = "Repos que despliegan y sus ambientes. kind: container (API, migraciones) o static (web, sitio)."
  type = list(object({
    name = string
    kind = string
    envs = list(string)
  }))
}

variable "static_targets" {
  description = "Por \"<repo>/<ambiente>\" de los repos static: ARN del bucket y de la distribución de CloudFront."
  type = map(object({
    bucket_arn       = string
    distribution_arn = string
  }))
  default = {}
}

variable "rehearsal" {
  description = "Permite ensayar un release del producto: el rol de staging acepta también cd-prod.yml en main."
  type        = bool
  default     = false
}

variable "monthly_budget_usd" {
  description = "Presupuesto mensual de la cuenta, en USD. Lo fija una persona; el agente no lo propone. En la CI llega de INFRA_MONTHLY_BUDGET_USD."
  type        = number
  nullable    = false
}

variable "budget_emails" {
  description = "Correos que reciben los avisos de gasto. Los fija una persona. En la CI llegan de INFRA_BUDGET_EMAILS (lista JSON)."
  type        = list(string)
  nullable    = false
}
