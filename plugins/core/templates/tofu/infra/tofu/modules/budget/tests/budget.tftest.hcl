# Sin AWS real: proveedor simulado.
mock_provider "aws" {}

variables {
  project     = "demo"
  monthly_usd = 7
  emails      = ["a@example.com", "b@example.com"]
}

run "el-monto-es-mensual-y-en-dolares" {
  command = plan

  assert {
    condition = alltrue([
      aws_budgets_budget.monthly.limit_amount == "7",
      aws_budgets_budget.monthly.limit_unit == "USD",
      aws_budgets_budget.monthly.time_unit == "MONTHLY",
      aws_budgets_budget.monthly.budget_type == "COST",
    ])
    error_message = "El presupuesto debe ser de costo, mensual, en USD y por el monto indicado."
  }
}

run "avisa-a-todos-en-los-tres-umbrales" {
  command = plan

  assert {
    condition = toset([
      for n in aws_budgets_budget.monthly.notification : "${n.notification_type}/${n.threshold}"
    ]) == toset(["ACTUAL/80", "ACTUAL/100", "FORECASTED/100"])
    error_message = "Los avisos son 80 % y 100 % del gasto real y 100 % de la proyección."
  }
  assert {
    condition = alltrue([
      for n in aws_budgets_budget.monthly.notification :
      n.threshold_type == "PERCENTAGE" && n.comparison_operator == "GREATER_THAN" && toset(n.subscriber_email_addresses) == toset(var.emails)
    ])
    error_message = "Cada aviso va en porcentaje y a todos los correos."
  }
}

run "rechaza-un-monto-cero" {
  command = plan
  variables { monthly_usd = 0 }
  expect_failures = [var.monthly_usd]
}

run "rechaza-una-lista-de-correos-vacia" {
  command = plan
  variables { emails = [] }
  expect_failures = [var.emails]
}

run "rechaza-mas-de-diez-correos" {
  command = plan
  variables { emails = [for i in range(11) : "p${i}@example.com"] }
  expect_failures = [var.emails]
}
