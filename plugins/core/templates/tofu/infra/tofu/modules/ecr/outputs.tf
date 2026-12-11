output "repository_arns" {
  value = { for k, r in aws_ecr_repository.this : k => r.arn }
}

output "registry" {
  description = "Va en REGISTRY de deploy/deploy.env."
  value       = length(aws_ecr_repository.this) > 0 ? split("/", values(aws_ecr_repository.this)[0].repository_url)[0] : null
}
