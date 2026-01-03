import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import { drizzle } from "drizzle-orm/d1";
import { eq, and, gt } from "drizzle-orm";
import * as schema from "../db/schema";

// Configuration
const RP_NAME = "Scanned Mail";
const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

// Helper functions
function generateId(): string {
  return crypto.randomUUID();
}

async function hashString(str: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(str);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Base64 utilities for Cloudflare Workers (no Buffer available)
function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function getRpId(request: Request): string {
  const url = new URL(request.url);
  return url.hostname;
}

function getOrigin(request: Request): string {
  const url = new URL(request.url);
  return url.origin;
}

// Database helper
function getDb(env: CloudflareBindings) {
  return drizzle(env.DATABASE, { schema });
}

// Passkey Registration
export async function generatePasskeyRegistrationOptions(
  request: Request,
  env: CloudflareBindings,
) {
  const db = getDb(env);
  const rpId = getRpId(request);

  // Generate a new user ID for registration
  const userId = generateId();

  // Convert userId to Uint8Array with explicit ArrayBuffer type
  const userIdBytes = new TextEncoder().encode(userId);
  const userIdBuffer = userIdBytes.buffer.slice(
    userIdBytes.byteOffset,
    userIdBytes.byteOffset + userIdBytes.byteLength,
  ) as ArrayBuffer;
  const userIdArray = new Uint8Array(userIdBuffer);

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: rpId,
    userID: userIdArray as Uint8Array<ArrayBuffer>,
    userName: `user-${userId.slice(0, 8)}`,
    userDisplayName: `User ${userId.slice(0, 8)}`,
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "preferred",
    },
  });

  // Store challenge temporarily
  const challengeId = generateId();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

  await db.insert(schema.challenges).values({
    id: challengeId,
    challenge: options.challenge,
    userId: userId,
    expiresAt,
  });

  return {
    options,
    challengeId,
    userId,
  };
}

export async function verifyPasskeyRegistration(
  request: Request,
  env: CloudflareBindings,
  challengeId: string,
  userId: string,
  response: RegistrationResponseJSON,
) {
  const db = getDb(env);
  const rpId = getRpId(request);
  const origin = getOrigin(request);

  // Get and validate challenge
  const [challengeRecord] = await db
    .select()
    .from(schema.challenges)
    .where(
      and(
        eq(schema.challenges.id, challengeId),
        gt(schema.challenges.expiresAt, new Date()),
      ),
    );

  if (!challengeRecord) {
    throw new Error("Challenge not found or expired");
  }

  // Verify registration
  const verification = await verifyRegistrationResponse({
    response,
    expectedChallenge: challengeRecord.challenge,
    expectedOrigin: origin,
    expectedRPID: rpId,
    requireUserVerification: false,
  });

  if (!verification.verified || !verification.registrationInfo) {
    throw new Error("Registration verification failed");
  }

  const { credential } = verification.registrationInfo;

  // Create user
  await db.insert(schema.users).values({
    id: userId,
  });

  // Store passkey
  const passkeyId = generateId();
  await db.insert(schema.passkeys).values({
    id: passkeyId,
    userId: userId,
    credentialId: credential.id,
    publicKey: uint8ArrayToBase64(credential.publicKey),
    counter: credential.counter,
    transports: JSON.stringify(response.response.transports || []),
  });

  // Delete challenge
  await db
    .delete(schema.challenges)
    .where(eq(schema.challenges.id, challengeId));

  // Create session
  const session = await createSession(env, userId);

  return { userId, session };
}

// Passkey Authentication
export async function generatePasskeyAuthenticationOptions(
  request: Request,
  env: CloudflareBindings,
) {
  const db = getDb(env);
  const rpId = getRpId(request);

  const options = await generateAuthenticationOptions({
    rpID: rpId,
    userVerification: "preferred",
    // Don't specify allowCredentials - let the browser show all available passkeys
  });

  // Store challenge temporarily
  const challengeId = generateId();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

  await db.insert(schema.challenges).values({
    id: challengeId,
    challenge: options.challenge,
    expiresAt,
  });

  return {
    options,
    challengeId,
  };
}

