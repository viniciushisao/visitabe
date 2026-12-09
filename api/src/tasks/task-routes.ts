import type { FastifyInstance } from "fastify";

import { AuthError } from "../auth/auth-errors.js";
import { authSchemaRefs } from "../auth/auth-schemas.js";

export const taskTypes = [
  "CALL",
  "WHATSAPP",
  "VISIT",
  "EMAIL",
  "MEETING",
  "OTHER",
] as const;

interface ExtractionRequest {
  message: string;
  timeZone: string;
  referenceDateTime?: string;
}

function invalidRequest(): never {
  throw new AuthError("INVALID_REQUEST");
}

function validateInput(body: unknown): void {
  if (!body || typeof body !== "object" || Array.isArray(body))
    invalidRequest();
  const input = body as Record<string, unknown>;
  if (
    Object.keys(input).some(
      (key) => !["message", "timeZone", "referenceDateTime"].includes(key),
    )
  )
    invalidRequest();
  if (typeof input.message !== "string" || !input.message.trim())
    invalidRequest();
  if ([...input.message.trim()].length > 20_000) {
    throw Object.assign(new Error("The message exceeds 20,000 characters."), {
      statusCode: 413,
    });
  }
  if (
    typeof input.timeZone !== "string" ||
    !input.timeZone ||
    /^[+-]/.test(input.timeZone)
  )
    invalidRequest();
  try {
    new Intl.DateTimeFormat("en", { timeZone: input.timeZone });
  } catch {
    invalidRequest();
  }
  if (input.referenceDateTime !== undefined) {
    if (typeof input.referenceDateTime !== "string") invalidRequest();
    const match =
      /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(
        input.referenceDateTime,
      );
    if (!match || !Number.isFinite(Date.parse(input.referenceDateTime)))
      invalidRequest();
    const [, year, month, day, hour, minute, second, offsetHour, offsetMinute] =
      match;
    const days = new Date(`${year}-${month}-01T00:00:00Z`);
    days.setUTCMonth(days.getUTCMonth() + 1, 0);
    if (
      Number(month) < 1 ||
      Number(month) > 12 ||
      Number(day) < 1 ||
      Number(day) > days.getUTCDate() ||
      Number(hour) > 23 ||
      Number(minute) > 59 ||
      Number(second) > 59 ||
      Number(offsetHour ?? 0) > 23 ||
      Number(offsetMinute ?? 0) > 59
    )
      invalidRequest();
  }
}

export async function registerTaskRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: ExtractionRequest }>(
    "/v1/tasks/extract",
    {
      bodyLimit: 128 * 1024,
      onRequest: async (request, reply) => {
        await app.authenticate(request, reply);
        if (
          request.headers["content-type"]
            ?.split(";")[0]
            ?.trim()
            .toLowerCase() !== "application/json"
        ) {
          throw Object.assign(new Error("JSON required"), { statusCode: 415 });
        }
      },
      preValidation: async (request) => {
        validateInput(request.body);
      },
      config: {
        rateLimit: {
          max: 10,
          timeWindow: "1 minute",
          hook: "preHandler",
          keyGenerator: (request) => request.user.userId,
        },
      },
      schema: {
        tags: ["Tasks"],
        summary: "Return mock task candidates",
        description:
          "Accepts bearer tokens from web, Android, and iOS sessions; no platform field is required. MOCK ONLY: validates input and returns six fixed sample tasks. Does not extract from the message, call OpenAI, or save tasks. sourceText is empty for mock candidates.",
        security: [{ bearerAuth: [] }],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["message", "timeZone"],
          properties: {
            message: {
              type: "string",
              description:
                "1–20,000 Unicode code points after trimming; longer input returns 413.",
            },
            timeZone: {
              type: "string",
              description: "IANA time zone",
              examples: ["America/Sao_Paulo"],
            },
            referenceDateTime: { type: "string", format: "date-time" },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["data"],
            additionalProperties: false,
            properties: {
              data: {
                type: "object",
                required: ["mock", "referenceDateTime", "timeZone", "tasks"],
                additionalProperties: false,
                properties: {
                  mock: { type: "boolean", enum: [true] },
                  referenceDateTime: { type: "string", format: "date-time" },
                  timeZone: { type: "string" },
                  tasks: {
                    type: "array",
                    minItems: 6,
                    maxItems: 6,
                    items: {
                      type: "object",
                      additionalProperties: false,
                      required: [
                        "type",
                        "title",
                        "companyName",
                        "dueDate",
                        "dueTime",
                        "sourceText",
                      ],
                      properties: {
                        type: { type: "string", enum: taskTypes },
                        title: { type: "string", minLength: 1, maxLength: 200 },
                        companyName: { type: "string", nullable: true },
                        dueDate: {
                          type: "string",
                          nullable: true,
                          format: "date",
                        },
                        dueTime: { type: "string", nullable: true },
                        sourceText: { type: "string", enum: [""] },
                      },
                    },
                  },
                },
              },
            },
          },
          ...Object.fromEntries(
            [400, 401, 413, 415, 429, 500].map((status) => [
              status,
              authSchemaRefs.authErrorResponse,
            ]),
          ),
        },
      },
      errorHandler(error, _request, reply) {
        const status =
          error instanceof AuthError
            ? error.code === "UNAUTHORIZED"
              ? 401
              : 400
            : error.statusCode;
        const codes: Record<number, string> = {
          400: "INVALID_REQUEST",
          401: "UNAUTHORIZED",
          413: "PAYLOAD_TOO_LARGE",
          415: "UNSUPPORTED_MEDIA_TYPE",
          429: "RATE_LIMIT_EXCEEDED",
        };
        const code = codes[status ?? 500] ?? "INTERNAL_ERROR";
        const messages: Record<string, string> = {
          INVALID_REQUEST: "The request is invalid.",
          UNAUTHORIZED: "Authentication is required.",
          PAYLOAD_TOO_LARGE: "The request exceeds the input limit.",
          UNSUPPORTED_MEDIA_TYPE: "Content-Type must be application/json.",
          RATE_LIMIT_EXCEEDED: "Too many requests.",
          INTERNAL_ERROR: "An internal error occurred.",
        };
        void reply
          .code(codes[status ?? 500] ? status! : 500)
          .send({ error: { code, message: messages[code] } });
      },
    },
    async (request) => {
      const titles = [
        "Ligar para Acme Corporation",
        "Enviar WhatsApp para Beta Industries",
        "Visitar Gamma Solutions",
        "Enviar e-mail para Delta Retail",
        "Reunião com Acme Corporation",
        "Preparar proposta para Acme Corporation",
      ];
      const companies = [
        "Acme Corporation",
        "Beta Industries",
        "Gamma Solutions",
        "Delta Retail",
        "Acme Corporation",
        "Acme Corporation",
      ];
      return {
        data: {
          mock: true,
          referenceDateTime:
            request.body.referenceDateTime ?? new Date().toISOString(),
          timeZone: request.body.timeZone,
          tasks: taskTypes.map((type, index) => ({
            type,
            title: titles[index],
            companyName: companies[index],
            dueDate: null,
            dueTime: null,
            sourceText: "",
          })),
        },
      };
    },
  );
}
