output "registry" {
  description = "REGISTRY de deploy/deploy.env de los repos container."
  value       = module.ecr.registry
}

output "deploy_roles" {
  description = "AWS_ROLE de deploy/envs/<ambiente>.env, por \"<repo>/<ambiente>\"."
  value       = module.github_oidc.role_arns
}

output "host_instance_profiles" {
  description = "Instance profile de la instancia EC2 de cada ambiente."
  value       = module.host_role.instance_profiles
}
