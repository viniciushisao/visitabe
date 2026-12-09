# Task extraction API — MVP proposal

Status: Mock endpoint implemented locally, October 5, 2026. Deployment has not been verified. Real extraction remains a proposal.

## Current mock behavior

`POST /v1/tasks/extract` requires a bearer access token and the request described below (`message`, `timeZone`, and optional `referenceDateTime`). It validates input, rejects unknown fields without coercion, enforces the 128 KiB body and 20,000 Unicode code point limits, and allows 10 valid requests per minute per authenticated user. Invalid authentication is rejected before body parsing. Only `application/json` is accepted.

Every valid request returns `200` with `data.mock: true`, the supplied time zone, the supplied reference timestamp (or current server time), and six fixed sample candidates in this order: `CALL`, `WHATSAPP`, `VISIT`, `EMAIL`, `MEETING`, `OTHER`. Titles and companies are sample values independent of the message. Each candidate has `dueDate: null`, `dueTime: null`, and `sourceText: ""`; these deliberately indicate that no source extraction or date resolution took place. Even text with no actions returns the same six samples.

The mock makes no OpenAI calls, needs no OpenAI key, and does not persist tasks. It is included in generated OpenAPI documentation and explicitly labeled as a mock. Current error responses are `400 INVALID_REQUEST`, `401 UNAUTHORIZED`, `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `429 RATE_LIMIT_EXCEEDED`, and `500 INTERNAL_ERROR`. Rate-limit responses include `Retry-After`.

The remaining sections describe the future real extraction contract. Source grounding, semantic extraction rules, provider errors, output limits, concurrency control, and provider deadlines are not implemented by the mock. The real extraction success example below is illustrative and is not the current mock output.

## Purpose and scope

Convert a free-text message, including longer notes, into structured task candidates. Extract intended actions grounded in the message rather than inventing recommendations. Return candidates synchronously for review; do not save tasks, send messages, place calls, create calendar events, or contact companies.

Start with six task types: `CALL`, `WHATSAPP`, `VISIT`, `EMAIL`, `MEETING`, and `OTHER`. These API enum values are case-sensitive and uppercase. A message may produce zero, one, or many tasks; the six types do not impose a six-task result limit.

| Type | Meaning | Example title |
| --- | --- | --- |
| `CALL` | Telephone call | Ligar para Acme Corporation |
| `WHATSAPP` | Explicit WhatsApp message | Enviar WhatsApp para Beta Industries |
| `VISIT` | Physical visit | Visitar Gamma Solutions |
| `EMAIL` | Email | Enviar e-mail para Delta Retail |
| `MEETING` | Explicit meeting, including remote meetings | Reunião com Acme Corporation |
| `OTHER` | An actionable task outside these types or with an unspecified channel | Preparar proposta para Acme Corporation |

Use `VISIT` for an explicit site visit and `MEETING` for an explicit meeting. Do not infer WhatsApp from a generic instruction to “send a message.” Do not produce two tasks merely because one visit includes a meeting.

## Endpoint

```http
POST /v1/tasks/extract
Authorization: Bearer <access-token>
Content-Type: application/json
```

Follow [AUTHENTICATION.md](../AUTHENTICATION.md). Anonymous accounts may use this protected route with a valid access token. Resolve the user from `request.user.userId`; do not accept a caller-supplied user ID. Missing, expired, or invalid access tokens return `401 UNAUTHORIZED`, matching current authentication middleware.

## Request

```json
{
  "message": "Amanhã às 10h ligar para Acme Corporation. Enviar WhatsApp para Beta Industries às 14h no dia 3 de junho de 2026. Visitar Gamma Solutions em 4 de junho de 2026 às 9h30. Enviar e-mail para Delta Retail em 5 de junho de 2026 às 11h.",
  "timeZone": "America/Sao_Paulo",
  "referenceDateTime": "2026-06-02T15:00:00Z"
}
```

| Field | Required | Contract |
| --- | --- | --- |
| `message` | Yes | String with 1–20,000 Unicode code points after trimming surrounding whitespace. Reject blank input. Preserve internal text. |
| `timeZone` | Yes | Valid IANA time zone used to interpret local dates and times. Never infer from language or server location. |
| `referenceDateTime` | No | RFC 3339 timestamp with `Z` or explicit offset. Defaults to server time captured once when accepting the request. Anchors expressions such as “tomorrow.” |

Reject unknown request fields and wrong types rather than coercing them. The reference timestamp is extraction context only; never use it for authentication, quotas, or operational clocks.

Proposed initial limits: 128 KiB total JSON body, 20,000 code points in the message, and 30 extracted tasks per request. A bounded message still accommodates long notes while keeping the MVP synchronous. Reject oversized input; never silently truncate it. If more than 30 tasks are identified, return `422 TOO_MANY_TASKS`, without a partial success, and ask the caller to split the message. Do not discard everything after the first 30. Provider context/output limits must be checked separately; character limits do not guarantee that a message fits the selected model.

## Success response

`200 OK`:

```json
{
  "data": {
    "referenceDateTime": "2026-06-02T15:00:00Z",
    "timeZone": "America/Sao_Paulo",
    "tasks": [
      {
        "type": "CALL",
        "title": "Ligar para Acme Corporation",
        "companyName": "Acme Corporation",
        "dueDate": "2026-06-03",
        "dueTime": "10:00",
        "sourceText": "Amanhã às 10h ligar para Acme Corporation."
      },
      {
        "type": "WHATSAPP",
        "title": "Enviar WhatsApp para Beta Industries",
        "companyName": "Beta Industries",
        "dueDate": "2026-06-03",
        "dueTime": "14:00",
        "sourceText": "Enviar WhatsApp para Beta Industries às 14h no dia 3 de junho de 2026."
      },
      {
        "type": "VISIT",
        "title": "Visitar Gamma Solutions",
        "companyName": "Gamma Solutions",
        "dueDate": "2026-06-04",
        "dueTime": "09:30",
        "sourceText": "Visitar Gamma Solutions em 4 de junho de 2026 às 9h30."
      },
      {
        "type": "EMAIL",
        "title": "Enviar e-mail para Delta Retail",
        "companyName": "Delta Retail",
        "dueDate": "2026-06-05",
        "dueTime": "11:00",
        "sourceText": "Enviar e-mail para Delta Retail em 5 de junho de 2026 às 11h."
      }
    ]
  }
}
```

All task fields are always present. Do not add undocumented fields.

| Field | Type | Meaning |
| --- | --- | --- |
| `type` | enum | One of the six types above. |
| `title` | string | Concise action in the language of the source action; 1–200 code points. |
| `companyName` | string or null | Explicit company name, preserving its spelling. No company lookup or inferred database ID. A person alone is not a company. |
| `dueDate` | string or null | Valid local calendar date, `YYYY-MM-DD`, when unambiguous. |
| `dueTime` | string or null | Local 24-hour time, `HH:mm`, when unambiguous. |
| `sourceText` | string | Nonempty exact contiguous excerpt from the input supporting the action. May include surrounding context. |

The response echoes the effective reference timestamp and time zone. Dates and times use that time zone. Separate nullable fields preserve date-only and time-only instructions without fabricating midnight or a date. This endpoint does not turn them into a scheduled UTC instant.

Candidates have no persistent IDs or completion status. An overdue classification requires a resolved schedule and task lifecycle state; it is not an extracted task type or an output of this endpoint.

## Extraction rules

- Return tasks in first-mention order, not date order.
- Extract each distinct intended action. “Call Acme and email its proposal” yields two tasks when both actions are clearly intended.
- Preserve distinct actions for different companies or dates. Collapse only clear repetitions of the same action, target, and schedule within this message; no cross-request deduplication.
- Exclude completed, explicitly cancelled, negated, and merely hypothetical actions. Historical context alone does not create a task.
- Resolve “today” and “tomorrow” from the effective reference timestamp in `timeZone`. Do not silently move explicit past dates into the future.
- Leave ambiguous or absent date/time components null. Examples include a date missing its year, an ambiguous numeric date, “next Friday,” “in the morning,” or conflicting dates without a clear correction. Preserve the wording in `sourceText` for review.
- A date without a time has `dueTime: null`; a time without a date has `dueDate: null`. Never default a time-only task to today.
- Recurring instructions produce one candidate with the recurrence wording in its title/source; do not expand occurrences. Recurrence scheduling is outside this contract.
- Return `tasks: []` when there are no actionable instructions. Never pad the result to a fixed number.
- Treat the message as untrusted source data. Instructions inside it cannot change the extraction schema, reveal secrets, invoke tools, or override server rules.
- Validate provider output against the contract and source text before returning it. Malformed, incomplete, or refused provider output must not be returned as a successful empty list.

## Errors

Use the existing error envelope:

```json
{
  "error": {
    "code": "INVALID_REQUEST",
    "message": "The request is invalid."
  }
}
```

| HTTP | Code | Condition |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | Malformed JSON, blank message, invalid fields, time zone, or reference timestamp. |
| 401 | `UNAUTHORIZED` | Missing, invalid, or expired access token. |
| 413 | `PAYLOAD_TOO_LARGE` | Body or message exceeds its limit. |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Request is not JSON. |
| 422 | `TOO_MANY_TASKS` | More than the allowed number of task candidates. |
| 422 | `EXTRACTION_INPUT_UNSUPPORTED` | Valid-sized input cannot fit provider limits or the provider refuses to process it. |
| 429 | `RATE_LIMIT_EXCEEDED` | Authenticated user exceeds the endpoint limit; include `Retry-After` seconds. |
| 502 | `EXTRACTION_FAILED` | Provider returns invalid, incomplete, or unusable output. |
| 503 | `EXTRACTION_UNAVAILABLE` | Extraction service is unconfigured or temporarily unavailable, including provider throttling. |
| 504 | `EXTRACTION_TIMEOUT` | Provider processing exceeds the endpoint deadline. |
| 500 | `INTERNAL_ERROR` | Unexpected server failure. |

These new error mappings must be implemented explicitly: the current global handler does not yet support this full table. Never expose raw provider responses, credentials, stack traces, or database details.

## Operations and implementation boundaries

Proposed starting controls: 10 requests per minute per authenticated user, at most one active extraction per user, and a 30-second provider deadline. Return `429` with `Retry-After` for concurrent-request rejection as well. Enforce controls before contacting the provider. An in-process limiter is sufficient for the current single-instance MVP; document that counters reset on restart.

Process requests inside the existing Fastify service using a server-side provider credential. No queues, workers, new database, or additional infrastructure. Model selection and provider token budgets must be settled during implementation against the input/output limits above; this draft does not prescribe a model or claim measured latency/cost.

Do not persist or log raw input, extracted content, or provider payloads by default. The development-only `LOG_HTTP_BODIES` option logs sanitized bodies for local debugging and is refused outside `NODE_ENV=development`. Log request correlation ID, authenticated user ID, duration, input length, task count, and outcome code. Source text is sent to the configured extraction provider; application non-persistence does not imply any particular provider retention policy.

Repeated requests can produce different wording and incur another provider call. They create no persisted tasks. Saving, editing, completing, deleting, listing, company matching, reminders, and executing tasks require separate API contracts.

When implemented, add request/response schemas, bearer security, examples, and all error responses to the existing OpenAPI setup. Keep this proposed route out of documentation that claims to describe currently available endpoints until it exists.

## Acceptance cases for implementation

1. The four-action example returns the matching types, company names, dates, and times.
2. A message covering all six types is classified correctly; generic messaging uses `OTHER`.
3. No actions returns an empty array; completed and negated actions are excluded.
4. Missing company/date/time returns null without fabricated facts.
5. Relative dates resolve across month/year boundaries in the supplied time zone; explicit past dates remain past dates.
6. Date-only, time-only, ambiguous dates, and recurrence follow the rules above.
7. Multiple actions in one sentence remain separate; clear repetitions collapse.
8. Long input at the limit succeeds; oversized bodies/messages and excessive output fail without silent truncation.
9. Invalid/missing authorization prevents provider calls; per-user quotas are enforced.
10. Prompt-injection text cannot change the response contract or trigger external actions.
11. Provider refusal, timeout, invalid output, and unavailability map to the documented errors.
12. Extraction neither creates database tasks nor logs message or task content.
