# Visita API — Anonymous Authentication Guide

> Status: Initial architecture  
> Audience: Backend developers, Codex, and code reviewers
> Last updated: October 2026

## 1. Purpose

The API supports anonymous account creation without requiring a login identity in the initial release.

The API still needs to:

- identify each client instance;
- protect private API endpoints;
- apply usage limits per user;
- prevent direct unauthenticated access to OpenAI-backed endpoints;
- preserve a user's data;
- support Google, Apple, email, or another login method later.

The initial solution is **anonymous authentication with access and refresh tokens**.

Anonymous does not mean unauthenticated. It means the user has an internal account without a login identity such as an email address.

---

## 2. Core Principles

1. Keep the initial flow simple.
2. Create a real internal user for every anonymous account.
3. Use short-lived access tokens for API calls.
4. Use revocable, rotating refresh tokens to maintain the session.
5. Return tokens only through the documented authentication responses over secure transport.
6. Store only a hash of each refresh token in the database.
7. Keep authentication identities separate from the user record.
8. Never use a hardware identifier, advertising identifier, phone number, or IP address as the user's identity.
9. Never place secrets, personal data, or authorization decisions inside a JWT.
10. Require HTTPS in every non-local environment.

---

## 3. Initial Authentication Flow

```text
Initial anonymous session request
      │
      ▼
POST /v1/auth/anonymous
      │
      ▼
Backend creates:
- User
- Anonymous session
      │
      ▼
Backend returns:
- Short-lived access token
- Long-lived refresh token
      │
      ▼
Subsequent protected requests include the access token
```

The user does not enter a name, email, password, or verification code.

---

## 4. API Endpoints

### 4.1 Create an anonymous account

```http
POST /v1/auth/anonymous
```

This endpoint creates a new anonymous user and the user's first session.

It should be called only when the caller does not have an existing refresh token.

#### Request

```json
{
  "clientInstanceId": "550e8400-e29b-41d4-a716-446655440000",
  "platform": "web",
  "appVersion": "1.0.0"
}
```

#### Fields

| Field | Required | Description |
|---|---:|---|
| `clientInstanceId` | Yes | Random UUID string supplied by the caller; use UUID v4. An arbitrary unique string is not accepted. It is metadata, not a credential. |
| `platform` | Yes | `web`, `android`, or `ios` (lowercase). |
| `appVersion` | Yes | Caller-supplied application version metadata. |

Supply a hyphenated UUID in `8-4-4-4-12` hexadecimal format, such as `550e8400-e29b-41d4-a716-446655440000`. Generate your own random UUID v4 (for example, with `crypto.randomUUID()`). The current validator accepts UUID versions 1–5 with uppercase or lowercase hexadecimal digits; UUID v4 is recommended for this random identifier. Arbitrary strings such as `device-123`, UUIDs without hyphens, and UUID v7 are rejected with HTTP `400 INVALID_REQUEST` and the message `clientInstanceId must be a UUID.`

The `clientInstanceId` must not be a device hardware identifier. It can help with diagnostics and abuse controls, but possession of it must never grant access to an account. Reusing it in another registration creates a new user; it does not restore an existing account.

#### Success response

Status:

```http
201 Created
```

Body:

```json
{
  "data": {
    "user": {
      "id": "usr_01JXYZ...",
      "status": "anonymous"
    },
    "tokens": {
      "accessToken": "<access-token>",
      "accessTokenExpiresIn": 900,
      "refreshToken": "<refresh-token>",
      "refreshTokenExpiresIn": 2592000
    }
  }
}
```

Recommended initial lifetimes:

- Access token: 15 minutes
- Refresh token: 30 days

These values must be configurable through environment variables.

#### Errors

- `400 INVALID_REQUEST`
- `429 RATE_LIMIT_EXCEEDED`
- `500 INTERNAL_ERROR`

This public endpoint must have strict rate limiting.

---

### 4.2 Refresh a session

```http
POST /v1/auth/refresh
```

The caller uses this endpoint when the access token expires or is close to expiring.

#### Request

```json
{
  "refreshToken": "<refresh-token>"
}
```

#### Success response

```json
{
  "data": {
    "accessToken": "<new-access-token>",
    "accessTokenExpiresIn": 900,
    "refreshToken": "<new-refresh-token>",
    "refreshTokenExpiresIn": 2592000
  }
}
```

#### Required behavior

Refresh-token rotation is mandatory:

1. Validate the submitted refresh token.
2. Find its session using the token hash.
3. Reject it if it is expired, revoked, or already used.
4. Revoke the submitted refresh token.
5. Create a new refresh token.
6. Return a new access token and refresh token.
7. Perform the database update atomically.

