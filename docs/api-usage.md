# How to use the Visita API

Use this guide to start an anonymous session, call protected endpoints, submit a message, renew tokens, and log out. It describes the currently implemented API contract; deployment availability is separate. Confirmed addresses and availability notes are maintained in [PROJECT.md](../PROJECT.md#site-addresses-and-hosting).

![Five steps for using the Visita API: start a session, use an access token, submit a message, renew tokens, and end the session.](images/api-usage.png)

## Request basics

Send the paths below to your API base URL, with no `/api` prefix. For example, the local current-user URL is `http://127.0.0.1:3000/v1/auth/me` when the local API is running at its default address. Use HTTPS outside local development.

Examples use HTTP request notation: the first line gives the method and path, followed by headers and, when needed, a JSON body. Replace angle-bracket placeholders with values returned by the API; do not include the brackets.

- Send JSON bodies with `Content-Type: application/json`.
- Protected requests use `Authorization: Bearer <accessToken>`.
- Keep tokens private. A refresh token belongs in the refresh request body, not the bearer header.
- Successful responses use a `data` object, except logout, which has no response body.
- `platform` is supplied only when creating an anonymous session. The remaining contracts are the same for web, Android, and iOS callers.

| Action | Method and path | Credential | Success |
| --- | --- | --- | --- |
| Start a session | `POST /v1/auth/anonymous` | None | `201` |
| Read your profile | `GET /v1/auth/me` | Bearer access token | `200` |
| Submit a message | `POST /v1/tasks/extract` | Bearer access token | `200` |
| Renew tokens | `POST /v1/auth/refresh` | Refresh token in JSON body | `200` |
| End your session | `POST /v1/auth/logout` | Bearer access token | `204` |
| Check API availability | `GET /health` | None | `200` |

## 1. Start a session

Call this endpoint when you have no usable session. It creates a new anonymous user and session without asking for a name, email, or password. If you already have a usable refresh token, renew that session instead.

```http
POST /v1/auth/anonymous
Content-Type: application/json

{
  "clientInstanceId": "550e8400-e29b-41d4-a716-446655440000",
  "platform": "web",
  "appVersion": "1.0.0"
}
```

| Field | What to send |
| --- | --- |
| `clientInstanceId` | A random UUID string for the caller instance; use UUID v4, for example generated with `crypto.randomUUID()`. An arbitrary unique string is not accepted. Generate your own; the UUID above is an example. It is metadata, not a credential or account-recovery mechanism. |
| `platform` | Exactly `web`, `android`, or `ios`, in lowercase. |
| `appVersion` | Your application version, a nonblank string of at most 100 characters. |

`clientInstanceId` must use hyphenated `8-4-4-4-12` hexadecimal UUID format. The current validator accepts versions 1–5 (case-insensitive); use random UUID v4. Values such as `device-123`, UUIDs without hyphens, and UUID v7 return `400 INVALID_REQUEST` with `clientInstanceId must be a UUID.` Do not use a device hardware identifier. See the [authentication contract](../AUTHENTICATION.md#41-create-an-anonymous-account).

Example response, **201 Created**:

```json
{
  "data": {
    "user": {
      "id": "usr_example",
      "status": "anonymous"
    },
    "tokens": {
      "accessToken": "<accessToken>",
      "accessTokenExpiresIn": 900,
      "refreshToken": "<refreshToken>",
      "refreshTokenExpiresIn": 2592000
    }
  }
}
```

Keep `data.tokens.accessToken` for protected requests and `data.tokens.refreshToken` for renewal. Expiry values are durations in seconds; the numbers above are illustrative. Use the values actually returned.

Each successful registration creates a new user, even if you submit the same `clientInstanceId`. It does not restore a previous account.

## 2. Use your access token

Read the current user's profile by including the access token in the header:

```http
GET /v1/auth/me
Authorization: Bearer <accessToken>
```

Example response, **200 OK**:

```json
{
  "data": {
    "id": "usr_example",
    "status": "anonymous",
    "createdAt": "2026-10-11T14:00:00.000Z",
    "identityProviders": []
  }
}
```

The returned ID should match the user from step 1. An empty `identityProviders` array means no login identity is linked. Do not send a user ID to select an account; the API identifies the caller from the access token.

## 3. Submit a message

```http
POST /v1/tasks/extract
Authorization: Bearer <accessToken>
Content-Type: application/json

{
  "message": "Call Acme tomorrow at 10 am.",
  "timeZone": "America/Toronto"
}
```

| Field | Required | Accepted value |
| --- | --- | --- |
| `message` | Yes | Nonblank text, up to 20,000 Unicode code points after trimming surrounding whitespace. |
| `timeZone` | Yes | A valid IANA time zone, such as `America/Toronto`. |
| `referenceDateTime` | No | An RFC 3339 timestamp with `Z` or an explicit offset, such as `2026-10-11T14:00:00Z`. Defaults to the server time for this request. |

Send only these fields. The complete JSON body must fit within 128 KiB.

### What you receive today

**This endpoint is currently a mock.** Every valid request returns **200 OK** with `data.mock: true` and six fixed sample candidates, regardless of your message. Even a message containing no actions returns the same samples.

The response contains `data.mock`, `data.referenceDateTime`, `data.timeZone`, and `data.tasks`. The time zone and optional reference timestamp are echoed back; omitting the timestamp uses the current server time.

The first object in `data.tasks` is:

```json
{
  "type": "CALL",
  "title": "Ligar para Acme Corporation",
  "companyName": "Acme Corporation",
  "dueDate": null,
  "dueTime": null,
  "sourceText": ""
}
```

The full array contains these types in order: `CALL`, `WHATSAPP`, `VISIT`, `EMAIL`, `MEETING`, `OTHER`. Each object has the same seven fields. Titles and companies are fixed sample values; dates and times are null and source text is empty.

The endpoint does not interpret “tomorrow,” extract real actions, call OpenAI, save tasks, or execute them. See [task extraction](task-extraction.md#current-mock-behavior) for the current behavior and the separately labeled future proposal.

## 4. Renew your tokens

When your access token expires or is close to expiring, submit your latest refresh token:

```http
POST /v1/auth/refresh
Content-Type: application/json

{
  "refreshToken": "<refreshToken>"
}
```

Example response, **200 OK**:

```json
{
  "data": {
    "accessToken": "<newAccessToken>",
    "accessTokenExpiresIn": 900,
    "refreshToken": "<newRefreshToken>",
    "refreshTokenExpiresIn": 2592000
  }
}
```

Replace **both** saved tokens before making subsequent requests. Unlike registration, refresh returns tokens directly under `data`, not `data.tokens`. Renewal preserves the same user and session.

A refresh token can be used only once. Reusing an old token revokes its session family, including the replacement refresh token. Avoid overlapping refresh requests or blindly retrying an already submitted token.

For an expired access token, renew once and retry the protected request using the new access token. If refresh returns `INVALID_REFRESH_TOKEN`, `REFRESH_TOKEN_EXPIRED`, or `SESSION_REVOKED`, stop using that session. Starting another anonymous session creates a new user; it does not recover the old one.

## 5. End the session

Use your current access token:

```http
POST /v1/auth/logout
Authorization: Bearer <accessToken>
```

No request body is needed. A successful response is **204 No Content**; do not try to parse it as JSON.

Discard both saved tokens. The API revokes the current session and its refresh tokens. Logout does not delete the anonymous user. An issued access token can remain valid until its expiry; logout prevents future refreshes rather than immediately invalidating that access token.

## Handle errors

Error responses contain an `error` object:

```json
{
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Authentication is required."
  }
}
```

Use the HTTP status and `error.code` to decide what to do. Message wording may vary.

| Status and code | What to do |
| --- | --- |
| `400 INVALID_REQUEST` | Check required fields, types, UUID, platform, time zone, and timestamp as applicable. Correct the request before retrying. |
| `401 UNAUTHORIZED` | Check the bearer header. If the access token expired, renew it and retry once. Missing, invalid, and expired access tokens all use this code. |
| `401 INVALID_REFRESH_TOKEN` | Stop using that refresh token; it may be unknown or already used. |
| `401 REFRESH_TOKEN_EXPIRED` | The session cannot be renewed with this token. |
| `401 SESSION_REVOKED` | Stop using the revoked session. |
| `413 PAYLOAD_TOO_LARGE` | Reduce the extraction message or JSON body size. |
| `415 UNSUPPORTED_MEDIA_TYPE` | For extraction, send JSON with `Content-Type: application/json`. |
| `429 RATE_LIMIT_EXCEEDED` | Wait before retrying; honor the `Retry-After` response header when present. |
| `500 INTERNAL_ERROR` | The API could not complete the request. Avoid repeatedly resubmitting registration or refresh requests automatically. |

Current limits are 10 anonymous registrations per minute per IP, 30 refresh attempts per minute per IP, and 10 valid extraction requests per minute per authenticated user.

## Optional: check availability

```http
GET /health
```

Expected response, **200 OK**:

```json
{
  "status": "ok"
}
```

This confirms that the API responds. It does not verify authentication, database connectivity, or extraction availability.

## Contract references

- [Authentication contract](../AUTHENTICATION.md): session and token rules; future features are labeled separately.
- [Task extraction contract](task-extraction.md): current mock behavior and future extraction proposal.
- [Project context](../PROJECT.md): confirmed base URLs and availability notes.

The illustration is a quick reference. Steps 2 and 3 can be repeated as needed; step 4 is needed only for renewal, and step 5 ends the session. Account linking, logout-all, and task saving are not implemented endpoints in this guide.
