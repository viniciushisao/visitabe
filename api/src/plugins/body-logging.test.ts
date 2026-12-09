import { Writable } from "node:stream";

import { describe, expect, it } from "vitest";

import { buildApp } from "../app.js";
import { isSensitiveKey, sanitizeForLog } from "./body-logging.js";

type LogLine = Record<string, unknown> & { httpBody?: string; msg?: string };

function buildLoggedApp(logHttpBodies = true) {
  const lines: LogLine[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      for (const line of chunk.toString().split("\n").filter(Boolean)) {
        lines.push(JSON.parse(line) as LogLine);
      }
      callback();
    },
  });
  const app = buildApp({
    logger: { level: "info", stream },
    logHttpBodies,
  });

  app.post("/echo", async (request) => ({ data: request.body }));
  app.get("/binary", async (_request, reply) =>
    reply.type("image/png").send(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  );

  return {
    app,
    lines,
    bodies: () => lines.filter((line) => line.httpBody),
    raw: () => JSON.stringify(lines),
  };
}

const refreshToken = "rt_" + "a1B2c3D4".repeat(8);
const accessToken =
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.c2lnbmF0dXJlLXZhbHVl";

describe("HTTP body logging", () => {
  it("logs nothing about bodies when disabled", async () => {
    const { app, bodies, raw } = buildLoggedApp(false);

    await app.inject({
      method: "POST",
      url: "/echo",
      payload: { refreshToken, note: "hello" },
    });

    expect(bodies()).toHaveLength(0);
    expect(raw()).not.toContain("hello");
    await app.close();
  });

  it("logs request and response bodies with secrets redacted", async () => {
    const { app, bodies, raw } = buildLoggedApp();

    const response = await app.inject({
      method: "POST",
      url: "/echo",
      headers: {
        authorization: `Bearer ${accessToken}`,
        cookie: "sid=secret-cookie",
      },
      payload: {
        refreshToken,
        password: "hunter2-password",
        platform: "web",
        nested: { access_token: accessToken, appVersion: "1.0.0" },
      },
    });

    expect(response.statusCode).toBe(200);
    // The client still receives the untouched payload.
    expect(response.json().data.refreshToken).toBe(refreshToken);

    const [requestLog, responseLog] = bodies();
    expect(requestLog).toMatchObject({
      httpBody: "request",
      method: "POST",
      url: "/echo",
      headers: { authorization: "[redacted]", cookie: "[redacted]" },
      body: {
        refreshToken: "[redacted]",
        password: "[redacted]",
        platform: "web",
        nested: { access_token: "[redacted]", appVersion: "1.0.0" },
      },
    });
    expect(responseLog).toMatchObject({
      httpBody: "response",
      statusCode: 200,
      body: { data: { refreshToken: "[redacted]", platform: "web" } },
    });

    const logged = raw();
    expect(logged).not.toContain(refreshToken);
    expect(logged).not.toContain(accessToken);
    expect(logged).not.toContain("hunter2-password");
    expect(logged).not.toContain("secret-cookie");
    await app.close();
  });

  it("masks personal data inside free text", async () => {
    const { app, bodies, raw } = buildLoggedApp();

    await app.inject({
      method: "POST",
      url: "/echo",
      payload: {
        message:
          "Call Ana at +55 11 98765-4321 or ana.souza@example.com, CPF 123.456.789-09, token " +
          accessToken,
        timeZone: "America/Sao_Paulo",
      },
    });

    const [requestLog] = bodies();
    const body = requestLog?.body as { message: string; timeZone: string };
    expect(body.timeZone).toBe("America/Sao_Paulo");
    expect(body.message).toContain("Call Ana at");
    expect(raw()).not.toContain("98765-4321");
    expect(raw()).not.toContain("ana.souza@example.com");
    expect(raw()).not.toContain("123.456.789-09");
    expect(raw()).not.toContain(accessToken);
    await app.close();
  });

  it("omits binary payloads and truncates large bodies", async () => {
    const { app, bodies } = buildLoggedApp();

    await app.inject({ method: "GET", url: "/binary" });
    await app.inject({
      method: "POST",
      url: "/echo",
      payload: { note: "word ".repeat(2_000) },
    });

    const responses = bodies().filter((line) => line.httpBody === "response");
    expect(responses[0]?.body).toBe("[omitted: image/png body, 4 bytes]");

    const truncated = responses[1]?.body as string;
    expect(truncated).toMatch(/\[truncated, \d+ chars total\]$/);
    expect(truncated.length).toBeLessThan(4_200);
    await app.close();
  });

  it("does not log documentation routes", async () => {
    const { app, bodies } = buildLoggedApp();

    await app.inject({ method: "GET", url: "/docs/static/index.html" });

    expect(bodies()).toHaveLength(0);
    await app.close();
  });
});

describe("sanitizeForLog", () => {
  it("recognizes sensitive key spellings", () => {
    for (const key of [
      "refreshToken",
      "refresh_token",
      "Authorization",
      "set-cookie",
      "x-api-key",
      "clientSecret",
      "email",
      "phoneNumber",
    ]) {
      expect(isSensitiveKey(key), key).toBe(true);
    }

    for (const key of ["platform", "appVersion", "timeZone", "status", "id"]) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
  });

  it("leaves identifiers and timestamps readable", () => {
    const value = {
      id: "550e8400-e29b-41d4-a716-446655440000",
      referenceDateTime: "2026-12-09T10:00:00.000-03:00",
      appVersion: "1.0.0",
      note: "port 3000, room 302",
    };

    expect(sanitizeForLog(value)).toEqual(value);
  });

  it("masks phone, card and document numbers", () => {
    expect(
      sanitizeForLog([
        "+55 11 98765-4321",
        "(11) 3456-7890",
        "4111 1111 1111 1111",
        "12.345.678/0001-95",
      ]),
    ).toEqual(["[phone]", "[phone]", "[number]", "[cnpj]"]);
  });

  it("caps depth and array length", () => {
    const deep = {
      a: { b: { c: { d: { e: { f: { g: { h: { i: 1 } } } } } } } },
    };
    expect(JSON.stringify(sanitizeForLog(deep))).toContain("[max depth]");

    const list = sanitizeForLog(Array.from({ length: 60 }, (_, i) => i));
    expect(list).toHaveLength(51);
    expect((list as unknown[])[50]).toBe("[10 more items]");
  });
});
