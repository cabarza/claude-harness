variable "project" {
  description = "Slug del proyecto (etiqueta Project)."
  type        = string
}

variable "names" {
  description = "Repos que publican imagen (kind container)."
  type        = list(string)
}

variable "untagged_days" {
  description = "Días que se conservan las imágenes sin tag (capas intermedias de builds)."
  type        = number
  default     = 14
}
