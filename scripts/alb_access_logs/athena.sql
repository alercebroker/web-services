-- Athena over the web-services-hybrid ALB access logs.
-- Replace <bucket> and <account> before running; this repo is public, so don't commit them filled in.
-- Run with the result location s3://<bucket>/athena-results/ (the primary workgroup has none set).

CREATE DATABASE IF NOT EXISTS alb_logs;

-- Table layout and regex from the AWS docs ("Querying Application Load Balancer logs"), with
-- partition projection so no MSCK/partition maintenance is needed. Check it against the first
-- real file (sanity query below) before trusting any count.
CREATE EXTERNAL TABLE IF NOT EXISTS alb_logs.web_services_hybrid (
  type string, time string, elb string, client_ip string, client_port int,
  target_ip string, target_port int, request_processing_time double,
  target_processing_time double, response_processing_time double, elb_status_code int,
  target_status_code string, received_bytes bigint, sent_bytes bigint, request_verb string,
  request_url string, request_proto string, user_agent string, ssl_cipher string,
  ssl_protocol string, target_group_arn string, trace_id string, domain_name string,
  chosen_cert_arn string, matched_rule_priority string, request_creation_time string,
  actions_executed string, redirect_url string, lambda_error_reason string,
  target_port_list string, target_status_code_list string, classification string,
  classification_reason string, conn_trace_id string
)
PARTITIONED BY (day string)
ROW FORMAT SERDE 'org.apache.hadoop.hive.serde2.RegexSerDe'
WITH SERDEPROPERTIES (
  'serialization.format' = '1',
  'input.regex' = '([^ ]*) ([^ ]*) ([^ ]*) ([^ ]*):([0-9]*) ([^ ]*)[:-]([0-9]*) ([-.0-9]*) ([-.0-9]*) ([-.0-9]*) (|[-0-9]*) (-|[-0-9]*) ([-0-9]*) ([-0-9]*) \"([^ ]*) (.*) (- |[^ ]*)\" \"([^\"]*)\" ([A-Z0-9-_]+) ([A-Za-z0-9.-]*) ([^ ]*) \"([^\"]*)\" \"([^\"]*)\" \"([^\"]*)\" ([-.0-9]*) ([^ ]*) \"([^\"]*)\" \"([^\"]*)\" \"([^ ]*)\" \"([^\\s]+?)\" \"([^\\s]+)\" \"([^ ]*)\" \"([^ ]*)\" ?([^ ]*)? ?( .*)?'
)
LOCATION 's3://<bucket>/web-services-hybrid/AWSLogs/<account>/elasticloadbalancing/us-east-1/'
TBLPROPERTIES (
  'projection.enabled' = 'true',
  'projection.day.type' = 'date',
  'projection.day.range' = '2026/11/01,NOW',
  'projection.day.format' = 'yyyy/MM/dd',
  'projection.day.interval' = '1',
  'projection.day.interval.unit' = 'DAYS',
  'storage.location.template' = 's3://<bucket>/web-services-hybrid/AWSLogs/<account>/elasticloadbalancing/us-east-1/${day}'
);

-- Sanity: unparsed lines come back with every column NULL. Expect unparsed = 0.
SELECT count(*) AS lines, count_if(client_ip IS NULL) AS unparsed
FROM alb_logs.web_services_hybrid WHERE day = date_format(current_date - interval '1' day, '%Y/%m/%d');

-- Unique client IPs per month, by host and a coarse client class. ALB logs carry no Referer, so
-- the website split is by API host: api-lsst.* is the LSST explorer, api.* the ZTF explorer
-- plus the Python client. 'browser' still includes scraper fleets that spoof browser UAs;
-- use the next query to spot them.
SELECT substr(day, 1, 7) AS month, domain_name,
  CASE
    WHEN regexp_like(user_agent, '(?i)bot|spider|crawl|slurp|compatible|externalhit|headless|meta-|preview')
      OR regexp_like(client_ip, '^(17|57\.141|173\.252|69\.171|69\.63|66\.220|31\.13|157\.240|116\.179|220\.181|180\.76|66\.249)\.')
      THEN 'bot'
    WHEN user_agent LIKE 'Mozilla%' THEN 'browser'
    ELSE 'script'
  END AS class,
  count(DISTINCT client_ip) AS unique_ips,
  count(*) AS requests
FROM alb_logs.web_services_hybrid
WHERE day >= '2026/11/01'
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3;

-- Scraper-fleet check: a single exact browser UA seen from hundreds of unrelated IPs is a fleet,
-- not a population (e.g. "X11; Linux ... Chrome/157.0.0.0" and "Chrome/124.0.6367.207" in Nov 2026;
-- real Chrome sends NNN.0.0.0). Exclude what this surfaces before quoting a "people" number.
SELECT user_agent, count(DISTINCT client_ip) AS ips,
  count(DISTINCT regexp_extract(client_ip, '^(\d+\.\d+)\.')) AS distinct_16s, count(*) AS requests
FROM alb_logs.web_services_hybrid
WHERE day >= date_format(current_date - interval '30' day, '%Y/%m/%d') AND user_agent LIKE 'Mozilla%'
GROUP BY 1 ORDER BY 2 DESC LIMIT 30;
