import { Hono } from "hono";
import { drizzle } from "drizzle-orm/d1";
import { eq, desc, like, and, lt } from "drizzle-orm";
import { letters } from "../db/schema";
import { apiKeyAuth, sessionAuth, combinedAuth } from "../middleware/auth";
import type { LetterProcessingMessage } from "../queue";

const app = new Hono<{ Bindings: CloudflareBindings }>();

// Upload new mail (API key auth only - from Pi)
app.post("/", apiKeyAuth, async (c) => {
  const userId = c.get("userId");

  const formData = await c.req.formData();
  const file = formData.get("file") as File | null;

  if (!file) {
    return c.json({ error: "No file provided" }, 400);
  }

  if (!file.name.toLowerCase().endsWith(".pdf")) {
    return c.json({ error: "File must be a PDF" }, 400);
  }

  const db = drizzle(c.env.DATABASE);
  const letterId = crypto.randomUUID();
  const fileBucketKey = `${userId}/${letterId}.pdf`;

  // Store PDF in R2
  const fileBuffer = await file.arrayBuffer();
  await c.env.SCANNED_MAIL_BUCKET.put(fileBucketKey, fileBuffer, {
    httpMetadata: { contentType: "application/pdf" },
  });

  // Create letter record with processing status
  await db.insert(letters).values({
    id: letterId,
    userId,
    fileBucketKey,
    status: "processing",
  });

  // Enqueue task for async processing
  const message: LetterProcessingMessage = {
    letterId,
    userId,
    fileBucketKey,
  };

  await c.env.LETTER_PROCESSING_QUEUE.send(message);
  console.log(`[MAIL] Enqueued letter ${letterId} for processing`);

  return c.json({ success: true, letterId });
});

// List mail with pagination and search (session auth)
app.get("/", sessionAuth, async (c) => {
  const userId = c.get("userId");
  const db = drizzle(c.env.DATABASE);

  const query = c.req.query("q");
  const cursor = c.req.query("cursor");
  const limit = Math.min(parseInt(c.req.query("limit") || "20"), 50);

  let conditions = [eq(letters.userId, userId)];

  if (query) {
    conditions.push(like(letters.fullText, `%${query}%`));
  }

  if (cursor) {
    conditions.push(lt(letters.createdAt, new Date(parseInt(cursor))));
  }

  const results = await db
    .select()
    .from(letters)
    .where(and(...conditions))
    .orderBy(desc(letters.createdAt))
    .limit(limit + 1);

  const hasMore = results.length > limit;
  const items = results.slice(0, limit).map((letter) => ({
    id: letter.id,
    status: letter.status,
    thumbnailUrl: letter.thumbnailBucketKey
      ? `/mail/${letter.id}/thumbnail`
      : null,
    subject: letter.subject,
    summary: letter.summary,
    category: letter.category,
    sender: letter.sender,
    urgency: letter.urgency,
    actionRequired: letter.actionRequired,
    dueDate: letter.dueDate?.getTime() || null,
    createdAt: letter.createdAt?.getTime(),
  }));

  const nextCursor =
    hasMore && items.length > 0
      ? items[items.length - 1].createdAt?.toString()
      : null;

  return c.json({ items, hasMore, nextCursor });
});

// Get single letter details
app.get("/:id", sessionAuth, async (c) => {
  const userId = c.get("userId");
  const letterId = c.req.param("id");
  const db = drizzle(c.env.DATABASE);

  const [letter] = await db
    .select()
    .from(letters)
    .where(and(eq(letters.id, letterId), eq(letters.userId, userId)))
    .limit(1);

  if (!letter) {
    return c.json({ error: "Letter not found" }, 404);
  }

  return c.json({
    id: letter.id,
    status: letter.status,
    thumbnailUrl: letter.thumbnailBucketKey
      ? `/mail/${letter.id}/thumbnail`
      : null,
    pdfUrl: `/mail/${letter.id}/pdf`,
    subject: letter.subject,
    summary: letter.summary,
    category: letter.category,
    sender: letter.sender,
    urgency: letter.urgency,
    actionRequired: letter.actionRequired,
    dueDate: letter.dueDate?.getTime() || null,
    fullText: letter.fullText,
    createdAt: letter.createdAt?.getTime(),
  });
});

// Get PDF with aggressive caching
app.get("/:id/pdf", combinedAuth, async (c) => {
  const userId = c.get("userId");
  const letterId = c.req.param("id");
  const db = drizzle(c.env.DATABASE);

  const [letter] = await db
    .select()
    .from(letters)
    .where(and(eq(letters.id, letterId), eq(letters.userId, userId)))
    .limit(1);

  if (!letter) {
    return c.json({ error: "Letter not found" }, 404);
  }

  const object = await c.env.SCANNED_MAIL_BUCKET.get(letter.fileBucketKey);
  if (!object) {
    return c.json({ error: "PDF not found" }, 404);
  }

  return new Response(object.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Content-Disposition": `inline; filename="${letterId}.pdf"`,
    },
  });
});

// Get thumbnail with aggressive caching
app.get("/:id/thumbnail", combinedAuth, async (c) => {
  const userId = c.get("userId");
  const letterId = c.req.param("id");
  const db = drizzle(c.env.DATABASE);

  const [letter] = await db
    .select()
    .from(letters)
    .where(and(eq(letters.id, letterId), eq(letters.userId, userId)))
    .limit(1);

  if (!letter || !letter.thumbnailBucketKey) {
    return c.json({ error: "Thumbnail not found" }, 404);
  }

  const object = await c.env.SCANNED_MAIL_BUCKET.get(letter.thumbnailBucketKey);
  if (!object) {
    return c.json({ error: "Thumbnail not found" }, 404);
  }

  return new Response(object.body, {
    headers: {
      "Content-Type": "image/webp",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
});

// Delete mail
app.delete("/:id", sessionAuth, async (c) => {
  const userId = c.get("userId");
  const letterId = c.req.param("id");
  const db = drizzle(c.env.DATABASE);

  const [letter] = await db
    .select()
    .from(letters)
    .where(and(eq(letters.id, letterId), eq(letters.userId, userId)))
    .limit(1);

  if (!letter) {
    return c.json({ error: "Letter not found" }, 404);
  }

  // Delete from R2
  await c.env.SCANNED_MAIL_BUCKET.delete(letter.fileBucketKey);
  if (letter.thumbnailBucketKey) {
    await c.env.SCANNED_MAIL_BUCKET.delete(letter.thumbnailBucketKey);
  }

  // Delete from D1
  await db.delete(letters).where(eq(letters.id, letterId));

  return c.json({ success: true });
});

export default app;