A refresh token must be usable only once.

If a previously rotated token is reused, revoke the entire session family. Reuse can indicate token theft.

#### Errors

- `401 INVALID_REFRESH_TOKEN`
- `401 REFRESH_TOKEN_EXPIRED`
- `401 SESSION_REVOKED`
- `429 RATE_LIMIT_EXCEEDED`

Do not reveal whether a particular user or session exists.

---

### 4.3 Read the current user

```http
GET /v1/auth/me
Authorization: Bearer <access-token>
```

#### Success response

```json
{
  "data": {
    "id": "usr_01JXYZ...",
    "status": "anonymous",
    "createdAt": "2026-08-01T20:00:00.000Z",
    "identityProviders": []
  }
}
```

After a login identity is linked in the future:

```json
{
  "data": {
    "id": "usr_01JXYZ...",
    "status": "registered",
    "createdAt": "2026-08-01T20:00:00.000Z",
    "identityProviders": ["google"]
  }
}
```

Do not expose internal session data, token hashes, provider subject identifiers, or secrets.

---

### 4.4 Log out the current session

```http
POST /v1/auth/logout
Authorization: Bearer <access-token>
```

#### Request

No body is required.

#### Success response

```http
204 No Content
```

#### Required behavior

- Revoke the session associated with the token.
- Reject future refresh attempts for that session.
- The response must not expose revoked session credentials.
- The access token may remain technically valid until it expires, so its lifetime must remain short.

This endpoint logs out only the current session.

---

### 4.5 Log out all sessions — future-ready

```http
POST /v1/auth/logout-all
Authorization: Bearer <access-token>
```

This endpoint is optional for the first release, but the database model should support it.

It revokes every active session belonging to the current user.

---

## 5. Protected Requests

Every protected endpoint must require:

```http
Authorization: Bearer <access-token>
```

Example:

```http
POST /v1/actions/generate
Authorization: Bearer eyJ...
Content-Type: application/json
```

The authentication middleware must:

1. Read the bearer token.
2. Verify its signature.
3. Verify the expected algorithm.
4. Verify `iss`, `aud`, and `exp`.
5. Read the user ID from `sub`.
6. Reject invalid or expired tokens.
7. Attach a minimal authenticated-user object to the request.

Example:

```ts
type AuthenticatedUser = {
  userId: string;
  sessionId: string;
};
```

Business routes must use `request.user.userId`. They must never trust a user ID supplied in the request body.

---

## 6. Access Token

Use a signed JWT as the access token.

### Recommended claims

```json
{
  "iss": "https://api.visita.app",
  "aud": "visita-web",
  "sub": "usr_01JXYZ...",
  "sid": "ses_01JXYZ...",
  "iat": 1785628800,
  "exp": 1785629700
}
```

| Claim | Purpose |
|---|---|
| `iss` | Identifies the Visita API as the issuer. |
| `aud` | Restricts the token to the intended Visita client/API. |
| `sub` | Internal user ID. |
| `sid` | Internal session ID. |
| `iat` | Token issue time. |
| `exp` | Token expiration time. |

### Do not include

- email;
- name;
- phone number;
- client instance ID;
- subscription entitlements that can change;
- API keys;
- OpenAI data;
- refresh tokens;
- database records.

The JWT is signed, not encrypted. Its payload must not be treated as secret.

### Signing

Prefer an asymmetric signing algorithm such as `EdDSA` or `RS256` when the deployment platform supports simple key management.

For an initial single-service deployment, `HS256` is acceptable only when:

- the secret is generated securely;
- it has high entropy;
- it is stored in a secret manager or protected environment variable;
- the algorithm is explicitly configured and verified;
- the secret is never committed to Git.

Do not allow the JWT library to accept arbitrary algorithms.

---

## 7. Refresh Token

The refresh token should be an opaque random value, not a JWT.

Generate it using a cryptographically secure random-number generator.

Recommended format:

```text
<token-id>.<random-secret>
```

Example:

```text
rft_01JXYZ.7Wm2qv...random-secret...
```

The token ID permits an indexed lookup. The random secret is verified against a stored hash.

### Database storage

Store:

- token/session ID;
- hash of the token secret;
- user ID;
- expiration;
- revocation state;
- rotation family ID;
- creation and usage timestamps.

Never store the raw refresh token.

Never log the raw refresh token.

---

## 8. Suggested Database Model

Keep the model small, but separate users, identities, and sessions.

### `users`

```text
id
status                 anonymous | registered | disabled
created_at
updated_at
```

