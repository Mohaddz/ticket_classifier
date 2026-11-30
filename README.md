# Ticket classification service

A Fastify API accepts support tickets. A separate Bun worker classifies them asynchronously using a Postgres-backed BullMQ queue.

## Run

Run these commands from Bash on Linux or WSL. The stack commands use Docker Compose. Evals use Bun and uv.

| Command | What it does |
| --- | --- |
| `bash loura.sh up` | Build and start the API, worker, and database. Prints the Swagger UI URL. |
| `bash loura.sh stop` | Stop the stack gracefully. |
| `bash loura.sh status` | Show container status. |
| `bash loura.sh logs` | Follow logs for the whole stack. |
| `bash loura.sh logs worker` | Follow one service's logs. Replace `worker` with another service name as needed. |
| `bash loura.sh samples --count 50` | Submit randomized tickets through the API. Omit `--count` for 10. |
| `bash loura.sh eval` | Run the local evaluation. |
| `bash loura.sh eval --help` | List evaluation options. |
| `bash loura.sh help` | Show the command reference. |

The image bundles XtremeDistil for local classification. Local mode returns a fixed summary. For ticket-specific summaries, set `CLASSIFIER_MODE=live` and `OPENROUTER_API_KEY` in `.env`, then run `bash loura.sh up`. Live mode uses Groundhog for labels and Liquid for the summary.

### Sample tickets

The stack seeds 50 sample tickets on startup, including the original 10. Their IDs stay the same across restarts. Set `SEED_SAMPLE_TICKETS=false` in `.env` to skip seeding.

`bash loura.sh samples --count 300` runs a load test against `POST /tickets`. Each submission picks content from the 50 samples and gets a fresh ID. The script accepts 1–300 tickets and waits when the API returns `429`. The default API limit is 30 submissions per minute per IP. Set `SUBMISSION_RATE_LIMIT_PER_MINUTE=300` before starting the stack for a 300-ticket burst.

## API

Open [Swagger UI](http://localhost:3000/docs) to try the endpoints in your browser. The [OpenAPI schema](http://localhost:3000/docs/json) is available as JSON.

| Request | Result |
| --- | --- |
| `POST /tickets` with `{"id":"t-1","subject":"Invoice","body":"Where is my invoice?"}` | `202` for a new ticket. `200` returns the existing ticket for a duplicate ID. |
| `GET /tickets/{id}` | `200` with the ticket or `404`. |
| `GET /tickets?category=billing&priority=low&limit=20` | `200` with `items` and `nextCursor`. Pass that cursor with the same filters for the next page. |

A ticket includes its original text, status, classification, and UTC timestamps. Classification fields are null while pending or failed. Errors use `{"error":{"code":"INVALID_REQUEST","message":"Invalid request."}}`. Invalid input returns `400`, exceeding the submission limit returns `429` with `Retry-After`, and database outages return `503`.

## Design

- **Storage and delivery.** One Postgres transaction saves the ticket and an outbox row. The worker publishes the row to BullMQ using the run ID as its job ID. Provider calls run outside database transactions.
- **Concurrency.** One active job per worker by default. `WORKER_CONCURRENCY` sets the per-replica limit. Scale workers on queue wait time and API replicas on request load. The demo limits submissions to 30 per minute per IP in each API process.
- **Failure and restart.** A 60-second attempt deadline and retries after 5 and 30 seconds bound model failures. After three attempts the ticket becomes `failed`. On shutdown, the worker stops taking jobs and drains active work. After a forced stop, BullMQ recovers stalled jobs. A result committed before a crash is reused. A crash before commit can repeat the model call.
- **Untrusted text.** The live provider receives ticket text separately from task instructions and gets no tools. Choice labels are predefined, and the worker validates both labels and the summary before saving. A model can still pick a valid but incorrect label.

## Reclassify and verify

```sh
docker compose exec worker bun run reclassify t-1005
docker compose exec worker bun run reclassify --stale --dry-run
docker compose exec worker bun run reclassify --stale --batch 50
```

The ID command accepts failed or stale tickets. Bump the classifier version when the model, prompts, rubric, or labels change. Deploy the updated worker before requeuing stale tickets.

Run `bun install --frozen-lockfile`, then `bun run check` and `bun test`. `bun run test:integration` uses `TEST_DATABASE_URL` for a Postgres server where it can create a temporary database. `bun run test:shutdown` uses Docker Compose to check graceful and forced stops.

## Evaluation

Install Bun and uv, then run `bash loura.sh eval`. The script installs the locked dependencies and prepares XtremeDistil for local runs.

The local eval measures exact-match agreement for category and priority and checks the fixed summary. The evals run directly against the classifier adapters and need no running services.

Set `OPENROUTER_API_KEY` in `.env` for live evaluation.

| Command | Evaluates |
| --- | --- |
| `bash loura.sh eval --mode live --labels-only` | Groundhog category and priority |
| `bash loura.sh eval --mode live` | Groundhog labels and Liquid summaries scored by Jev |
| `bash loura.sh eval --mode live --fixture t-1005` | The full pipeline on one ticket |

Eval concurrency defaults to 64 in-flight tickets. Set `--concurrency 32` to lower it or use a value up to 256. Live predictions and Jev scores run concurrently. Local XtremeDistil uses up to four CPU workers to limit memory use.

```sh
bash loura.sh eval --mode live --concurrency 32
```

Choose `progress` (default) for one progress bar, `all` for progress and metric logs, `logs` for per-ticket metric logs, or `none` (also `--quiet`) for the final report. Add `--examples 0` to hide mismatch examples.

`eval-report.json` holds aggregate scores. `eval-report.cases.jsonl` streams per-ticket results, whose order can vary. Use `--output <path>` to name both files for a separate run.

For larger datasets, use `--dataset tickets.jsonl` with one labeled ticket per line. Include `id`, `subject`, `body`, `category`, and `priority`. Use `--limit 1000` to preview a large run.

**Trade-offs.** The local baseline matched category on 7 of 13 fixtures and priority on 8 of 13. Ambiguous tickets still need review. The local summary is a placeholder. With more time, I would expand the labeled set, add shared rate limiting before scaling the API, and add retention for completed jobs and outbox rows.
