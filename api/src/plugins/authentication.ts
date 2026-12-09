import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { AuthError } from "../auth/auth-errors.js";
import type { AuthenticatedUser } from "../auth/auth-types.js";
import type { TokenService } from "../auth/token-service.js";

declare module "fastify" {
  interface FastifyInstance {
    authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void>;
  }

  interface FastifyRequest {
    user: AuthenticatedUser;
  }
}

export interface SessionVerifier {
  assertActiveSession(userId: string, sessionId: string): Promise<void>;
}

export async function registerAuthentication(
  app: FastifyInstance,
  tokenService: TokenService,
  sessionVerifier: SessionVerifier,
): Promise<void> {
  app.decorateRequest("user", undefined as unknown as AuthenticatedUser);
  app.decorate(
    "authenticate",
    async (request: FastifyRequest): Promise<void> => {
      const token = readBearerToken(request.headers.authorization);

      let verifiedToken;

      try {
        verifiedToken = await tokenService.verifyAccessToken(token);
      } catch {
        throw new AuthError("UNAUTHORIZED");
      }

      // Lets database or other unexpected failures surface as 500s, while a
      // revoked, expired or disabled session is rejected with 401.
      await sessionVerifier.assertActiveSession(
        verifiedToken.userId,
        verifiedToken.sessionId,
      );

      request.user = {
        userId: verifiedToken.userId,
        sessionId: verifiedToken.sessionId,
      };
    },
  );
}

function readBearerToken(authorizationHeader: string | undefined): string {
  if (!authorizationHeader) {
    throw new AuthError("UNAUTHORIZED");
  }

  const [scheme, token, extra] = authorizationHeader.split(" ");

  if (scheme !== "Bearer" || !token || extra) {
    throw new AuthError("UNAUTHORIZED");
  }

  return token;
}