The user ID owns all domain data:

```text
<domain_table>.user_id
```

Domain data must not belong directly to a client instance or login provider.

### `auth_identities`

```text
id
user_id
provider               google | apple | email
provider_subject
email                   nullable
email_verified          nullable
created_at
updated_at
```

For the initial anonymous release, this table can remain empty.

Add a unique constraint on:

```text
(provider, provider_subject)
```

Do not use email as the permanent external identity key. Providers expose stable subject identifiers for this purpose.

### `auth_sessions`

```text
id
user_id
client_instance_id
platform
app_version
refresh_token_hash
token_family_id
expires_at
last_used_at
revoked_at              nullable
created_at
updated_at
```

One user can have multiple sessions.

The session table makes logout, token rotation, revocation, and future session management possible without Redis.

---

## 9. Future Login and Account Linking

The first version does not implement login, but it must preserve the current anonymous `user.id` when login is added.

### Future endpoint examples

```http
POST /v1/auth/link/google
POST /v1/auth/link/apple
POST /v1/auth/link/email
```

These endpoints should link a verified identity to the currently authenticated anonymous user.

Example flow:

```text
Anonymous user already has API-owned data
      │
      ▼
Identity-linking request is initiated
      │
      ▼
API receives provider authorization proof
      │
      ▼
API validates the proof with the provider
      │
      ▼
API creates an auth_identity linked to the existing user.id
      │
      ▼
User status becomes "registered"
      │
      ▼
Existing user data remains unchanged
```

Do not create a second user when linking an identity to the current anonymous user.

### Account conflict

A provider identity might already belong to another Visita user. Do not merge accounts automatically.

Return a specific conflict and require a deliberate, separately designed account-recovery or merge flow.

Automatic merging can expose one user's data to another user.

### Provider proof validation

When Google, Apple, or another OAuth/OpenID Connect provider is added:

- use Authorization Code Flow with PKCE where applicable;
- validate provider tokens or authorization codes on the backend;
- validate issuer, audience/client ID, expiration, nonce, and provider subject;
- never trust caller-supplied profile information without verifying the provider proof;
- keep provider secrets in server-side configuration and never expose them in API responses.

---

## 10. API Integration Contract

All endpoints support Android, iOS, and web callers. Only anonymous registration takes a `platform` field. Refresh uses the refresh token; current-user, logout, and task extraction use the bearer access token issued to the session. Health is public. Platform metadata does not change token audience, authorization, or session behavior. Browser CORS settings continue to apply to browser origins.

The API contract defines:

1. Anonymous registration metadata: `clientInstanceId`, `platform` (`web`, `android`, or `ios`), and `appVersion`.
2. Bearer access tokens for protected requests.
3. Rotating refresh tokens; a submitted refresh token can be used only once.
4. Session revocation and errors that callers must handle.
5. Server-side ownership checks based on the authenticated user.

Consumer implementation, storage choices, and user-interface behavior belong outside this repository. Backend signing secrets and OpenAI API keys must never be included in API responses.

---

## 11. Error Format

Use the same error envelope across all authentication endpoints.

```json
{
  "error": {
    "code": "INVALID_REFRESH_TOKEN",
    "message": "The session is no longer valid."
  }
}
```

Recommended public codes:

```text
INVALID_REQUEST
UNAUTHORIZED
ACCESS_TOKEN_EXPIRED
INVALID_REFRESH_TOKEN
REFRESH_TOKEN_EXPIRED
SESSION_REVOKED
IDENTITY_ALREADY_LINKED
RATE_LIMIT_EXCEEDED
INTERNAL_ERROR
```

Messages must not expose:

- database errors;
- stack traces;
- token validation internals;
- whether another person's account exists;
- provider secrets.

---

## 12. Rate Limiting and Abuse Protection

At minimum, rate-limit:

```text
POST /v1/auth/anonymous
POST /v1/auth/refresh
Future login/link endpoints
OpenAI-backed endpoints
```

Use a conservative per-IP limit for anonymous account creation and a per-session/user limit after authentication.

Rate limiting is an abuse control, not proof of identity.

Do not introduce Redis for the MVP solely for rate limiting. Use a simple in-process or database-backed solution while the API runs as one instance. Revisit this when multiple API instances are deployed.

---

## 13. Logging

Log:

- authentication event type;
- internal user ID;
- internal session ID;
- success or failure category;
- timestamp;
- request correlation ID.

Do not log:

- access tokens;
- refresh tokens;
- authorization headers;
- JWT signing keys;
- provider authorization codes;
- provider ID tokens;
- OpenAI API keys;
- full request bodies from authentication endpoints.

