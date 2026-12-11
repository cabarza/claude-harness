# Un repositorio ECR por repo que publica imagen (§18). Tags inmutables: el tag de release es la evidencia de
# que ese digest pasó la verificación (cd-staging lo pone; cd-prod lo comprueba) y nadie puede moverlo.
resource "aws_ecr_repository" "this" {
  for_each             = toset(var.names)
  name                 = each.value
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
  encryption_configuration {
    encryption_type = "AES256"
  }
  tags = { Project = var.project }
}

# Solo se borran imágenes sin tag: las de release (y su rollback) se conservan.
resource "aws_ecr_lifecycle_policy" "this" {
  for_each   = aws_ecr_repository.this
  repository = each.value.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Imágenes sin tag"
      selection = {
        tagStatus   = "untagged"
        countType   = "sinceImagePushed"
        countUnit   = "days"
        countNumber = var.untagged_days
      }
      action = { type = "expire" }
    }]
  })
}
