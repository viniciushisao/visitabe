import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import fastify, {
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";

import { registerTaskRoutes } from "./tasks/task-routes.js";

import { AuthError } from "./auth/auth-errors.js";
import { registerAuthRoutes } from "./auth/auth-routes.js";
import type { AuthService } from "./auth/auth-service.js";
import type { TokenService } from "./auth/token-service.js";
import { registerBodyLogging } from "./plugins/body-logging.js";
import { registerAuthentication } from "./plugins/authentication.js";
import { registerOpenApi, type OpenApiOptions } from "./plugins/openapi.js";

const defaultBodyLimitBytes = 16 * 1024;
const defaultRateLimitPerMinute = 120;

const clientErrorCodes: Record<number, { code: string; message: string }> = {
  400: { code: "INVALID_REQUEST", message: "The request is invalid." },
  404: { code: "NOT_FOUND", message: "The resource was not found." },
  405: { code: "METHOD_NOT_ALLOWED", message: "The method is not allowed." },
  413: {
    code: "PAYLOAD_TOO_LARGE",
    message: "The request exceeds the input limit.",
  },
  415: {
    code: "UNSUPPORTED_MEDIA_TYPE",
    message: "The content type is not supported.",
  },
};

export type OpenApiBuildOptions = OpenApiOptions & {
  enabled?: boolean;
};

export type BuildAppOptions = FastifyServerOptions & {
  authService?: AuthService;
  tokenService?: TokenService;
  openApi?: OpenApiBuildOptions;
  webCorsOrigins?: readonly string[];
  /**
   * Logs sanitized request and response bodies. Development only: loadEnv()
   * refuses LOG_HTTP_BODIES outside NODE_ENV=development.
   */
  logHttpBodies?: boolean;
};

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const {
    authService,
    tokenService,
    logger,
    openApi,
    webCorsOrigins,
    logHttpBodies,
    ...fastifyOptions
  } = options;

  if ((authService && !tokenService) || (!authService && tokenService)) {
    throw new Error("authService and tokenService must be provided together.");
  }

  const app = fastify({
    logger: logger ?? {
      level: process.env.LOG_LEVEL ?? "info",
      redact: {
        paths: [
          "req.headers.authorization",
          "request.headers.authorization",
          "req.headers.cookie",
          "request.headers.cookie",
        ],
        censor: "[redacted]",
      },
    },
    // Auth payloads are tiny; routes that need more (task extraction) raise
    // their own limit explicitly.
    bodyLimit: defaultBodyLimitBytes,
    ...fastifyOptions,
  });

  // Registered before any route so every route gets a default per-client
  // limit; auth and task routes override it with stricter settings.
  void app.register(rateLimit, {
    global: true,
    max: defaultRateLimitPerMinute,
    timeWindow: "1 minute",
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-frame-options", "DENY");

    // Tokens and user data must never be cached by browsers or proxies.
    if (request.url.startsWith("/v1/")) {
      reply.header("cache-control", "no-store");
    }

    return payload;
  });

  if (logHttpBodies) {
    registerBodyLogging(app);
  }

  if (webCorsOrigins?.length) {
    void app.register(cors, {
      origin: [...webCorsOrigins],
      credentials: true,
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["authorization", "content-type"],
    });
  }

  app.setErrorHandler(
    (
      error: Error & { statusCode?: number; validation?: unknown },
      request,
      reply,
    ) => {
      if (error.validation) {
        logAuthFailure(request, "INVALID_REQUEST");
        reply.code(400).send({
          error: {
            code: "INVALID_REQUEST",
            message: "The request is invalid.",
          },
        });
        return;
      }

      if (error.statusCode === 429) {
        logAuthFailure(request, "RATE_LIMIT_EXCEEDED");
        reply.code(429).send({
          error: {
            code: "RATE_LIMIT_EXCEEDED",
            message: "Too many requests.",
          },
        });
        return;
      }

      if (error instanceof AuthError) {
        logAuthFailure(request, error.code);
        reply.code(statusCodeForAuthError(error)).send({
          error: {
            code: error.code,
            message: error.message,
          },
        });
        return;
      }

      const clientErrorCode = clientErrorCodes[error.statusCode ?? 0];

      if (clientErrorCode) {
        logAuthFailure(request, clientErrorCode.code);
        reply.code(error.statusCode!).send({ error: clientErrorCode });
        return;
      }

      logAuthFailure(request, "INTERNAL_ERROR");
      // Log only the error class and code, not its message, so database
      // details or secrets inside exception text do not reach the logs.
      request.log.error(
        {
          requestId: request.id,
          errorName: error.name,
          errorCode: (error as { code?: unknown }).code,
        },
        "Unhandled request error.",
      );
      reply.code(500).send({
        error: {
          code: "INTERNAL_ERROR",
          message: "An internal error occurred.",
        },
      });
    },
  );

  // Routes are registered inside plugins so the rate limiter (loaded first)
  // applies to them.
  void app.register(async (healthApp) => {
    healthApp.get(
      "/health",
      {
        schema: {
          summary: "Check API health",
          response: {
            200: {
              type: "object",
              required: ["status"],
              additionalProperties: false,
              properties: {
                status: { type: "string", enum: ["ok"] },
              },
            },
          },
        },
      },
      async () => ({ status: "ok" }),
    );
  });

  if (openApi?.enabled ?? false) {
    registerOpenApi(app, openApi);
  }

  if (authService && tokenService) {
    void app.register(async (authApp) => {
      await registerAuthentication(authApp, tokenService, authService);
      await registerAuthRoutes(authApp, authService);
      await registerTaskRoutes(authApp);
    });
  }

  return app;
}

function logAuthFailure(request: FastifyRequest, code: string): void {
  if (!request.url.startsWith("/v1/auth/")) {
    return;
  }

  request.log.warn(
    {
      authEvent: "auth.request.failed",
      result: "failure",
      requestId: request.id,
      userId: request.user?.userId,
      sessionId: request.user?.sessionId,
      failureCode: code,
      timestamp: new Date().toISOString(),
    },
    "Authentication event.",
  );
}

function statusCodeForAuthError(error: AuthError): number {
  switch (error.code) {
    case "INVALID_REQUEST":
      return 400;
    case "RATE_LIMIT_EXCEEDED":
      return 429;
    case "INTERNAL_ERROR":
      return 500;
    default:
      return 401;
  }
}
