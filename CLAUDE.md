# web-services

Monorepo of ALeRCE web service APIs.

## What's active vs. deprecated

- **[`multisurveys-apis/`](multisurveys-apis/) is the current codebase** — one image/chart
  serving 10 APIs (lightcurve, object, magstat, crossmatch, probability, aladin, stamp,
  classifier, features, status). New work goes here. See [`multisurveys-apis/CLAUDE.md`](multisurveys-apis/CLAUDE.md).
- The standalone per-service dirs (`lightcurve/`, `astroobject/`, `xmatch-service/`,
  `periodapi/`, `tns_api/`, `alerts-api/`, `multisurvey-stamps/`, …) are the **older APIs
  being deprecated** in favor of their multisurvey versions. Don't extend them unless asked.

## Shared infra

- `charts/` — Helm charts. The active one is `charts/multisurvey_api/`.
- `ci_new/` — current build/deploy tooling. `ci/` is the old path. For deploying the
  multisurvey image (manual build + push + Helm upgrade), see
  [`multisurveys-apis/DEPLOYMENT.md`](multisurveys-apis/DEPLOYMENT.md).
- **Deploy with Helm, never by patching live deployments with `kubectl`.** Each service's
  Helm values live in AWS SSM Parameter Store; change them there, review with
  `helm diff upgrade`, then `helm upgrade`. `kubectl set image` / `set resources` / `edit`
  drift from SSM and are reverted by the next Helm upgrade. Read-only `kubectl` (get, logs,
  rollout status) is fine.
- `scripts/` — ops tooling run by hand, not from CI.

## The database is far from the APIs: count round trips

In production the APIs and the database are geographically apart, so **every round trip to the database
costs about 150 ms**. A PgBouncer instance next to the APIs keeps the connections to the database open and
reuses them, so opening a session is cheap (a local connection; that's why the multisurvey engine can use
`NullPool`). Every query still pays the full trip, so latency, not query time, usually dominates a request:

- Count the statements a request runs: four small indexed queries cost about 600 ms. Fetch what a request
  needs in as few statements as possible (joins, `IN (...)` / `tuple_(...).in_(...)`, `union_all`, CTEs),
  never one query per object, per step or inside a loop.
- Sharing one session between queries saves nothing in production: PgBouncer already reuses the connection.
  Only fewer statements help.
- Timings from a laptop are misleading: there each new session also opens a connection to the remote
  database, which production doesn't pay. Count statements (e.g. with SQLAlchemy's `echo`) instead.

## After recreating an Ingress or TargetGroupBinding

The `hybrid_webservices_health` CloudWatch dashboard keys every series on the ALB **target
group** dimension, whose name is a truncated hash of the k8s object
(`k8s-multisur-multisur-213937299c` — all 10 multisurvey APIs share that prefix). Recreating an
Ingress or TargetGroupBinding mints a new hash, so the dashboard keeps plotting the *old*
target group: a permanently flat series that reads as a healthy zero rather than as broken
monitoring. Repair it with
[`scripts/heal_dashboard_labels.py`](scripts/heal_dashboard_labels.py) (dry-run by default):

```sh
python3 scripts/heal_dashboard_labels.py hybrid_webservices_health           # report drift
python3 scripts/heal_dashboard_labels.py hybrid_webservices_health --apply   # fix it
```

It resolves each series via TargetGroupBinding → Service selector → Deployment/StatefulSet
using the current kubectl context, then repoints stale dimensions, fixes labels after a
Deployment rename, and repoints the ALB dimension if the ingress group was recreated. Runs are
idempotent, and it saves the previous dashboard body to `<dashboard>.backup.json` in the
working directory (don't commit that file).

The per-series **`label` is the stable identity** (`namespace/workload`, collapsed to one token
when the two match) and the target group hash is derived from it — so don't hand-edit labels in
the CloudWatch console, or the script can no longer find that series' workload and will report
it as an orphan. Orphans are reported, never auto-deleted: retired workloads need the widget
row removed by hand.

## Conventions (from CI)

Python 3.11, Poetry, [`ruff`](https://docs.astral.sh/ruff/). For `multisurveys-apis/`:

- **Format & lint** (run from `multisurveys-apis/`, ruff line-length 120):
  ```sh
  ruff format --check --diff .   # CI: lint.yaml
  ruff check .
  ```
  CI lint only triggers on `multisurveys-apis/**` changes and is currently
  `continue-on-error` (won't block merge) — but match it anyway before pushing.
- **Tests** (run from the package dir, e.g. `multisurveys-apis/`):
  ```sh
  poetry run pytest -x tests --cov src
  ```
  CI (`tests.yaml`) runs pytest per-package, only when that package's files change.

## Workflow

- **This repo is public: never commit sensitive data.** That includes credentials, passwords,
  tokens, private hostnames or IPs, connection strings, AWS account details, and anything
  copied from SSM, Kubernetes secrets or a local `config.yaml` (git ignores it, so keep secrets
  there). Scripts that need credentials take them at run time, from env vars or a file path
  passed as an argument, never as defaults in code. Check the diff for these before every commit.
- **Never commit directly to `main`.** Branch and open a PR (PRs target `main` or `staging`).
- **Bump the multisurvey API version before approving a PR.** The deployed image tag is
  the `pyproject.toml` version, so any PR touching `multisurveys-apis/**` must increase it
  relative to `main` in [`multisurveys-apis/pyproject.toml`](multisurveys-apis/pyproject.toml),
  the only place that holds it (the app reads it back from the installed package).
  Reusing a tag means the deploy ships stale code (and affects all 10 services).

## Future improvements

- **Cache-bust static assets in any other API that grows a browser front-end.** Browsers keep a
  fixed-name JS/CSS file cached across deploys, so a fix can be live yet invisible. The multisurvey
  APIs solve it by serving assets under a versioned path (`{{ ASSETS_URL }}/static/...`, see
  [`core/static_files.py`](multisurveys-apis/src/core/static_files.py)); reuse that pattern rather
  than a `?v=` query, which ES-module relative imports drop.
