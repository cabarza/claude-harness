# Genera plan.json: tofu init && tofu plan -out=tfplan && tofu show -json tfplan > plan.json
# Credenciales falsas a propósito: el plan no llama a AWS.
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region                      = "us-east-1"
  access_key                  = "fake"
  secret_key                  = "fake"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
  skip_region_validation      = true
}

resource "aws_ssm_parameter" "ok" {
  name  = "/acme/staging/URL"
  type  = "String"
  value = "https://staging.acme.cl"
}

resource "aws_cloudwatch_log_group" "ok" {
  name              = "/acme/staging/api"
  retention_in_days = 14
}

resource "aws_route53_record" "ok" {
  zone_id = "Z000000"
  name    = "api.staging.acme.cl"
  type    = "A"
  ttl     = 60
  records = ["192.0.2.1"]
}

resource "aws_sns_topic" "ok" {
  name = "acme-staging-alerts"
}

resource "aws_iam_role" "no" {
  name               = "acme-staging-role"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [] })
}

resource "aws_ssm_parameter" "secure" {
  name  = "/acme/staging/TOKEN"
  type  = "SecureString"
  value = "valor-de-prueba"
}
