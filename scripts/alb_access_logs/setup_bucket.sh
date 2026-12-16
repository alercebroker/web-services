#!/usr/bin/env bash
# Create the S3 bucket that receives the web-services-hybrid ALB's access logs.
# Run by hand, once, BEFORE setting ingress.accessLogsBucket in the tap-dachs chart: the ALB
# writes a test file when logging is enabled, and if that fails the AWS Load Balancer
# Controller rejects the change for every ingress in the group.
#
# Usage: setup_bucket.sh <bucket> [prefix=web-services-hybrid] [retention_days=365]
set -euo pipefail

BUCKET=${1:?usage: setup_bucket.sh <bucket> [prefix] [retention_days]}
PREFIX=${2:-web-services-hybrid}
RETENTION_DAYS=${3:-365}
REGION=us-east-1
# Elastic Load Balancing's own account for us-east-1. Regions launched before Aug 2022 deliver
# logs from this principal, not from the logdelivery service principal.
ELB_ACCOUNT=127311923021
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)

aws s3api create-bucket --bucket "$BUCKET" --region "$REGION"
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true

# The logs hold client IPs: keep them only as long as the counts need. Athena query results
# (written under athena-results/ by whoever runs the queries) are throwaway.
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --lifecycle-configuration "{
  \"Rules\": [
    {\"ID\": \"expire-alb-logs\", \"Status\": \"Enabled\", \"Filter\": {\"Prefix\": \"$PREFIX/\"},
     \"Expiration\": {\"Days\": $RETENTION_DAYS}},
    {\"ID\": \"expire-athena-results\", \"Status\": \"Enabled\", \"Filter\": {\"Prefix\": \"athena-results/\"},
     \"Expiration\": {\"Days\": 7}}
  ]}"

aws s3api put-bucket-policy --bucket "$BUCKET" --policy "{
  \"Version\": \"2012-10-17\",
  \"Statement\": [{
    \"Sid\": \"AlbAccessLogs\",
    \"Effect\": \"Allow\",
    \"Principal\": {\"AWS\": \"arn:aws:iam::$ELB_ACCOUNT:root\"},
    \"Action\": \"s3:PutObject\",
    \"Resource\": \"arn:aws:s3:::$BUCKET/$PREFIX/AWSLogs/$ACCOUNT/*\"
  }]}"

echo "Bucket $BUCKET ready. Logs will land under s3://$BUCKET/$PREFIX/AWSLogs/<account>/elasticloadbalancing/$REGION/"
