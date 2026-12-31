variable "project" {
  description = "Slug del proyecto: prefijo del nombre del presupuesto."
  type        = string
}

variable "monthly_usd" {
  description = "Monto mensual en USD. Lo fija una persona; el agente no lo propone."
  type        = number
  nullable    = false
  validation {
    condition     = var.monthly_usd > 0
    error_message = "El monto mensual debe ser mayor que 0."
  }
}

variable "emails" {
  description = "Correos que reciben los avisos. Los fija una persona."
  type        = list(string)
  nullable    = false
  validation {
    condition     = length(var.emails) >= 1 && length(var.emails) <= 10
    error_message = "Indica entre 1 y 10 correos (límite de AWS)."
  }
}
