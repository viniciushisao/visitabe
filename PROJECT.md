# Visita Backend Project Context

Last reviewed against repository files: October 6, 2026.

## What this project is

This is the Visita backend project (`visitabe`). Its main goal is to provide a documented API based on this repository's specifications, using Node.js/Fastify, TypeScript, and PostgreSQL through Prisma. Deliver API features quickly while keeping the implementation simple and maintainable.

The backend is an independently scoped product. Its purpose, roadmap, and requirements come from this repository's API documentation and explicit backend decisions. Keep other projects' context and implementation details in their own repositories; describe consumers here only through the API contract.

Anonymous registration accepts lowercase `platform` values `web`, `android`, and `ios`; see [the authentication contract](./AUTHENTICATION.md). All other endpoints use the same contracts across these platforms; platform is supplied only during registration. Apply the platform enum migration before deploying this update.

The backend currently includes anonymous authentication, session management, a health endpoint, a protected task extraction mock, and configurable OpenAPI documentation. An OpenAI client helper exists; file storage is part of the architecture described in AGENTS.md, but no storage implementation is present here.

- [Task extraction](./docs/task-extraction.md): `POST /v1/tasks/extract` validates input and returns six fixed sample candidates marked `mock: true`. Authentication, input limits, per-user rate limiting, and OpenAPI are implemented. Real extraction, OpenAI calls, and task persistence are not implemented; deployment is unverified.
- API scope: implement and maintain the documented endpoints, authentication/session behavior, persistence, and API documentation. Distinguish implemented capabilities from planned integrations.
- API consumers interact through documented HTTP contracts; consumer implementation is outside this repository's scope.
- Architecture and implementation rules: [AGENTS.md](./AGENTS.md).

## Site addresses and hosting

