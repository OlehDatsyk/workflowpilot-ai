# Security

## Report a problem

Please report security problems privately, through
[a private advisory on GitHub](https://github.com/OlehDatsyk/workflowpilot-ai/security/advisories/new), not in a
public issue. Describe the steps and the effect. This is a small project without a bug bounty; reports are answered
as soon as possible. Fixes go to the latest version on `main`.

## Measures

| Area                | What is in place                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Passwords           | scrypt (N=65536, r=8, p=2) with a random salt. Same answer and similar time for unknown accounts                                                                               |
| Sessions            | Random 256-bit token in a `__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax` cookie; only its hash is stored. A password change signs all other devices out                       |
| Access              | Every workspace request checks membership and role on the server. Foreign IDs answer "not found". Composite foreign keys enforce the same rule in the database                 |
| Cross-site requests | Changing requests need a matching `Origin` and a JSON content type                                                                                                             |
| Browser             | Content Security Policy with a nonce for each request, no framing, no third-party scripts, fonts or trackers                                                                   |
| Stored credentials  | AES-256-GCM, bound to their record and purpose. Never returned by the API. A new destination needs the secret to be entered again                                              |
| Outgoing requests   | Only public addresses. Every address a name resolves to is checked, the connection goes to the checked address, and each redirect is checked again. Time and size limits apply |
| Credential use      | HTTP credentials are only sent to the hosts listed for them. Credentials typed into headers are refused                                                                        |
| Webhooks            | HMAC-SHA256 over time and body, five-minute window, each signature works once, size and rate limits, loop protection                                                           |
| Workflow data       | No code execution. Inserted data is never read as a template again                                                                                                             |
| Logs and history    | Known secrets, sensitive fields and token-like text are removed before they are stored or shown. Raw data needed to continue a run is encrypted                                |
| AI                  | Data is marked as data in prompts. Proposals must match a strict schema, cannot contain credentials or switch off webhook signatures, and are never saved without approval     |
| Abuse               | Rate limits for sign-in, registration, API, webhooks and AI; limits for queue, concurrency, run time and sizes                                                                 |

## Known limits

- Two-factor authentication, email verification and self-service password reset do not exist.
- Registration reveals whether an email address already has an account. Set `ALLOW_REGISTRATION=false` for private use.
- With `TRUSTED_PROXY_HOPS=0`, all visitors share the per-address limits, so ten wrong passwords in 15 minutes
  pause sign-in for that account. Behind a proxy, set the correct number.
- Redaction finds known patterns and stored credentials. It cannot recognise every secret in the data of other systems.
- Somebody with both the database and `ENCRYPTION_KEY` can read all stored credentials.
- Editors can send workspace data to any public address with an HTTP step. Give the role only to people you trust.
- There has been no external penetration test. See [PROJECT_REVIEW.md](PROJECT_REVIEW.md).

## For operators

Use HTTPS, keep `ENCRYPTION_KEY` out of the repository and back it up separately from the database, do not expose
PostgreSQL to the internet, and install updates. `.env` is ignored by Git; `.env.example` contains placeholders only.