export async function verifyPasskeyAuthentication(
  request: Request,
  env: CloudflareBindings,
  challengeId: string,
  response: AuthenticationResponseJSON,
) {
  const db = getDb(env);
  const rpId = getRpId(request);
  const origin = getOrigin(request);

  // Get and validate challenge
  const [challengeRecord] = await db
    .select()
    .from(schema.challenges)
    .where(
      and(
        eq(schema.challenges.id, challengeId),
        gt(schema.challenges.expiresAt, new Date()),
      ),
    );

  if (!challengeRecord) {
    throw new Error("Challenge not found or expired");
  }

  // Find passkey by credential ID
  const [passkey] = await db
    .select()
    .from(schema.passkeys)
    .where(eq(schema.passkeys.credentialId, response.id));

  if (!passkey) {
    throw new Error("Passkey not found");
  }

  // Verify authentication
  const verification = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challengeRecord.challenge,
    expectedOrigin: origin,
    expectedRPID: rpId,
    credential: {
      id: passkey.credentialId,
      publicKey: base64ToUint8Array(passkey.publicKey),
      counter: passkey.counter,
      transports: passkey.transports
        ? JSON.parse(passkey.transports)
        : undefined,
    },
    requireUserVerification: false,
  });

  if (!verification.verified) {
    throw new Error("Authentication verification failed");
  }

  // Update counter
  await db
    .update(schema.passkeys)
    .set({ counter: verification.authenticationInfo.newCounter })
    .where(eq(schema.passkeys.id, passkey.id));

  // Delete challenge
  await db
    .delete(schema.challenges)
    .where(eq(schema.challenges.id, challengeId));

  // Create session
  const session = await createSession(env, passkey.userId);

  return { userId: passkey.userId, session };
}

// Session Management
export async function createSession(env: CloudflareBindings, userId: string) {
  const db = getDb(env);
  const token = generateToken();
  const id = generateId();
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);

  await db.insert(schema.sessions).values({
    id,
    token,
    userId,
    expiresAt,
  });

  return { id, token, expiresAt };
}

export async function validateSession(env: CloudflareBindings, token: string) {
  const db = getDb(env);

  const [session] = await db
    .select({
      session: schema.sessions,
      user: schema.users,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.sessions.userId, schema.users.id))
    .where(
      and(
        eq(schema.sessions.token, token),
        gt(schema.sessions.expiresAt, new Date()),
      ),
    );

  if (!session) {
    return null;
  }

  return {
    session: session.session,
    user: session.user,
  };
}

export async function deleteSession(env: CloudflareBindings, token: string) {
  const db = getDb(env);
  await db.delete(schema.sessions).where(eq(schema.sessions.token, token));
}

// API Key Management
export async function createApiKey(
  env: CloudflareBindings,
  userId: string,
  name?: string,
) {
  const db = getDb(env);
  const rawKey = `sk_${generateToken()}`;
  const keyHash = await hashString(rawKey);
  const keyPrefix = rawKey.slice(0, 10);
  const id = generateId();

  await db.insert(schema.apiKeys).values({
    id,
    userId,
    keyHash,
    keyPrefix,
    name: name || "Default Key",
  });

  // Return the raw key only once - it can't be retrieved later
  return { id, key: rawKey, keyPrefix, name: name || "Default Key" };
}

export async function validateApiKey(env: CloudflareBindings, rawKey: string) {
  const db = getDb(env);
  const keyHash = await hashString(rawKey);

  const [apiKey] = await db
    .select({
      apiKey: schema.apiKeys,
      user: schema.users,
    })
    .from(schema.apiKeys)
    .innerJoin(schema.users, eq(schema.apiKeys.userId, schema.users.id))
    .where(eq(schema.apiKeys.keyHash, keyHash));

  if (!apiKey) {
    return null;
  }

  return {
    apiKey: apiKey.apiKey,
    user: apiKey.user,
  };
}

export async function listApiKeys(env: CloudflareBindings, userId: string) {
  const db = getDb(env);

  const keys = await db
    .select({
      id: schema.apiKeys.id,
      keyPrefix: schema.apiKeys.keyPrefix,
      name: schema.apiKeys.name,
      createdAt: schema.apiKeys.createdAt,
    })
    .from(schema.apiKeys)
    .where(eq(schema.apiKeys.userId, userId));

  return keys;
}

export async function deleteApiKey(
  env: CloudflareBindings,
  userId: string,
  keyId: string,
) {
  const db = getDb(env);

  // Verify ownership
  const [key] = await db
    .select()
    .from(schema.apiKeys)
    .where(
      and(eq(schema.apiKeys.id, keyId), eq(schema.apiKeys.userId, userId)),
    );

  if (!key) {
    throw new Error("API key not found");
  }

  await db.delete(schema.apiKeys).where(eq(schema.apiKeys.id, keyId));
}

// Cookie helpers
export const SESSION_COOKIE_NAME = "session";

export function getSessionCookie(request: Request): string | null {
  const cookieHeader = request.headers.get("Cookie");
  if (!cookieHeader) return null;

  const cookies = cookieHeader.split(";").map((c) => c.trim());
  for (const cookie of cookies) {
    const [name, value] = cookie.split("=");
    if (name === SESSION_COOKIE_NAME) {
      return value;
    }
  }
  return null;
}

export function createSessionCookie(token: string, expiresAt: Date): string {
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${expiresAt.toUTCString()}`;
}

export function deleteSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}
