# Visita Backend API

Node.js/Fastify API with TypeScript, PostgreSQL, and Prisma. Implemented endpoints provide anonymous authentication, current-user retrieval, token refresh, logout, and API health. Interactive OpenAPI documentation is available in development.

Start with [PROJECT.md](PROJECT.md) for verified project facts, confirmed URLs, local service status, and operational references. Follow [AGENTS.md](AGENTS.md) for architecture rules and [AUTHENTICATION.md](AUTHENTICATION.md) for authentication contracts.

## Using the API

Read the illustrated [API usage guide](docs/api-usage.md) for requests, responses, token renewal, logout, and the current task extraction mock.

## Task extraction mock

[Task extraction](docs/task-extraction.md) documents `POST /v1/tasks/extract`, currently a protected mock endpoint. It validates text, time zone, and optional reference timestamp, then returns six fixed uppercase task types with `data.mock: true`. It does not extract from the message, call OpenAI, or save or execute tasks. Input limits and per-user rate limiting are enforced. The mock appears in generated OpenAPI documentation; real extraction remains planned and deployment has not been verified.

## Requirements

- Node.js and npm compatible with the locked dependencies. The repository does not pin a Node.js version; the runtime available on the hosting server must be confirmed before deployment.
- A running, reachable PostgreSQL database and a database role that can apply migrations and access the application tables. PostgreSQL must run separately from the API; starting Node.js does not start the database.
- Environment configuration described below. Never commit real credentials or copy local secrets to a public document.
- For production: HTTPS, a managed Node.js process with restart support, PostgreSQL connectivity, and a database backup/recovery plan.

An OpenAI API key is needed only when using the OpenAI helper. It is not required for the implemented authentication or health endpoints. File storage is not implemented. Docker, Redis, queues, and background workers are not required.

## Local setup

Run application commands from `api/`:

```bash
cd api
npm ci
# Copy the template only when no .env already exists.
test -f .env || cp .env.example .env
```

Edit `.env` before proceeding. The template contains placeholders, including example addresses and database credentials.

### PostgreSQL on macOS with Homebrew

For a new installation:

```bash
brew install postgresql@17
brew services start postgresql@17
/opt/homebrew/opt/postgresql@17/bin/pg_isready -h localhost -p 5432
```

The binary path above is for Apple Silicon Homebrew. Other installations may use a different prefix. Homebrew must be functional; resolve any Xcode license prompt locally before installation.

On a fresh local database cluster, create an application role and database once:

```bash
/opt/homebrew/opt/postgresql@17/bin/createuser --no-superuser --no-createdb --no-createrole postgres
/opt/homebrew/opt/postgresql@17/bin/createdb --owner=postgres visita
```

