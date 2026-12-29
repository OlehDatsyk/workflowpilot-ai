# WorkflowPilot AI

[![CI](https://github.com/OlehDatsyk/workflowpilot-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/OlehDatsyk/workflowpilot-ai/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Workflow automation you can host yourself. Draw a workflow on a canvas, start it by hand, on a
schedule or from a webhook, and see exactly what every step did. An AI assistant can draft a
workflow from a plain description; nothing it writes is saved until you approve it.

![The workflow editor with a template that filters sample orders](docs/screenshots/editor-template.png)

**Live demo:** [workflowpilot-ai.onrender.com](https://workflowpilot-ai.onrender.com). It runs on a free plan, so the
first page can take about a minute to open. Accounts and workflows are deleted whenever the demo goes to sleep or
restarts, so do not enter real passwords or API keys.

## What it does

|                 |                                                                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Triggers**    | Manual start with JSON input, cron schedule with time zone, signed webhook                                                              |
| **Actions**     | HTTP request, email (SMTP or Resend), create or update a task, transform data, notify the workspace, ask AI (OpenAI, Anthropic, Gemini) |
| **Logic**       | If / else, filter a list, stop early, error paths; branches can join again                                                              |
| **Data**        | `{{trigger.body.email}}`, `{{steps.http_1.body.id}}`, defaults and formats, with an "Insert data" menu                                  |
| **Reliability** | Retries with growing delays, time limits, cancellation, recovery after a crash, no duplicate runs for repeated clicks or deliveries     |
| **History**     | Status, input, output, error and attempts for each step; run log; analytics                                                             |
| **Editor**      | Unsaved work is kept, live validation, version history with restore, warning when two people edit at once                               |
| **Teams**       | Workspaces with owner, admin, editor and viewer roles; invitation links; audit log                                                      |
| **Assistant**   | Drafts or changes a workflow, explains a failed run                                                                                     |

Three starter templates are included. The "Filter a list of orders" template uses made-up sample
orders and says so. There are no paid plans and no simulated integrations: a feature that needs an
account elsewhere says which one, and fails visibly when it is missing.

| Run details                                | Integrations                                       |
| ------------------------------------------ | -------------------------------------------------- |
| ![Run details](docs/screenshots/run.png)   | ![Integrations](docs/screenshots/integrations.png) |
| **Overview**                               | **Step settings**                                  |
| ![Overview](docs/screenshots/overview.png) | ![Step settings](docs/screenshots/editor.png)      |

## Start it on your computer

You need [Node.js](https://nodejs.org) 22.19 or newer. No database installation, no Docker, no API keys.

- **Windows:** double-click `Start App.bat`
- **Mac:** double-click `Start App (Mac).command`
- **Terminal, any system:**

```bash
git clone https://github.com/OlehDatsyk/workflowpilot-ai.git
cd workflowpilot-ai
npm ci
npm run app
```

Then open <http://localhost:3000> and create an account. The first start takes a few minutes, because
it installs components and builds the app. It also creates `.env` with random secrets and a private
PostgreSQL database in `~/.workflowpilot-ai`.

[INSTRUCTION.md](INSTRUCTION.md) explains every feature, self-hosting, backups and troubleshooting.

## How it is built

```mermaid
flowchart LR
  B[Browser] --> W[Web server and API<br/>Next.js]
  X[Other systems] -- signed webhook --> W
  W -- adds runs --> P[(PostgreSQL<br/>data and queue)]
  K[Worker] -- takes runs, stores each step --> P
  K --> H[HTTP services]
  K --> E[SMTP / Resend]
  K --> A[OpenAI / Anthropic / Gemini]
```

- **Web server and worker are separate processes.** The web server never runs a workflow, so a slow
  step cannot slow the interface down. You can run several workers.
- **PostgreSQL is also the queue.** Starting a run and recording it is one transaction. Workers take
  runs with `FOR UPDATE SKIP LOCKED`, hold a 30-second lease that they renew, and save the state after
  every step. There is no Redis to operate or to lose jobs in.
- **After a crash** another worker continues from the last finished step. An email or a changing HTTP
  request that was interrupted is reported as "outcome unknown", not silently repeated.
- **Workflows are data.** There is no `eval` and no user code. Templates only read values.

| Part     | Technology                                                     |
| -------- | -------------------------------------------------------------- |
| Web, API | Next.js 16, React 19, TypeScript 6, Tailwind CSS 4, React Flow |
| Database | PostgreSQL (tested with 18), Drizzle ORM, SQL migrations       |
| Tests    | Vitest, Playwright, axe                                        |
| Hosting  | Docker, Docker Compose, Render Blueprint                       |

```
src/app            pages
src/components     interface, editor in components/editor
src/lib            shared by browser and server: node definitions, validation, templates
src/server         API, database, security, connectors, AI, execution engine
src/worker         worker process
drizzle            SQL migrations
scripts            local start, combined start, password reset
tests              unit, integration, e2e
```

**Main tables:** `users`, `sessions`, `workspaces`, `workspace_members`, `workspace_invitations`,
`workflows`, `workflow_versions`, `workflow_nodes`, `workflow_edges`, `workflow_schedules`,
`webhook_endpoints`, `executions`, `execution_steps`, `execution_logs`, `integrations`, `tasks`,
`notifications`, `audit_events`. Composite foreign keys stop a run, task or credential from pointing
into another workspace, even if application code had a bug.

## Settings

`npm run app` needs none of these. For your own hosting, copy `.env.example` to `.env`.

| Variable                                                     | Required | Meaning                                                                                    |
| ------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                                               | yes      | PostgreSQL connection string                                                               |
| `ENCRYPTION_KEY`                                             | yes      | 32 or more random characters. Protects stored credentials. **Keep a backup**               |
| `APP_URL`                                                    | yes      | Public address, `https://` in production. On Render the service address is used by default |
| `ENCRYPTION_KEY_PREVIOUS`                                    |          | Old key during a key change                                                                |
| `DATABASE_SSL`                                               |          | `true` to require a verified TLS connection to the database                                |
| `DATABASE_POOL_MAX`                                          |          | Connections per process, default 10                                                        |
| `TRUSTED_PROXY_HOPS`                                         |          | Reverse proxies in front of the app, default 0. See INSTRUCTION.md                         |
| `ALLOW_REGISTRATION`                                         |          | `false` closes public sign-up                                                              |
| `WORKER_CONCURRENCY`, `WORKSPACE_CONCURRENCY`                |          | Runs at the same time per worker (5) and per workspace (3)                                 |
| `EXECUTION_RETENTION_DAYS`                                   |          | Finished runs are deleted after this many days, default 30                                 |
| `ASSISTANT_PROVIDER`, `ASSISTANT_API_KEY`, `ASSISTANT_MODEL` |          | AI provider for everybody. Without it, each workspace can add its own under Integrations   |

## Develop and test

```bash
npm run dev          # reloads on changes, with worker and database
npm run check        # lint, formatting, types, unit and integration tests
npm run build
npm run test:e2e     # browser tests on the production build
```

The tests start their own temporary PostgreSQL. They use local stand-ins for HTTP, SMTP and AI
services, need no API keys and cost nothing. On Windows the browser tests use Microsoft Edge; on other
systems run `npx playwright install chromium` once.

After changing `src/server/db/schema.ts`, run `npm run db:generate` and commit the new migration.

## Deploy

- **Render:** [`render.yaml`](render.yaml) creates the web server, the worker and PostgreSQL. This uses
  paid plans. [`deploy/render-free.yaml`](deploy/render-free.yaml) is a free setup with a Neon
  database, and [`deploy/render-demo.yaml`](deploy/render-demo.yaml) is the public demo with temporary data.
- **Your own server:** `docker compose up --build -d` behind a reverse proxy with HTTPS.

Steps for both are in [INSTRUCTION.md](INSTRUCTION.md#deploy-to-render).

## Security

Credentials are encrypted with AES-256-GCM and never sent back to the browser. Workflow requests can
only reach public addresses. Webhooks are signed. Roles are checked on the server for every request.
[SECURITY.md](SECURITY.md) lists the measures and how to report a problem, and
[PROJECT_REVIEW.md](PROJECT_REVIEW.md) the audit findings and remaining risks. The project has not had
an external security review.

## Known limits

- The connections to OpenAI, Anthropic, Gemini and Resend follow their documentation and are tested
  against stand-ins, not yet against the live services.
- Email addresses are not verified, and invitations are links that you send yourself. A forgotten password
  is reset by the operator with a command.
- Steps run one after another, also in parallel branches. There are no loops, sub-workflows or custom code.
- Files and binary data are not supported; a step result can be up to 1 MB.

## License

[MIT](LICENSE)
