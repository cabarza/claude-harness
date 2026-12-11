output "instance_profiles" {
  description = "Instance profile por ambiente, para la instancia EC2 de ese ambiente."
  value       = { for k, p in aws_iam_instance_profile.host : k => p.name }
}
