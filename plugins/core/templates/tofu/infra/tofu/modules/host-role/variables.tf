variable "project" {
  description = "Slug del proyecto."
  type        = string
}

variable "envs" {
  description = "Ambientes con instancias (una instancia de perfil por ambiente)."
  type        = list(string)
}

variable "ecr_repository_arns" {
  description = "Repositorios ECR de los que el host descarga imágenes."
  type        = list(string)
}
