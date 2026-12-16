# ALB access logs for web-services-hybrid

Access logs for the shared ALB behind `api.alerce.online`, `api-lsst.alerce.online`,
`tap.alerce.online` and the other hosts in the `web-services-hybrid` ingress group. They exist to
count unique users (client IPs) per month. Before this, nothing kept that history: ALB, CloudFront
and WAF logging were off, and pod logs only cover 12–60 hours.

Cost: under $1/month at about 19M requests/month (S3 storage of about 1.5 GB/month gzipped, plus
log-file PUTs). Delivering the logs costs nothing, and an Athena query over a month costs about
$0.01.

## Turning it on (order matters)

1. **Create the bucket** before anything references it:
   ```sh
   scripts/alb_access_logs/setup_bucket.sh <bucket>        # optional: [prefix] [retention_days]
   ```
2. **Enable logging through the tap-dachs chart** (tap_dachs repo, chart ≥ 0.2.1). Only that
   ingress sets `load-balancer-attributes` for the group, so the value lives there. Follow that
   repo's deploy steps: build the values from `helm get values`, set
   `ingress.accessLogsBucket=<bucket>`, run `helm diff upgrade`, then `helm upgrade`, then write
   the values back to SSM (`/services/tap-dachs-helm-values`).
3. **Check delivery:** within a minute the ALB writes `ELBAccessLogTestFile` under
   `s3://<bucket>/web-services-hybrid/AWSLogs/<account>/`. Real logs follow every 5 minutes. Also
   check the controller accepted the change:
   `kubectl -n tap-dachs describe ingress ws-ingress` should show no `FailedDeployModel` event.
4. **Query:** fill in `<bucket>`/`<account>` in [`athena.sql`](athena.sql) locally (don't commit
   them) and run it, starting with the sanity query.

## Turning it off

Unset `ingress.accessLogsBucket` and `helm upgrade` tap-dachs. The ALB attribute goes back to
disabled. The logs already written expire under the bucket's lifecycle rule.

## Caveats

- The logs hold client IPs, which are personal data. Retention defaults to 365 days, the minimum
  for a yearly count.
- ALB logs have no `Referer`, so the website split is by API host rather than by page.
- About 80% of client IPs belong to scrapers. Some of them spoof browser user-agents, so filter
  them (see the fleet query) before quoting a number of people.
