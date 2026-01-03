import { Hono } from "hono";
import type { RegistrationResponseJSON, AuthenticationResponseJSON } from "@simplewebauthn/server";
import {
  generatePasskeyRegistrationOptions,
  verifyPasskeyRegistration,
  generatePasskeyAuthenticationOptions,
  verifyPasskeyAuthentication,
  validateSession,
  deleteSession,
  createApiKey,
  listApiKeys,
  deleteApiKey,
  getSessionCookie,
  createSessionCookie,
  deleteSessionCookie,
} from "../lib/auth";

const app = new Hono<{ Bindings: CloudflareBindings }>();

// GET /auth/session - Get current session
app.get("/session", async (c) => {
  const token = getSessionCookie(c.req.raw);
  if (!token) {
    return c.json({ user: null }, 200);
  }

  const result = await validateSession(c.env, token);
  if (!result) {
    return c.json({ user: null }, 200);
  }

  return c.json({ user: result.user }, 200);
});

// POST /auth/register/options - Get passkey registration options
app.post("/register/options", async (c) => {
  const result = await generatePasskeyRegistrationOptions(c.req.raw, c.env);
  return c.json({
    options: result.options,
    challengeId: result.challengeId,
    userId: result.userId,
  });
});

// POST /auth/register/verify - Verify passkey registration
app.post("/register/verify", async (c) => {
  const body = await c.req.json<{
    challengeId: string;
    userId: string;
    response: RegistrationResponseJSON;
  }>();

  try {
    const result = await verifyPasskeyRegistration(
      c.req.raw,
      c.env,
      body.challengeId,
      body.userId,
      body.response
    );

    const cookie = createSessionCookie(result.session.token, result.session.expiresAt);
    c.header("Set-Cookie", cookie);

    return c.json({ success: true, userId: result.userId });
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
});

// POST /auth/login/options - Get passkey authentication options
app.post("/login/options", async (c) => {
  const result = await generatePasskeyAuthenticationOptions(c.req.raw, c.env);
  return c.json({
    options: result.options,
    challengeId: result.challengeId,
  });
});

// POST /auth/login/verify - Verify passkey authentication
app.post("/login/verify", async (c) => {
  const body = await c.req.json<{
    challengeId: string;
    response: AuthenticationResponseJSON;
  }>();

  try {
    const result = await verifyPasskeyAuthentication(
      c.req.raw,
      c.env,
      body.challengeId,
      body.response
    );

    const cookie = createSessionCookie(result.session.token, result.session.expiresAt);
    c.header("Set-Cookie", cookie);

    return c.json({ success: true, userId: result.userId });
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
});

// POST /auth/logout - Logout
app.post("/logout", async (c) => {
  const token = getSessionCookie(c.req.raw);
  if (token) {
    await deleteSession(c.env, token);
  }

  c.header("Set-Cookie", deleteSessionCookie());
  return c.json({ success: true });
});

// GET /auth/api-keys - List API keys
app.get("/api-keys", async (c) => {
  const token = getSessionCookie(c.req.raw);
  if (!token) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const session = await validateSession(c.env, token);
  if (!session) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const keys = await listApiKeys(c.env, session.user.id);
  return c.json(keys);
});

// POST /auth/api-keys - Create API key
app.post("/api-keys", async (c) => {
  const token = getSessionCookie(c.req.raw);
  if (!token) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const session = await validateSession(c.env, token);
  if (!session) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const body = await c.req.json<{ name?: string }>();
  const key = await createApiKey(c.env, session.user.id, body.name);
  return c.json(key);
});

// DELETE /auth/api-keys/:id - Delete API key
app.delete("/api-keys/:id", async (c) => {
  const token = getSessionCookie(c.req.raw);
  if (!token) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const session = await validateSession(c.env, token);
  if (!session) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const keyId = c.req.param("id");
  try {
    await deleteApiKey(c.env, session.user.id, keyId);
    return c.json({ success: true });
  } catch (error) {
    return c.json({ error: (error as Error).message }, 400);
  }
});

export default app;