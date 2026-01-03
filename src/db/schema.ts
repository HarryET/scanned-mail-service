import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

// Users table
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
});

// Passkeys table for WebAuthn credentials
export const passkeys = sqliteTable(
  "passkeys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    credentialId: text("credential_id").notNull().unique(),
    publicKey: text("public_key").notNull(),
    counter: integer("counter").notNull().default(0),
    transports: text("transports"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
  },
  (table) => [
    index("passkeys_userId_idx").on(table.userId),
    index("passkeys_credentialId_idx").on(table.credentialId),
  ]
);

// Sessions table
export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
  },
  (table) => [
    // Note: token already has implicit index from unique() constraint
    index("sessions_userId_idx").on(table.userId),
  ]
);

// Challenges table for WebAuthn
export const challenges = sqliteTable(
  "challenges",
  {
    id: text("id").primaryKey(),
    challenge: text("challenge").notNull(),
    userId: text("user_id"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("challenges_expiresAt_idx").on(table.expiresAt),
  ]
);

// API Keys table
export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    keyHash: text("key_hash").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    name: text("name"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
  },
  (table) => [
    index("apiKeys_userId_idx").on(table.userId),
    index("apiKeys_keyHash_idx").on(table.keyHash),
  ]
);

// Letters table - with status for container processing
export const letters = sqliteTable(
  "letters",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    fileBucketKey: text("file_bucket_key").notNull(),
    thumbnailBucketKey: text("thumbnail_bucket_key"), // nullable - set by container
    fullText: text("full_text"), // nullable - set by container
    status: text("status", { enum: ["processing", "ready", "failed"] })
      .notNull()
      .default("processing"),
    // AI-extracted fields
    subject: text("subject"), // Title of the letter e.g. "New Auto Loan"
    summary: text("summary"), // AI overview of the letter content
    category: text("category", {
      enum: [
        "bill",
        "statement",
        "notification",
        "personal",
        "legal",
        "medical",
        "government",
        "marketing",
        "financial",
        "insurance",
        "other",
      ],
    }),
    sender: text("sender"), // Who sent the letter
    urgency: text("urgency", { enum: ["low", "medium", "high", "critical"] }),
    actionRequired: integer("action_required", { mode: "boolean" }),
    dueDate: integer("due_date", { mode: "timestamp_ms" }), // Any deadline mentioned
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`),
  },
  (table) => [
    index("letters_userId_createdAt_idx").on(table.userId, table.createdAt),
    index("letters_status_idx").on(table.status),
    index("letters_category_idx").on(table.category),
    index("letters_urgency_idx").on(table.urgency),
  ]
);