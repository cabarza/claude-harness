output "role_arns" {
  description = "ARN por \"<repo>/<ambiente>\": va en AWS_ROLE de deploy/envs/<ambiente>.env de cada repo."
  value       = { for k, r in aws_iam_role.deploy : k => r.arn }
}