Skip creation if the role/database already exists. Set `DATABASE_URL` to the actual connection details. The verified local setup is recorded in [PROJECT.md](PROJECT.md#verified-local-database-setup). Homebrew's local trust authentication is a development setting; production needs its own authenticated database connection.

### Environment configuration

Use [api/.env.example](api/.env.example) as the template and [api/src/config/env.ts](api/src/config/env.ts) as the validation reference.

| Variables | Requirement |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection URL for the intended environment, including provider-required connection options. |
| `AUTH_ISSUER`, `AUTH_AUDIENCE` | Explicit issuer URL and audience used when issuing and verifying tokens. Example domains are placeholders. |
| `AUTH_ACCESS_TOKEN_TTL_SECONDS`, `AUTH_REFRESH_TOKEN_TTL_SECONDS` | Positive token lifetimes in seconds. Template values are 900 and 2592000. |
| `AUTH_JWT_ALGORITHM` | Currently only `HS256` is implemented. |
| `JWT_SECRET`, `AUTH_REFRESH_TOKEN_PEPPER` | Separate cryptographically random secrets; at least 32 characters are required outside development. |
| `NODE_ENV` | Use `development` locally and `production` on the hosting server. When unset it defaults to `production`, so development relaxations are never enabled by accident. |
| `HOST`, `PORT`, `LOG_LEVEL` | Defaults are `127.0.0.1`, `3000`, and `info`; align the production listener with the hosting configuration. |
| `LOG_HTTP_BODIES` | Optional, defaults to `false`. `true` logs sanitized request and response bodies for local debugging. Only allowed with `NODE_ENV=development`; the API refuses to start if it is set anywhere else. See [Inspect requests locally](#inspect-requests-locally). |
| `WEB_CORS_ORIGINS` | Comma-separated permitted browser origins; required outside development. |
| `TRUST_PROXY` | Optional. `false` (default), `true`, or a comma-separated list of trusted proxy addresses/CIDRs (for example `loopback`). Set it when the API runs behind a reverse proxy so rate limits use the real client IP. Never set it to `true` if clients can reach the app directly. |
| `OPENAPI_ENABLED` | Defaults to true in development and false elsewhere. |
| `OPENAPI_BASIC_AUTH_USERNAME`, `OPENAPI_BASIC_AUTH_PASSWORD` | Required when documentation is enabled outside development; production password must be at least 32 characters. |
| `OPENAI_API_KEY` | Only required when the OpenAI helper is used. |

Generate each secret independently, for example with `openssl rand -base64 48`. Store values in local `.env` or the hosting environment configuration.

### Migrate and start

With PostgreSQL running and `.env` configured:

```bash
npm run prisma:deploy
npm run dev
```

`prisma:deploy` applies existing migrations. Use `prisma:migrate` only when intentionally developing schema changes. `npm run dev` generates the Prisma client and starts the watched API process.

- Base URL: <http://127.0.0.1:3000>
- Interactive docs: <http://127.0.0.1:3000/docs>
- OpenAPI schema: <http://127.0.0.1:3000/openapi.json>
- Health: <http://127.0.0.1:3000/health>

The API does not define a root page.

### Inspect requests locally

By default each request is logged as one line with its method, URL, status code and response time, without headers or bodies. To also see request and response bodies while developing, set this in `api/.env` and restart `npm run dev`:

```bash
LOG_HTTP_BODIES=true
```

Each request then adds two log lines, `HTTP request body.` and `HTTP response body.`, carrying the method, URL, headers, status code and body. The logged copy is sanitized; the client still receives the real response:

- Fields that carry secrets are replaced with `[redacted]`, matched by name in any letter case or separator style: anything containing `password`, `secret`, `token`, `authorization`, `cookie`, `apiKey`, `pepper`, `credential`, `jwt` or `signature`, plus personal fields such as `email`, `phone`, `name`, `address`, `cpf` and `code`. This covers access and refresh tokens and the `authorization`, `cookie` and `set-cookie` headers.
- Inside free text, such as the task extraction `message`, JWTs, bearer credentials, email addresses, phone numbers, CPF/CNPJ, card-like numbers and long opaque strings are masked as `[jwt]`, `[email]`, `[phone]` and so on.
- Each body is capped at 4 KB of serialized text, nesting at 8 levels and arrays at 50 items. Binary and streamed payloads are summarized by content type and size, never printed. `/docs` and `/openapi.json` are not logged.

Masking is best effort, so treat these logs as sensitive: keep them on your machine and do not paste them into tickets or chats. The setting is refused outside `NODE_ENV=development`, so it cannot be enabled on the hosting server by accident.

## Verify a working installation

A successful `/health` response confirms only the HTTP process: it returns static JSON and does not query PostgreSQL or OpenAI. Verify authentication after every initial setup or deployment as well.

Using the local docs or an HTTP client:

1. Call `GET /health`; expect `200` and `{"status":"ok"}`.
2. Call `POST /v1/auth/anonymous` with a freshly generated random UUID, `platform` (`web`, `android`, or `ios`), and an `appVersion` string. Expect `201`, an anonymous user, and access/refresh tokens.
3. Call `GET /v1/auth/me` with `Authorization: Bearer <accessToken>`. Expect `200` and the same user ID.
4. Call `POST /v1/auth/refresh` with `{"refreshToken":"<refreshToken>"}`. Expect `200` and new tokens; replace the old tokens.
5. Call `POST /v1/auth/logout` using the new access token. Expect `204`.
6. Try refreshing with the latest refresh token after logout. Expect `401 SESSION_REVOKED`.

Keep tokens private. This flow creates a real anonymous test user; logout revokes its session but does not delete the user. See [AUTHENTICATION.md](AUTHENTICATION.md#4-api-endpoints) for full request/response contracts.

Run automated checks from `api/`:

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

Authentication route tests use an in-memory repository. Passing tests does not verify the configured PostgreSQL connection; the live flow above does.

## Deploy to the web server

Follow [api/DEPLOY_A2.md](api/DEPLOY_A2.md) for A2/cPanel setup, upload, environment configuration, build, migration, and restart instructions. Confirm hosting details against [PROJECT.md](PROJECT.md#site-addresses-and-hosting); paths and domains marked as examples are not deployment facts.

Before deployment, obtain the currently unconfirmed details:

- Supported Node.js runtime and Node.js application management availability.
- Application root and the host's startup/port configuration.
- SSH host, port, and access details.
- PostgreSQL host, database, credentials, and required TLS/network settings. Confirm that PostgreSQL is available on the hosting plan or use a reachable PostgreSQL provider.

The local Homebrew database is not the production database. Configure production separately, use HTTPS, set allowed origins, and keep documentation disabled unless deliberately enabled with authentication. Back up existing production data before applying schema changes.

The deployment sequence is: upload the API, enter the hosting Node.js environment, install build dependencies with `npm ci --include=dev`, run `npm run build`, apply migrations with `npm run prisma:deploy`, optionally prune development dependencies, and restart the managed application using `dist/server.js`. `npm start` runs that compiled entry point directly; use cPanel's process management for the hosted service.

Verify the confirmed production health URL from PROJECT.md and repeat the authentication flow against the production base URL. Production docs returning `404` is expected when disabled. Do not use `npm run dev` as the production process.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Anonymous creation or refresh returns `500`; database check shows `ECONNREFUSED` | Start PostgreSQL and verify the host/port in `DATABASE_URL`. Locally, use `brew services start postgresql@17` and `pg_isready`. |
| Database is reachable but authentication still fails | Verify credentials, database existence, permissions, and applied migrations. |
| `/health` works but authentication fails | Health does not check the database; run the full authentication verification. |
| Startup reports a missing environment variable | Configure the required value in the API process's environment or `api/.env`. |
| Browser request fails due to CORS | Configure the exact permitted origin in `WEB_CORS_ORIGINS` and restart. |
| `/docs` returns `404` in production | Expected when documentation is disabled. |
| cPanel serves a default page or HTML `404` | Verify application URL mapping, application root, compiled startup file, and managed process status. |

Unexpected server errors currently return a generic `INTERNAL_ERROR`, and the error handler logs the failure category without the underlying database exception. Diagnose connectivity separately; do not expose secrets or token values while troubleshooting.
