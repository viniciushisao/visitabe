import { describe, expect, it } from "vitest";

import { buildApp } from "./app.js";
import type { AuthRepository } from "./auth/auth-repository.js";
import { AuthService } from "./auth/auth-service.js";
import { TokenService } from "./auth/token-service.js";
import type { ApiEnv } from "./config/env.js";

const authConfig = {
  issuer: "https://api.visita.test",
  audience: "visita-web",
  accessTokenTtlSeconds: 900,
  refreshTokenTtlSeconds: 2_592_000,
  jwtAlgorithm: "HS256",
  jwtSecret: "test-jwt-secret-with-at-least-thirty-two-characters",
  refreshTokenPepper: "test-refresh-pepper-with-at-least-thirty-two-characters",
} satisfies ApiEnv["auth"];

describe("buildApp", () => {
  it("does not register a root endpoint", async () => {
    const app = buildApp({ logger: false });

    await app.ready();

    expect(app.hasRoute({ method: "GET", url: "/" })).toBe(false);

    await app.close();
  });

  it("serves a health endpoint", async () => {
    const app = buildApp({ logger: false });

    const response = await app.inject({
      method: "GET",
      url: "/health",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });

    await app.close();
  });

  it("applies a default rate limit and security headers to every route", async () => {
    const app = buildApp({ logger: false });

    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.headers["x-ratelimit-limit"]).toBe("120");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBe("DENY");

    await app.close();
  });

  it("does not expose OpenAPI documentation unless enabled", async () => {
    const app = buildApp({ logger: false });

    const response = await app.inject({ method: "GET", url: "/openapi.json" });

    expect(response.statusCode).toBe(404);

    await app.close();
  });

  it("allows configured web origins through CORS", async () => {
    const app = buildApp({
      logger: false,
      webCorsOrigins: ["https://app.visita.test"],
    });

    const response = await app.inject({
      method: "OPTIONS",
      url: "/v1/auth/me",
      headers: {
        origin: "https://app.visita.test",
        "access-control-request-method": "GET",
      },
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBe(
      "https://app.visita.test",
    );
    expect(response.headers["access-control-allow-credentials"]).toBe("true");

    await app.close();
  });

  it("serves OpenAPI JSON for registered auth routes", async () => {
    const app = buildDocumentedAuthApp();

    const response = await app.inject({
      method: "GET",
      url: "/openapi.json",
    });
    const openApi = response.json<OpenApiDocument>();

    expect(response.statusCode).toBe(200);
    expect(openApi.openapi).toBe("3.0.3");
    expect(openApi.info.title).toBe("Visita API");
    expect(openApi.paths).toHaveProperty("/v1/auth/anonymous");
    expect(openApi.paths).toHaveProperty("/v1/auth/refresh");
    expect(openApi.paths).toHaveProperty("/v1/auth/me");
    expect(openApi.paths).toHaveProperty("/v1/auth/logout");
    expect(Object.keys(openApi.components.schemas)).toEqual(
      expect.arrayContaining([
        "AnonymousAuthBody",
        "AnonymousAuthResponse",
        "AuthErrorResponse",
        "AuthTokens",
        "AuthUser",
        "CurrentUser",
        "CurrentUserResponse",
        "RefreshAuthBody",
        "RefreshAuthResponse",
      ]),
    );
    expect(
      openApi.paths["/v1/auth/anonymous"]?.post?.requestBody?.content?.[
        "application/json"
      ]?.schema,
    ).toEqual({ $ref: "#/components/schemas/AnonymousAuthBody" });
    expect(
      openApi.paths["/v1/auth/anonymous"]?.post?.responses?.["201"]?.content?.[
        "application/json"
      ]?.schema,
    ).toEqual({ $ref: "#/components/schemas/AnonymousAuthResponse" });
    expect(openApi.paths["/v1/auth/me"]?.get?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(openApi.paths["/v1/auth/logout"]?.post?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(openApi.components.securitySchemes.bearerAuth).toMatchObject({
      type: "http",
      scheme: "bearer",
      bearerFormat: "JWT",
    });

    await app.close();
  });

  it("serves Swagger UI", async () => {
    const app = buildDocumentedAuthApp();

    const response = await app.inject({
      method: "GET",
      url: "/docs",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");

    await app.close();
  });

  it("does not serve OpenAPI routes when disabled", async () => {
    const app = buildDocumentedAuthApp({ openApi: { enabled: false } });

    const openApiResponse = await app.inject({
      method: "GET",
      url: "/openapi.json",
    });
    const docsResponse = await app.inject({
      method: "GET",
      url: "/docs",
    });

    expect(openApiResponse.statusCode).toBe(404);
    expect(docsResponse.statusCode).toBe(404);

    await app.close();
  });

  it("requires basic auth for protected OpenAPI routes", async () => {
    const app = buildDocumentedAuthApp({
      openApi: {
        enabled: true,
        basicAuth: {
          username: "docs",
          password: "test-docs-password",
        },
      },
    });

    const unauthorizedResponse = await app.inject({
      method: "GET",
      url: "/openapi.json",
    });
    const authorizedResponse = await app.inject({
      method: "GET",
      url: "/openapi.json",
      headers: {
        authorization: basicAuth("docs", "test-docs-password"),
      },
    });

    expect(unauthorizedResponse.statusCode).toBe(401);
    expect(unauthorizedResponse.headers["www-authenticate"]).toBe(
      'Basic realm="Visita API Docs"',
    );
    expect(authorizedResponse.statusCode).toBe(200);
    expect(authorizedResponse.json<OpenApiDocument>().openapi).toBe("3.0.3");

    await app.close();
  });

  it("requires basic auth for protected Swagger UI", async () => {
    const app = buildDocumentedAuthApp({
      openApi: {
        enabled: true,
        basicAuth: {
          username: "docs",
          password: "test-docs-password",
        },
      },
    });

    const unauthorizedResponse = await app.inject({
      method: "GET",
      url: "/docs",
    });
    const authorizedResponse = await app.inject({
      method: "GET",
      url: "/docs",
      headers: {
        authorization: basicAuth("docs", "test-docs-password"),
      },
    });

    expect(unauthorizedResponse.statusCode).toBe(401);
    expect(authorizedResponse.statusCode).toBe(200);
    expect(authorizedResponse.headers["content-type"]).toContain("text/html");

    await app.close();
  });
});

function buildDocumentedAuthApp(
  options: Parameters<typeof buildApp>[0] = {},
): ReturnType<typeof buildApp> {
  const tokenService = new TokenService(authConfig);
  const authService = new AuthService(unusedAuthRepository, tokenService);

  return buildApp({
    logger: false,
    authService,
    tokenService,
    openApi: { enabled: true },
    ...options,
  });
}

function basicAuth(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

const unusedAuthRepository: AuthRepository = {
  async createAnonymousSession() {
    throw new Error(
      "Auth repository should not be used by documentation tests.",
    );
  },
  async findRefreshTokenByHash() {
    throw new Error(
      "Auth repository should not be used by documentation tests.",
    );
  },
  async rotateRefreshToken() {
    throw new Error(
      "Auth repository should not be used by documentation tests.",
    );
  },
  async revokeTokenFamily() {
    throw new Error(
      "Auth repository should not be used by documentation tests.",
    );
  },
  async getCurrentUser() {
    throw new Error(
      "Auth repository should not be used by documentation tests.",
    );
  },
  async revokeSession() {
    throw new Error(
      "Auth repository should not be used by documentation tests.",
    );
  },
  // Treats every "ses_<name>" session as active and owned by "usr_<name>", so
  // task tests can mint access tokens without creating sessions first.
  async findSessionForAuthentication(sessionId) {
    return {
      session: {
        id: sessionId,
        userId: sessionId.replace(/^ses_/, "usr_"),
        tokenFamilyId: "rtf_test",
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
      },
      userStatus: "anonymous",
    };
  },
};

type OpenApiDocument = {
  openapi: string;
  info: {
    title: string;
  };
  components: {
    schemas: Record<string, unknown>;
    securitySchemes: Record<string, unknown>;
  };
  paths: Record<
    string,
    Record<
      string,
      {
        requestBody?: {
          content: Record<
            string,
            {
              schema: unknown;
            }
          >;
        };
        responses: Record<
          string,
          {
            content?: Record<
              string,
              {
                schema: unknown;
              }
            >;
          }
        >;
        security?: Array<Record<string, string[]>>;
      }
    >
  >;
};

describe("mock task extraction", () => {
  async function setup() {
    const app = buildDocumentedAuthApp();
    const token = await new TokenService(authConfig).createAccessToken(
      { userId: "usr_tasks", sessionId: "ses_tasks" },
      new Date(),
    );
    return { app, headers: { authorization: `Bearer ${token.accessToken}` } };
  }

  it("returns marked mock candidates and documents uppercase types", async () => {
    const { app, headers } = await setup();
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/tasks/extract",
        headers,
        payload: {
          message: "Some notes",
          timeZone: "America/Sao_Paulo",
          referenceDateTime: "2026-06-02T15:00:00Z",
        },
      });
      expect(response.statusCode).toBe(200);
      const data = response.json().data;
      expect(data).toMatchObject({
        mock: true,
        timeZone: "America/Sao_Paulo",
        referenceDateTime: "2026-06-02T15:00:00Z",
      });
      expect(data.tasks.map((task: { type: string }) => task.type)).toEqual([
        "CALL",
        "WHATSAPP",
        "VISIT",
        "EMAIL",
        "MEETING",
        "OTHER",
      ]);
      expect(
        data.tasks.every(
          (task: { sourceText: string; dueDate: unknown; dueTime: unknown }) =>
            task.sourceText === "" &&
            task.dueDate === null &&
            task.dueTime === null,
        ),
      ).toBe(true);
      const doc = (await app.inject("/openapi.json")).json();
      expect(doc.paths["/v1/tasks/extract"].post.security).toEqual([
        { bearerAuth: [] },
      ]);
      expect(
        doc.paths["/v1/tasks/extract"].post.responses["200"].content[
          "application/json"
        ].schema.properties.data.properties.tasks.items.properties.type.enum,
      ).toEqual(["CALL", "WHATSAPP", "VISIT", "EMAIL", "MEETING", "OTHER"]);
    } finally {
      await app.close();
    }
  });

  it.each([
    {},
    { message: "  ", timeZone: "UTC" },
    { message: 123, timeZone: "UTC" },
    { message: "notes", timeZone: "Invalid/Zone" },
    { message: "notes", timeZone: "UTC", userId: "someone" },
    {
      message: "notes",
      timeZone: "UTC",
      referenceDateTime: "2026-02-30T12:00:00Z",
    },
    {
      message: "notes",
      timeZone: "UTC",
      referenceDateTime: "2026-01-01T12:00:00",
    },
  ])("rejects invalid input without coercion: %j", async (payload) => {
    const { app, headers } = await setup();
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/tasks/extract",
        headers,
        payload,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe("INVALID_REQUEST");
    } finally {
      await app.close();
    }
  });

  it("enforces Unicode and body limits, parses errors, and requires JSON", async () => {
    const { app, headers } = await setup();
    try {
      const send = (message: string) =>
        app.inject({
          method: "POST",
          url: "/v1/tasks/extract",
          headers,
          payload: { message, timeZone: "UTC" },
        });
      const valid = await send("  " + "😀".repeat(20_000) + "  ");
      expect(valid.statusCode).toBe(200);
      expect(
        Number.isFinite(Date.parse(valid.json().data.referenceDateTime)),
      ).toBe(true);
      for (const message of ["😀".repeat(20_001), "x".repeat(128 * 1024)]) {
        const response = await send(message);
        expect(response.statusCode).toBe(413);
        expect(response.json().error.code).toBe("PAYLOAD_TOO_LARGE");
      }
      const malformed = await app.inject({
        method: "POST",
        url: "/v1/tasks/extract",
        headers: { ...headers, "content-type": "application/json" },
        payload: "{",
      });
      expect(malformed.statusCode).toBe(400);
      const unsupported = await app.inject({
        method: "POST",
        url: "/v1/tasks/extract",
        headers: { ...headers, "content-type": "application/xml" },
        payload: "<text/>",
      });
      expect(unsupported.statusCode).toBe(415);
    } finally {
      await app.close();
    }
  });

  it("rejects missing, malformed, and expired tokens", async () => {
    const { app } = await setup();
    try {
      const expired = await new TokenService(authConfig).createAccessToken(
        { userId: "usr_tasks", sessionId: "ses_tasks" },
        new Date("2000-01-01"),
      );
      for (const authorization of [
        undefined,
        "Bearer bad",
        `Bearer ${expired.accessToken}`,
      ]) {
        const response = await app.inject({
          method: "POST",
          url: "/v1/tasks/extract",
          headers: authorization ? { authorization } : {},
          payload: { message: "notes", timeZone: "UTC" },
        });
        expect(response.statusCode).toBe(401);
      }
    } finally {
      await app.close();
    }
  });

  it("limits requests by user while allowing another user", async () => {
    const { app, headers } = await setup();
    try {
      for (let i = 0; i < 10; i++) {
        expect(
          (
            await app.inject({
              method: "POST",
              url: "/v1/tasks/extract",
              headers,
              payload: { message: "notes", timeZone: "UTC" },
            })
          ).statusCode,
        ).toBe(200);
      }
      const blocked = await app.inject({
        method: "POST",
        url: "/v1/tasks/extract",
        headers,
        payload: { message: "notes", timeZone: "UTC" },
      });
      expect(blocked.statusCode).toBe(429);
      expect(blocked.headers["retry-after"]).toBeDefined();
      const other = await new TokenService(authConfig).createAccessToken(
        { userId: "usr_other", sessionId: "ses_other" },
        new Date(),
      );
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/v1/tasks/extract",
            headers: { authorization: `Bearer ${other.accessToken}` },
            payload: { message: "notes", timeZone: "UTC" },
          })
        ).statusCode,
      ).toBe(200);
    } finally {
      await app.close();
    }
  });
});
