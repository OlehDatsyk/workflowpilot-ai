# Project review

**Audit date:** 29 December 2026, version 1.0.0, before the first release.

**Method:** the author of the code, an AI coding assistant (Claude), reviewed the implementation, wrote failing
cases, fixed them and ran everything again. This is **not** an independent external audit or a penetration test.

## Architecture

The web server validates requests and writes to PostgreSQL. A separate worker takes runs from the same database and
calls external services. The choices that matter most:

| Decision                                                      | Benefit                                                         | Cost                                                              |
| ------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------- |
| PostgreSQL as the queue                                       | A run and its job cannot disagree; one service less to operate  | Claims are serialised; not meant for thousands of runs per second |
| State saved after every step, leases with a unique lock token | Runs survive crashes; a worker that lost its lease cannot write | Several small writes for each step                                |
| Interrupted emails and changing requests are not repeated     | No silent duplicates                                            | Somebody has to check an "outcome unknown" step                   |
| Steps run one after another                                   | Simple, predictable state                                       | Independent branches do not run at the same time                  |
| One validation module for browser and server                  | The editor and the API cannot disagree                          | None worth noting                                                 |

## Findings

All findings below are fixed. "Test" says how the fix is protected.

### Security

| Severity | Finding                                                                                                                                                                                | Fix                                                                                                                              | Test                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| High     | Patterns that remove secrets from text, and the recipient check, became extremely slow on crafted input. One webhook could block a process (`security/redact.ts`, `engine/actions.ts`) | Bounded pattern lengths; length check before the pattern                                                                         | `security.test.ts`; the recipient check has no test of its own |
| High     | Repeating a large value in a step could exhaust the memory of the worker (`lib/workflow/template.ts`)                                                                                  | At most 2 MB of inserted data for each step                                                                                      | `template.test.ts`                                             |
| High     | A list filter with large values blocked the worker: other runs, time limits and cancellation stopped responding (`engine/actions.ts`)                                                  | The filter gives way regularly and obeys time limits and cancellation                                                            | `engine.test.ts`                                               |
| Medium   | A captured webhook request could be replayed for five minutes with a different `Idempotency-Key`, which the signature does not cover (`routes/webhooks.ts`)                            | Each signature starts at most one run                                                                                            | `workflows.test.ts`                                            |
| Medium   | Ten wrong passwords from anywhere locked an account out of sign-in (`routes/auth.ts`)                                                                                                  | The tight limit now counts per address and account, with a wider one per account. Needs `TRUSTED_PROXY_HOPS` to be set correctly | Guessing limit: `auth.test.ts`                                 |
| Moderate | Four advisories in an old `esbuild` used by a development tool                                                                                                                         | Forced to the current version                                                                                                    | `npm audit` in CI                                              |

### Execution engine

| Severity | Finding                                                                                                          | Fix                                                              | Test                 |
| -------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------- |
| High     | An email was retried after the connection broke during sending, so it could arrive twice (`connectors/email.ts`) | Such a failure counts as "possibly delivered" and is not retried | `connectors.test.ts` |
| Low      | A credential refused for a host was reported as a general network error                                          | The real reason is shown                                         | `engine.test.ts`     |
| Low      | Notifications and audit events were never deleted                                                                | Kept for 90 days and one year                                    | None                 |

### Function and usability

| Severity | Finding                                                                                                | Fix                                                           | Test                   |
| -------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- | ---------------------- |
| High     | The canvas had no height on phones                                                                     | Fixed height on small screens                                 | Browser test           |
| Medium   | Runs that started in the same millisecond could be missing between two pages of the history            | Pages continue from time and ID; timestamps use milliseconds  | `workflows.test.ts`    |
| Medium   | After a save and a quick reload, the editor offered the changes that had just been saved               | The draft is removed as soon as the save succeeds             | Browser test           |
| Medium   | Killing the local app left database and worker processes behind, which then blocked a new installation | No separate I/O processes; the worker stops with the launcher | Checked by hand        |
| Medium   | The start file could start an outdated build after an update                                           | Compares the build with the source files                      | Checked by hand        |
| Low      | Daily analytics depended on the time zone of the database                                              | Days are always UTC                                           | None of its own        |
| Low      | A failed migration showed a long technical message and left the database running                       | Short message and clean stop                                  | None                   |
| Low      | Invalid list markup on the overview page; new steps could push earlier ones out of view                | Corrected                                                     | axe; none for the view |

## Performance

Measured on the development computer (Windows 11, local PostgreSQL 18, one worker). These are rough values, not a
load test, and hosted plans with little CPU will be slower.

| Measurement                                             | Result                          |
| ------------------------------------------------------- | ------------------------------- |
| 200 runs of three steps, one workspace, default limits  | 2.8 s, about 70 runs per second |
| Run history with 100,000 runs, first or later page      | 4 ms (median of 20)             |
| Workflow list, workflow, run details                    | 3 to 4 ms                       |
| Analytics over 7 and 30 days, 100,000 runs in the table | 49 ms and 211 ms                |

Analytics is the first thing to improve for much larger histories, for example with daily totals.

## Test results

Run on 29 December 2026 on Windows 11 with Node.js 24.20.0.

| Check                                 | Result                                                                                                                                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ESLint, no warnings allowed           | Passed                                                                                                                                                                                                                   |
| Prettier                              | Passed                                                                                                                                                                                                                   |
| TypeScript                            | Passed                                                                                                                                                                                                                   |
| Unit and integration tests            | 95 passed, 0 failed                                                                                                                                                                                                      |
| Browser tests on the production build | 6 passed, 0 failed. Includes accessibility rules (WCAG A and AA, light and dark) and phones                                                                                                                              |
| Production build                      | Passed                                                                                                                                                                                                                   |
| `npm audit`                           | 0 known vulnerabilities                                                                                                                                                                                                  |
| `Start App.bat`                       | Fresh installation, start, forced stop and restart checked                                                                                                                                                               |
| Upgrade of an existing database       | Second migration applied to a database with data; the data was kept                                                                                                                                                      |
| Container                             | Image, migrations, web server and worker start and report healthy in the `docker` job on GitHub (Docker did not start on the development computer)                                                                       |
| GitHub Actions on Ubuntu              | All four jobs passed: checks, tests, browser tests, container                                                                                                                                                            |
| Render Blueprints                     | All three files are valid against Render's published schema. The free demo was deployed on 2026-12-29 and checked live: health, sign-up, a workflow run and sign-in. The paid and the Neon setups have not been deployed |

The integration tests use a real PostgreSQL and real local HTTP and SMTP servers. AI providers and Resend are
replaced by stand-ins, so no paid service was called.

## Remaining risks

1. **Real providers:** OpenAI, Anthropic, Gemini and Resend have not been called. Use the **Test** button with your
   own key before relying on them.
2. **Client addresses on Render:** the number of proxies there is not documented, so `TRUSTED_PROXY_HOPS` stays 0.
   Visitors share the per-address limits, and somebody who knows an email address can pause its sign-in for 15 minutes.
3. **No email verification, two-factor authentication or self-service password reset.**
4. **`Start App (Mac).command`** has only had a syntax check; no Mac was available.
5. **Load:** there has been no long test under load, and none with several workers on separate machines.
6. **External review:** there has been none.
7. **Dependencies:** `embedded-postgres` is a beta version. It is only used by the local start and the tests.
   ESLint 9 and TypeScript 6.0 stay until the Next.js rules support newer versions.

Known product limits are listed in the [README](README.md#known-limits).
