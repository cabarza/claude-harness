variable "project" {
  description = "Slug del proyecto: prefijo de roles, etiqueta Project de las instancias y /<proyecto>/ en SSM."
  type        = string
}

variable "github_owner" {
  description = "Dueño (org o usuario) de los repos en GitHub."
  type        = string
}

variable "create_provider" {
  description = "Crea el proveedor OIDC de GitHub en la cuenta (solo uno por cuenta)."
  type        = bool
  default     = true
}

variable "repos" {
  description = "Repos que despliegan: kind container (imagen a ECR y deploy por SSM) o static (S3 + CloudFront)."
  type = list(object({
    name = string
    kind = string
    envs = list(string)
  }))
  validation {
    condition     = alltrue([for r in var.repos : contains(["container", "static"], r.kind)])
    error_message = "kind debe ser container o static."
  }
  validation {
    condition     = alltrue(flatten([for r in var.repos : [for e in r.envs : contains(["dev", "staging", "prod"], e)]]))
    error_message = "Los ambientes válidos son dev, staging y prod."
  }
}

variable "rehearsal" {
  description = "Permite ensayar un release del producto: el rol de staging acepta también cd-prod.yml en main."
  type        = bool
  default     = false
}

variable "ecr_repository_arns" {
  description = "ARN del repositorio ECR de cada repo container (salida del módulo ecr)."
  type        = map(string)
  default     = {}
}

variable "static_targets" {
  description = "Por \"<repo>/<ambiente>\": bucket y distribución de CloudFront de cada sitio estático."
  type = map(object({
    bucket_arn       = string
    distribution_arn = string
  }))
  default = {}
}
