import { createMiddleware } from "hono/factory";
import { validateSession, validateApiKey, getSessionCookie } from "../lib/auth";

export type AuthContext = {
  userId: string;
  apiKeyId?: string;
};

export type AuthVariables = {
  userId: string;
  apiKeyId?: string;
};

/**
 * API key only middleware for endpoints that require API key authentication.
 */
export const apiKeyAuth = createMiddleware<{
  Bindings: CloudflareBindings;
  Variables: AuthVariables;
}>(async (c, next) => {
  const authHeader = c.req.header("Authorization");

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return c.json({ error: "Missing or invalid Authorization header" }, 401);
  }

  const key = authHeader.replace("Bearer ", "");
  const result = await validateApiKey(c.env, key);

  if (!result) {
    return c.json({ error: "Invalid API key" }, 401);
  }

  c.set("userId", result.user.id);
  c.set("apiKeyId", result.apiKey.id);

  return next();
});

/**
 * Session only middleware for endpoints that require session authentication.
 */
export const sessionAuth = createMiddleware<{
  Bindings: CloudflareBindings;
  Variables: AuthVariables;
}>(async (c, next) => {
  const token = getSessionCookie(c.req.raw);
  if (!token) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const session = await validateSession(c.env, token);
  if (!session) {
    return c.json({ error: "Invalid session" }, 401);
  }

  c.set("userId", session.user.id);
  return next();
});

/**
 * Combined auth middleware that accepts either session or API key authentication.
 */
export const combinedAuth = createMiddleware<{
  Bindings: CloudflareBindings;
  Variables: AuthVariables;
}>(async (c, next) => {
  // First, try session auth
  const token = getSessionCookie(c.req.raw);
  if (token) {
    const session = await validateSession(c.env, token);
    if (session) {
      c.set("userId", session.user.id);
      return next();
    }
  }

  // If no session, try API key auth
  const authHeader = c.req.header("Authorization");

  if (authHeader?.startsWith("Bearer ")) {
    const key = authHeader.replace("Bearer ", "");
    const result = await validateApiKey(c.env, key);

    if (result) {
      c.set("userId", result.user.id);
      c.set("apiKeyId", result.apiKey.id);
      return next();
    }
  }

  return c.json({ error: "Unauthorized" }, 401);
});