| Item | Confirmed value or status |
| --- | --- |
| Current site/API URL (confirmed by owner) | [https://api.vsuzuki.com/](https://api.vsuzuki.com/) |
| Production API base URL | `https://api.vsuzuki.com` (no `/api` prefix) |
| Production API health endpoint | [https://api.vsuzuki.com/health](https://api.vsuzuki.com/health) |
| Staging API URL | **TBD** |
| Hosting | A2 Hosting, managed through cPanel (confirmed by owner) |
| cPanel login | [https://mi3-cl9-its2.a2hosting.com:2083/](https://mi3-cl9-its2.a2hosting.com:2083/) |
| cPanel account | `vsuzukic` |
| Hosting account primary domain | `vsuzuki.com` |
| Hosting account home directory | `/home/vsuzukic` |
| Shared hosting IP | `66.198.240.48` (shown in the supplied cPanel screenshot) |
| Local API default | `http://127.0.0.1:3000` when running with default host/port |
| Local API documentation | `http://127.0.0.1:3000/docs` when OpenAPI is enabled |

Hosting details were confirmed by the owner and the supplied cPanel screenshot on September 26, 2026. Use the cPanel login above to manage this backend's hosting. Session-specific cPanel paths and login query parameters must not be saved in documentation.

The configured Node.js application root, runtime version, SSH connection details, and PostgreSQL host remain **TBD**. The account home directory is not the confirmed application root. Hosting confirmation does not establish that the API process is healthy; check `/health` separately.

`https://api.visita.app` and `https://app.visita.app` appear in configuration examples or design documents. They are **not confirmed live addresses**. Addresses containing `your-domain.com`, `YOUR_DOMAIN_OR_SERVER`, or `.test` are placeholders/test values. CORS examples are configuration placeholders, not confirmed deployment addresses.

When asked to check whether the site is online, check `https://api.vsuzuki.com/health` first. This is the site/API address confirmed by the owner; do not ask for it again. Do not infer a deployment from example domains or an authentication issuer.

## Availability checks

- API: request `GET https://api.vsuzuki.com/health`. Expected result: HTTP `200` with `{"status":"ok"}`. The endpoint has no trailing period.
- Production API check: `curl --fail --show-error --max-time 20 https://api.vsuzuki.com/health`.
- API root: `https://api.vsuzuki.com/`. The repository does not define a root page, so use `/health` to assess API availability.
- Local API check: `curl --fail --show-error http://127.0.0.1:3000/health`.

The health handler returns a static response. It confirms that the API responds, but does not check PostgreSQL or OpenAI. Report which service was checked and when; do not treat a successful API health check as proof that all API dependencies and endpoints work.

`/docs` and `/openapi.json` are available when OpenAPI is enabled. Documentation is disabled by default outside development, so a production `/docs` response of `404` can be expected.

The corresponding production documentation URLs are `https://api.vsuzuki.com/docs` and `https://api.vsuzuki.com/openapi.json`; their availability depends on deployment configuration.

Last live health check (September 26, 2026): HTTPS responded with HTTP `404` and an HTML “Not Found” page instead of the expected JSON. The host was reachable, but API health was not confirmed. Recheck when asked for current status; this observation is not a permanent availability guarantee. See the deployment guide for application URL/startup configuration checks.

## Repository layout

| Path | Purpose |
| --- | --- |
| `api/src/server.ts` | Environment loading and server startup |
| `api/src/app.ts` | Fastify app setup and health route |
| `api/src/auth/` | Authentication/session implementation and tests |
| `api/src/plugins/` | Authentication and OpenAPI plugins |
| `api/src/config/env.ts` | Runtime configuration validation and defaults |
| `api/src/lib/` | Prisma and OpenAI client helpers |
| `api/prisma/schema.prisma` | PostgreSQL data model |
| `api/prisma/migrations/` | Database migrations |
| `api/.env.example` | Configuration template with placeholder values |
| `api/package.json` | Dependencies and development commands |

## Local development

Prerequisites: Node.js/npm and a reachable PostgreSQL database. The repository does not pin an exact Node.js version; the deployment guide requests an available LTS version.

Run commands from `api/`:

1. Install dependencies with `npm ci`.
2. For a new setup, copy `.env.example` to `.env`; preserve any existing `.env`. Set the database connection and replace placeholder configuration/secrets for your local environment.
3. Apply existing migrations to the intended local database with `npm run prisma:deploy`.
4. Start the development server with `npm run dev`.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Generate Prisma client and start the watched development server |
| `npm test` | Run Vitest tests |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Generate Prisma client and check TypeScript |
| `npm run format:check` | Check formatting |
| `npm run build` | Generate Prisma client and compile to `dist/` |
| `npm start` | Run the compiled server |
| `npm run prisma:migrate` | Create/apply migrations during local schema development |
| `npm run prisma:deploy` | Apply existing migrations to the configured database |

### Verified local database setup

On October 5, 2026, PostgreSQL 17 was installed locally through Homebrew and started with `brew services start postgresql@17` (restarts at login). The local API uses database `visita` at `localhost:5432`; the `postgres` application role owns this database and has no superuser, role-creation, or database-creation privileges. The existing migration was applied successfully. Homebrew initialized local connections with trust authentication.

Live local checks passed: anonymous session creation (`201`), current-user retrieval (`200`, matching user ID), refresh (`200`), logout (`204`), and rejection of refresh after logout (`401 SESSION_REVOKED`).

## Configuration

Use [api/.env.example](./api/.env.example) as the template and [api/src/config/env.ts](./api/src/config/env.ts) for runtime validation. Store secret values in environment configuration, never in this document.

- Required at server startup: `DATABASE_URL`, `AUTH_ISSUER`, `AUTH_AUDIENCE`, `AUTH_ACCESS_TOKEN_TTL_SECONDS`, `AUTH_REFRESH_TOKEN_TTL_SECONDS`, `AUTH_JWT_ALGORITHM`, `AUTH_REFRESH_TOKEN_PEPPER`, and `JWT_SECRET`.
- Runtime settings with defaults: `NODE_ENV` (defaults to `production` when unset), `HOST`, `PORT`, `LOG_LEVEL`, `TRUST_PROXY` (defaults to `false`), and `LOG_HTTP_BODIES` (defaults to `false`; development only, see the README's [Inspect requests locally](./README.md#inspect-requests-locally)).
- `WEB_CORS_ORIGINS`: comma-separated allowed browser origins; required outside development.
- `OPENAPI_ENABLED`: defaults to enabled in development and disabled elsewhere. When enabled outside development, `OPENAPI_BASIC_AUTH_USERNAME` and `OPENAPI_BASIC_AUTH_PASSWORD` are required.
- `OPENAI_API_KEY`: required when the OpenAI client helper is used; it is not required by the health handler.

For authentication rules and configuration requirements, consult [AUTHENTICATION.md](./AUTHENTICATION.md) before making authentication changes.

## Deployment and further documentation

- [API usage guide](./docs/api-usage.md): illustrated request/response walkthrough for session creation, protected calls, task extraction, token renewal, and logout.

- [README.md](./README.md): installation requirements, local setup, environment configuration, deployment prerequisites, and live authentication verification.
- [A2/cPanel deployment guide](./api/DEPLOY_A2.md): hosting prerequisites, upload, configuration, build, migrations, restart, and verification. Confirmed hosting/account details are recorded above; SSH connection details and the configured application root still require confirmation. Do not assume the public API domain or cPanel hostname is also the SSH host.
- [Authentication specification](./AUTHENTICATION.md): required authentication design and security rules.
- [Authentication implementation plan](./AUTHENTICATION_IMPLEMENTATION.md): implementation details and checklist; verify completion against current code.
- [OpenAPI/Swagger plan](./OPENAPI_SWAGGER_PLAN.md): design context; verify current behavior against the implementation.
- [Task extraction API](./docs/task-extraction.md): current mock behavior and proposed real extraction contract.

Update this document when URLs, hosting, commands, or project scope are confirmed or changed. Keep unknown facts marked **TBD**, and keep detailed procedures in their linked documents.
