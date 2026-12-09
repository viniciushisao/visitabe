import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * Development-only logging of request and response bodies.
 *
 * Enabled with LOG_HTTP_BODIES=true, which config/env.ts refuses outside
 * NODE_ENV=development. Everything logged here passes through
 * sanitizeForLog(): secret-bearing fields are replaced, personal data patterns
 * inside free text are masked, output is size-capped, and binary or streamed
 * payloads are summarized instead of printed.
 */

export const defaultBodyLogMaxChars = 4 * 1024;

export type BodyLoggingOptions = {
  /** Maximum characters of serialized body written per log entry. */
  maxChars?: number;
};

const redacted = "[redacted]";

// Any key containing one of these (after lowercasing and removing
// separators) is replaced entirely: refreshToken, access_token, x-api-key,
// set-cookie, OPENAPI_BASIC_AUTH_PASSWORD, ...
const sensitiveKeyFragments = [
  "password",
  "passwd",
  "passphrase",
  "secret",
  "token",
  "authorization",
  "cookie",
  "apikey",
  "pepper",
  "credential",
  "privatekey",
  "signature",
  "jwt",
];

// Short or generic names that would cause false positives as fragments are
// only redacted on an exact match.
const sensitiveExactKeys = new Set([
  "auth",
  "code",
  "otp",
  "pin",
  "cvv",
  "cvc",
  "cpf",
  "cnpj",
  "rg",
  "ssn",
  "cardnumber",
  "iban",
  "email",
  "emailaddress",
  "phone",
  "phonenumber",
  "mobile",
  "name",
  "firstname",
  "lastname",
  "fullname",
  "address",
  "birthdate",
  "dateofbirth",
  "dob",
]);

// Applied to every string value, so personal data inside free text (such as
// the task extraction message) and stray tokens are masked too. Order
// matters: JWTs and long opaque strings first, then structured identifiers.
// Digits must stand alone, so UUIDs, hex IDs and timestamps are left intact.
const alone = (pattern: string): RegExp =>
  new RegExp(`(?<![\\w.:/-]|\\d\\s)${pattern}(?![\\w:/-]|\\s\\d)`, "g");

const valuePatterns: ReadonlyArray<[RegExp, string]> = [
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[jwt]"],
  [/\b(?:Bearer|Basic)\s+[\w~+/.=-]+/gi, "[credential]"],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]"],
  [alone("\\d{3}\\.?\\d{3}\\.?\\d{3}-?\\d{2}"), "[cpf]"],
  [alone("\\d{2}\\.?\\d{3}\\.?\\d{3}/?\\d{4}-?\\d{2}"), "[cnpj]"],
  [
    alone(
      "(?:\\+?\\d{1,3}[\\s.-]?)?\\(?\\d{2,3}\\)?[\\s.-]?\\d{4,5}[\\s.-]?\\d{4}",
    ),
    "[phone]",
  ],
  [alone("(?:\\d[ -]?){12,18}\\d"), "[number]"],
  // Long opaque strings (refresh tokens, API keys) that slipped past key
  // matching.
  [/\b[A-Za-z0-9_-]{40,}\b/g, "[opaque]"],
];

const maxDepth = 8;
const maxArrayItems = 50;

const textContentTypes = [
  "application/json",
  "application/problem+json",
  "application/x-www-form-urlencoded",
  "text/plain",
];

// Documentation assets are large and carry no request data.
const skippedPathPrefixes = ["/docs", "/openapi.json"];

export function registerBodyLogging(
  app: FastifyInstance,
  options: BodyLoggingOptions = {},
): void {
  const maxChars = options.maxChars ?? defaultBodyLogMaxChars;

  app.log.warn(
    "HTTP body logging is enabled (LOG_HTTP_BODIES). Development use only.",
  );

  // preValidation runs after parsing but before schema validation, so bodies
  // that fail validation are logged too.
  app.addHook("preValidation", async (request) => {
    if (shouldSkip(request)) {
      return;
    }

    request.log.info(
      {
        httpBody: "request",
        method: request.method,
        url: request.url,
        headers: sanitizeForLog(request.headers),
        body: describeRequestBody(request, maxChars),
      },
      "HTTP request body.",
    );
  });

  app.addHook("onSend", async (request, reply, payload) => {
    if (shouldSkip(request)) {
      return payload;
    }

    request.log.info(
      {
        httpBody: "response",
        method: request.method,
        url: request.url,
        statusCode: reply.statusCode,
        headers: sanitizeForLog(reply.getHeaders()),
        body: describeResponseBody(reply, payload, maxChars),
      },
      "HTTP response body.",
    );

    return payload;
  });
}

function shouldSkip(request: FastifyRequest): boolean {
  const path = request.url.split("?")[0] ?? "";
  return skippedPathPrefixes.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

function describeRequestBody(
  request: FastifyRequest,
  maxChars: number,
): unknown {
  if (request.body === undefined || request.body === null) {
    return undefined;
  }

  const contentType = mediaType(request.headers["content-type"]);

  if (Buffer.isBuffer(request.body) || !isTextContentType(contentType)) {
    return `[omitted: ${contentType || "unknown"} body]`;
  }

  return truncate(sanitizeForLog(request.body), maxChars);
}

function describeResponseBody(
  reply: FastifyReply,
  payload: unknown,
  maxChars: number,
): unknown {
  if (payload === undefined || payload === null || payload === "") {
    return undefined;
  }

  const contentType = mediaType(reply.getHeader("content-type"));

  if (typeof payload !== "string" && !Buffer.isBuffer(payload)) {
    return `[omitted: streamed ${contentType || "unknown"} body]`;
  }

  if (!isTextContentType(contentType)) {
    return `[omitted: ${contentType || "unknown"} body, ${Buffer.byteLength(payload)} bytes]`;
  }

  const text = payload.toString();

  try {
    return truncate(sanitizeForLog(JSON.parse(text)), maxChars);
  } catch {
    return truncate(sanitizeForLog(text), maxChars);
  }
}

/** Returns a copy of value with secrets and personal data masked. */
export function sanitizeForLog(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return maskString(value);
  }

  if (value === null || typeof value !== "object") {
    return value;
  }

  if (depth >= maxDepth) {
    return "[max depth]";
  }

  if (Array.isArray(value)) {
    const items = value
      .slice(0, maxArrayItems)
      .map((item) => sanitizeForLog(item, depth + 1));

    if (value.length > maxArrayItems) {
      items.push(`[${value.length - maxArrayItems} more items]`);
    }

    return items;
  }

  const result: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(value)) {
    result[key] = isSensitiveKey(key)
      ? redacted
      : sanitizeForLog(entry, depth + 1);
  }

  return result;
}

export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");

  return (
    sensitiveExactKeys.has(normalized) ||
    sensitiveKeyFragments.some((fragment) => normalized.includes(fragment))
  );
}

function maskString(value: string): string {
  return valuePatterns.reduce(
    (masked, [pattern, replacement]) => masked.replace(pattern, replacement),
    value,
  );
}

function truncate(value: unknown, maxChars: number): unknown {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);

  if (serialized === undefined || serialized.length <= maxChars) {
    return value;
  }

  return `${serialized.slice(0, maxChars)}… [truncated, ${serialized.length} chars total]`;
}

function mediaType(header: unknown): string {
  const value = Array.isArray(header) ? header[0] : header;

  return typeof value === "string"
    ? (value.split(";")[0]?.trim().toLowerCase() ?? "")
    : "";
}

function isTextContentType(contentType: string): boolean {
  return (
    textContentTypes.includes(contentType) || contentType.endsWith("+json")
  );
}
