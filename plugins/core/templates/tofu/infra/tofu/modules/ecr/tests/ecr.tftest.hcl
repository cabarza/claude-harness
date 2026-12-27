# Sin AWS real: proveedor simulado. Si la prueba cubre un escenario, su id va en el nombre del run (SC-<KEY>-<n>-<m>-…).
mock_provider "aws" {}

variables {
  project = "demo"
  names   = ["demo-api"]
}

run "los-tags-de-imagen-son-inmutables" {
  command = plan

  assert {
    condition     = aws_ecr_repository.this["demo-api"].image_tag_mutability == "IMMUTABLE"
    error_message = "El tag de release es evidencia: nadie debe poder moverlo."
  }
}
