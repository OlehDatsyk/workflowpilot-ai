# Instructions

- [Start the app](#start-the-app)
- [Your first workflow](#your-first-workflow)
- [Triggers](#triggers)
- [Using data from earlier steps](#using-data-from-earlier-steps)
- [When a step fails](#when-a-step-fails)
- [Integrations](#integrations)
- [The assistant](#the-assistant)
- [Teams and roles](#teams-and-roles)
- [Host it yourself](#host-it-yourself)
- [Deploy to Render](#deploy-to-render)
- [Operate it](#operate-it)
- [Troubleshooting](#troubleshooting)

## Start the app

Install [Node.js](https://nodejs.org) 22.19 or newer (24 LTS is recommended).

| System     | How                                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------- |
| Windows    | Double-click `Start App.bat`                                                                         |
| Mac        | Double-click `Start App (Mac).command`. If macOS blocks it, right-click the file and choose **Open** |
| Any system | In a terminal in the project folder: `npm ci`, then `npm run app`                                    |

The app opens at <http://localhost:3000>. Keep the window open while you use it; schedules only run while
the app is running. Press `Ctrl+C` or close the window to stop.

Two things are created on your computer:

- `.env` in the project folder, with random secrets
- `.workflowpilot-ai` in your home folder, with the database

Keep both together. The database cannot be opened without the `.env` it was created with. To start again
with an empty app, stop it and move both away.

## Your first workflow

1. Create an account. You get your own workspace.
2. Choose **New workflow**, then **Filter a list of orders**. This template contains made-up sample orders.
3. Press **Run**, then **Run workflow**. You see each step with its input and output.
4. Open **Notifications**. The last step has put its result there.

To build your own, choose **Empty canvas**. Click a step on the left to add it.
Connect steps by dragging from the circle on the right of one step to the circle on the left of the next.
You can also connect steps without a mouse, under **Connects to** in the step settings.

The status at the top of the canvas says **Ready to run**, or lists what is missing. **Save** stores a new
version. The switch next to it turns the trigger on; until then a workflow only runs when you press **Run**.
Earlier versions are under **More → Version history**.

## Triggers

**Manual start.** Runs when somebody presses Run. The input is any JSON and is available as `trigger.body`.

**Schedule.** Five cron fields and a time zone: minute, hour, day of month, month, day of week.

| Schedule       | Meaning                   |
| -------------- | ------------------------- |
| `0 9 * * 1-5`  | Monday to Friday at 09:00 |
| `*/15 * * * *` | Every 15 minutes          |
| `0 0 1 * *`    | First day of every month  |

If the app was not running at the planned time, the run starts once when it is back, not once per missed time.

**Webhook.** Another system calls a private address. Save the workflow, create the signing secret in the step
settings and turn the workflow on. The secret is shown once. Every request needs this header:

```
X-WorkflowPilot-Signature: t=<unix time in seconds>,v1=<HMAC-SHA256 of "<t>.<body>" as hex>
```

```js
import { createHmac } from 'node:crypto';

const url = 'https://your-app.example.com/api/webhooks/…';
const secret = process.env.WEBHOOK_SECRET;

const body = JSON.stringify({ company: 'Example Ltd', size: 120 });
const t = Math.floor(Date.now() / 1000);
const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');

const response = await fetch(url, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-workflowpilot-signature': `t=${t},v1=${v1}`,
    'idempotency-key': 'order-1001', // optional: the same key starts only one run
  },
  body,
});
console.log(response.status, await response.json()); // 202 { executionId, duplicate }
```

| Answer | Meaning                                                                        |
| ------ | ------------------------------------------------------------------------------ |
| 202    | Accepted. `duplicate: true` means that this delivery had already been accepted |
| 401    | Signature missing, wrong, or more than five minutes old                        |
| 404    | Unknown address, or the workflow is turned off                                 |
| 409    | A signed request was sent again with a different idempotency key               |
| 413    | The body is larger than 256 KB                                                 |
| 429    | Too many requests: 120 per minute for each workflow, or the queue is full      |
| 508    | Workflows have triggered each other more than five times in a row              |

If the sender cannot sign requests, turn the signature check off in the step settings. Then anybody who knows
the address can start the workflow.

## Using data from earlier steps

Write a reference in double braces, or pick one from **Insert data**:

```
{{trigger.body.customer.name}}
{{steps.http_1.body.items[0].price}}
```

`http_1` is the short name shown on the step. If the whole field is one reference, numbers, lists and objects
keep their type. A missing value stops the step with an explanation, unless you give a default:

| Format                                                           | Result                                                |
| ---------------------------------------------------------------- | ----------------------------------------------------- |
| `{{trigger.body.name \| default: "there"}}`                      | Replaces a missing or empty value                     |
| `{{trigger.body.code \| upper}}`, `lower`, `trim`                | Changes text                                          |
| `{{trigger.body.amount \| number}}`                              | Turns text into a number                              |
| `{{steps.http_1.body \| json}}`                                  | Writes the value as JSON text                         |
| `{{trigger.scheduledFor \| date: "date"}}`                       | Date only; without the argument, date and time in UTC |
| `{{trigger.body.tags \| join: ", "}}`, `length`, `first`, `last` | For lists                                             |

In **Filter list** rules, `{{item.…}}` is the entry
being checked.

## When a step fails

Each action has the setting **When this step fails**:

- **Stop the run as failed** (default): the run is marked as failed and later steps are skipped.
- **Carry on with the next step**: the next steps run; the run ends as "Finished with errors", never as a plain success.
- **Take the “On error” path**: a second connection for the error case, with `{{steps.http_1.error.message}}`.

**Extra attempts** repeat a step after temporary problems: connection errors, time-outs, and the answers 408, 429
and 5xx. The wait doubles each time, up to five minutes. Wrong addresses or rejected credentials are not retried.

An email is not sent again if the connection broke while it was being sent, because it may have arrived. The run
says so, and you can check. The same applies to a changing HTTP request if the worker crashed in the middle of it.

## Integrations

Under **Integrations** you store credentials once and choose them in steps. Values cannot be viewed later,
only replaced. **Test** checks the connection without sending an email or generating
text. An HTTP credential has no test, because only you know which address is safe to call.

| Integration               | What you need                                                                  |
| ------------------------- | ------------------------------------------------------------------------------ |
| SMTP                      | Host, port 465 or 587, usually user name and password, sender address          |
| Resend                    | API key and a sender on a domain you have verified with Resend                 |
| HTTP credential           | Bearer token, basic login or API key header, and the hosts that may receive it |
| OpenAI, Anthropic, Gemini | API key and exact model ID. The provider charges your account for use          |

HTTP requests can only reach public addresses. Addresses inside your own network are refused.

## The assistant

The assistant needs an AI integration, or one that the operator has set up. It drafts a workflow from a
description, suggests changes in the editor (**More → Ask the assistant**) and explains failed runs.

You always see the proposal first. It is checked like any other workflow, it is never saved, turned on or run by
itself, and it cannot choose your credentials. Your description, and for a failed run its redacted error details,
are sent to the AI provider.

## Teams and roles

| Role   | Can                                                                      |
| ------ | ------------------------------------------------------------------------ |
| Viewer | See workflows, runs, tasks and notifications                             |
| Editor | Also create, change, run and turn on workflows, and update tasks         |
| Admin  | Also manage integrations, members and invitations, and see the audit log |
| Owner  | Also manage owners and delete the workspace                              |

Invitations are links for one email address. The app does not send them; copy the link and send it yourself.

## Host it yourself

You need Docker and a reverse proxy with HTTPS, such as Caddy or nginx. Create `.env`:

```bash
ENCRYPTION_KEY=<output of: openssl rand -hex 32>
POSTGRES_PASSWORD=<output of: openssl rand -hex 16>
APP_URL=https://workflows.example.com
TRUSTED_PROXY_HOPS=1
```

```bash
docker compose up --build -d
```

The app listens on `127.0.0.1:3000`. Point the proxy there. `TRUSTED_PROXY_HOPS` is the number of proxies that
add to `X-Forwarded-For`; with one proxy in front it is `1`. It lets login limits work per visitor. If it is too
high, visitors can invent addresses, so leave it at `0` when you are not sure. All visitors then share the
per-address limits.

Without Docker: `npm ci`, `npm run build`, `npm run db:migrate`, then run `npm run start:web` and
`npm run start:worker` as two services with the variables from `.env.example` and `NODE_ENV=production`.

## Deploy to Render

### Paid setup: web server, worker and database

[`render.yaml`](render.yaml) creates three resources. In December 2026 Render listed $7 per month for each of
the two services and $6 for the database, about $20 in total. Check [render.com/pricing](https://render.com/pricing) first.

1. Sign in at [dashboard.render.com](https://dashboard.render.com) and connect your GitHub account.
2. Choose **New → Blueprint** and select the `workflowpilot-ai` repository.
3. Leave the Blueprint path as `render.yaml`, give it a name, check the three resources and prices, and choose
   **Deploy Blueprint**.
4. Wait until `workflowpilot-web` and `workflowpilot-worker` are live. Migrations run before each deployment.
5. Open the address of `workflowpilot-web`, followed by `/api/health`. It must show
   `{"status":"ok","database":"ok","worker":"ok"}`.
6. Open **Env Groups → workflowpilot-shared** and store a copy of `ENCRYPTION_KEY` in your password manager.
7. Create your account in the app. To keep others out, add `ALLOW_REGISTRATION=false` to the group.

Every push to `main` that passes the checks is deployed.

**Own domain:** add it to `workflowpilot-web`, then set `APP_URL=https://your-domain` in the group.

**AI for everybody:** add `ASSISTANT_PROVIDER`, `ASSISTANT_API_KEY` and `ASSISTANT_MODEL` to the group. All
editors can then use this key, so set a spending limit at the provider.

### Free demo with temporary data

One free service with a small database inside it. It needs no other account and no password. **All accounts and
workflows are deleted** when the service sleeps (after 15 minutes without visitors), restarts or is updated, so use
it only to show the app. In Render, choose **New → Blueprint**, select the repository, enter
`deploy/render-demo.yaml` as the Blueprint path and deploy. The limits of the next section apply as well.

### Free setup that keeps data

Web server and worker share one free Render service, and the database is a free one at [Neon](https://neon.com).

1. Create a Neon project in the region **AWS Europe (Frankfurt)**.
2. Choose **Connect**, turn **Connection pooling** off and copy the connection string. The host name must not contain
   `-pooler`, because migrations need a direct connection. The string contains the password, so keep it private.
3. In Render, choose **New → Blueprint**, select the repository and enter `deploy/render-free.yaml` as the Blueprint path.
4. Paste the connection string as `DATABASE_URL` and deploy.
5. Check `/api/health` as described above, and store a copy of `ENCRYPTION_KEY` from the **Environment** page of the service.

This is for trying the app, not for real use:

- The service sleeps after 15 minutes without visitors. Schedules do not run while it sleeps.
- SMTP is blocked. Use Resend for email.
- All free web services in a Render workspace share 750 hours per month. When they are used up, Render suspends
  these services until the next month.
- Neon's free plan limits storage and computing time. See [neon.com/pricing](https://neon.com/pricing).

## Operate it

**Health:** `GET /api/health` answers 503 if the database cannot be reached. `worker` is `offline` if no worker has
reported in the last seconds; the interface shows this too.

**Backups:** back up the database (for example with `pg_dump`) and `ENCRYPTION_KEY`, in separate places. Without the
key, stored credentials and unfinished runs cannot be read.

**Forgotten password:** run this on the server. It prints a temporary password and signs all sessions out.

```bash
npm run user:reset-password -- person@example.com                              # local installation
docker compose exec web node dist/reset-password.js person@example.com         # Docker
```

For the local app, start it once with your own `DATABASE_URL`, or use the password you saved: its built-in database
only runs while the app runs.

**Change the encryption key:** set the new key as `ENCRYPTION_KEY` and the old one as `ENCRYPTION_KEY_PREVIOUS`, and
restart. New values use the new key and old ones stay readable. Save each integration and create each webhook secret
again, wait until the retention time has passed, then remove the old key.

**Updates:** get the new version, back up, then `docker compose up --build -d`, or run `npm ci`, `npm run build` and
`npm run db:migrate`. The start files do this by themselves.

**Data that is deleted automatically:** finished runs after 30 days (`EXECUTION_RETENTION_DAYS`), notifications after
90 days, audit events after one year.

## Troubleshooting

| Problem                                       | What to do                                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| "Port 3000 is already in use"                 | Close the other program, or change `APP_URL` in `.env`, for example to `http://localhost:3001`          |
| Runs stay "Queued"                            | The worker is not running. Check its window or logs                                                     |
| "The local database rejected the password"    | `.env` was replaced. Restore the old one, or move `.workflowpilot-ai` away to start empty               |
| "This address is not allowed"                 | The request points to a private or local address, which is blocked                                      |
| Sign-in works, but you are signed out at once | Open the app at exactly the address in `APP_URL`                                                        |
| SMTP times out on a hosting service           | Many hosts block SMTP ports. Use Resend                                                                 |
| The webhook answers 401                       | Sign the exact bytes that you send, and check the clock of the sender                                   |
| The installation fails                        | Close other windows of the app and check the internet connection. Delete `node_modules` and start again |