Mask sensitive headers in the Fastify/Pino logger configuration.

---

## 14. Environment Variables

Add placeholders to `.env.example`:

```env
NODE_ENV=development
PORT=3000

AUTH_ISSUER=https://api.visita.app
AUTH_AUDIENCE=visita-web
AUTH_ACCESS_TOKEN_TTL_SECONDS=900
AUTH_REFRESH_TOKEN_TTL_SECONDS=2592000

# Use the variables appropriate to the selected signing algorithm.
JWT_PRIVATE_KEY=
JWT_PUBLIC_KEY=

# For HS256 only, if deliberately selected for the initial deployment:
JWT_SECRET=
```

The real `.env` file must be ignored by Git.

Production secrets must be configured through the hosting platform's secret-management system.

---

## 15. Recommended Project Structure

```text
src/
  auth/
    auth-routes.ts
    auth-controller.ts
    auth-service.ts
    auth-repository.ts
    auth-schemas.ts
    auth-types.ts
    token-service.ts
    auth-errors.ts
  plugins/
    authentication.ts
  config/
    env.ts
```

Keep responsibilities explicit:

- Routes define HTTP paths and schemas.
- Controllers translate HTTP input/output.
- `AuthService` implements authentication flows.
- `AuthRepository` accesses authentication tables.
- `TokenService` creates and verifies tokens.
- The authentication plugin protects private routes.

Do not add a dependency-injection container, generic repository, event bus, Redis, or a separate authentication microservice.

---

## 16. Implementation Order

### Phase 1 — Required now

1. User and session database models
2. `POST /v1/auth/anonymous`
3. `POST /v1/auth/refresh`
4. `GET /v1/auth/me`
5. `POST /v1/auth/logout`
6. Authentication middleware
7. Secure token generation and hashing
8. Refresh-token rotation
9. Rate limiting
10. Unit and integration tests

### Phase 2 — Add only when needed

1. `POST /v1/auth/logout-all`
2. Session management
3. Google account linking
4. Apple account linking
5. Email authentication
6. Account recovery
7. Explicit account merge flow

---

## 17. Minimum Tests

Test at least:

- anonymous account creation;
- access to a protected route with a valid token;
- rejection without a token;
- rejection of an expired or malformed access token;
- successful refresh;
- refresh-token rotation;
- rejection of a reused refresh token;
- rejection of a revoked session;
- logout revocation;
- inability to access another user's resources by changing request IDs;
- rate limiting on anonymous registration;
- preservation of the same user ID after future identity linking.

Security-sensitive behavior should be tested at the HTTP boundary, not only through mocked unit tests.

---

## 18. Decisions and Non-Goals

### Decisions

- Anonymous users are real internal users.
- JWT is used only for short-lived access tokens.
- Refresh tokens are opaque and stored hashed.
- Sessions are persisted in PostgreSQL.
- Refresh tokens rotate on every use.
- User data belongs to `user.id`.
- Future login identities attach to the existing user.
- Authentication remains inside the existing API.

### Not included now

- Password authentication
- Email verification
- Google or Apple login
- Redis
- OAuth server implementation
- Authentication microservice
- Hardware device fingerprinting
- Automatic account merging
- Permanent access tokens
- Exposing server API keys to callers

---

## 19. Security Checklist

Before releasing:

- [ ] All production traffic uses HTTPS.
- [ ] Signing secrets or private keys are not committed.
- [ ] JWT algorithm, issuer, audience, and expiration are validated.
- [ ] Access tokens expire quickly.
- [ ] Refresh tokens are cryptographically random.
- [ ] Only refresh-token hashes are stored.
- [ ] Refresh tokens rotate on every use.
- [ ] Reused rotated tokens revoke their session family.
- [ ] Logout revokes the persisted session.
- [ ] Public authentication endpoints are rate-limited.
- [ ] Tokens and authorization headers are removed from logs.
- [ ] Every domain query is scoped by the authenticated `userId`.
- [ ] API responses never expose backend signing secrets or provider API keys.
- [ ] Authentication integration tests pass.

---

## 20. References

- [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [OWASP OAuth 2.0 Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/OAuth2_Cheat_Sheet.html)
- [RFC 7519 — JSON Web Token](https://datatracker.ietf.org/doc/html/rfc7519)
- [RFC 9700 — Best Current Practice for OAuth 2.0 Security](https://datatracker.ietf.org/doc/rfc9700/)

---

## Golden Rule

Keep authentication simple, but never confuse simple with insecure.

The anonymous user created today must be able to become a registered user tomorrow without changing the user's internal ID or losing any Visita data.
