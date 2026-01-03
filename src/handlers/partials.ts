import { Hono } from "hono";
import { drizzle } from "drizzle-orm/d1";
import { eq, desc, like, and, lt } from "drizzle-orm";
import { letters } from "../db/schema";
import { sessionAuth } from "../middleware/auth";

const app = new Hono<{ Bindings: CloudflareBindings }>();

// Helper to escape HTML
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// Helper to format date
function formatDate(date: Date | null): string {
  if (!date) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

// Helper to get urgency color class
function getUrgencyClass(urgency: string | null): string {
  switch (urgency) {
    case "critical":
      return "urgency-critical";
    case "high":
      return "urgency-high";
    case "medium":
      return "urgency-medium";
    default:
      return "urgency-low";
  }
}

// Helper to get category label
function getCategoryLabel(category: string | null): string {
  if (!category) return "";
  return category.charAt(0).toUpperCase() + category.slice(1);
}

// Render a single letter card
function renderLetterCard(letter: {
  id: string;
  status: string | null;
  thumbnailBucketKey: string | null;
  subject: string | null;
  summary: string | null;
  category: string | null;
  sender: string | null;
  urgency: string | null;
  actionRequired: boolean | null;
  dueDate: Date | null;
  createdAt: Date | null;
}): string {
  const thumbnailUrl = letter.thumbnailBucketKey
    ? `/mail/${letter.id}/thumbnail`
    : "";
  const subject = letter.subject || "Untitled";
  const sender = letter.sender || "Unknown sender";
  const category = getCategoryLabel(letter.category);
  const urgencyClass = getUrgencyClass(letter.urgency);
  const dateStr = formatDate(letter.createdAt);
  const isProcessing = letter.status === "processing";

  return `
    <article class="letter-card ${urgencyClass}" hx-get="/partials/letter/${letter.id}" hx-target="#main-content" hx-push-url="/letter/${letter.id}">
      <div class="letter-thumbnail">
        ${
          thumbnailUrl
            ? `<img src="${thumbnailUrl}" alt="" loading="lazy">`
            : `<div class="letter-placeholder">${isProcessing ? '<div class="spinner"></div>' : ""}</div>`
        }
        ${letter.actionRequired ? '<span class="action-badge">Action Required</span>' : ""}
      </div>
      <div class="letter-info">
        <h3 class="letter-subject">${escapeHtml(subject)}</h3>
        <p class="letter-sender">${escapeHtml(sender)}</p>
        <div class="letter-meta">
          ${category ? `<span class="letter-category">${escapeHtml(category)}</span>` : ""}
          <span class="letter-date">${dateStr}</span>
        </div>
      </div>
    </article>
  `;
}

// GET /partials/letters - Returns HTML fragment of letter grid
app.get("/letters", sessionAuth, async (c) => {
  const userId = c.get("userId");
  const db = drizzle(c.env.DATABASE);

  const query = c.req.query("q");
  const cursor = c.req.query("cursor");
  const limit = Math.min(parseInt(c.req.query("limit") || "20"), 50);

  const conditions = [eq(letters.userId, userId)];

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
  const items = results.slice(0, limit);

  if (items.length === 0 && !cursor) {
    return c.html(`
      <div class="empty-state">
        <p>No mail found.</p>
      </div>
    `);
  }

  const cardsHtml = items.map(renderLetterCard).join("");

  const nextCursor =
    hasMore && items.length > 0
      ? items[items.length - 1].createdAt?.getTime().toString()
      : null;

  const loadMoreHtml = nextCursor
    ? `
      <div id="load-more" hx-get="/partials/letters?cursor=${nextCursor}${query ? `&q=${encodeURIComponent(query)}` : ""}" 
           hx-trigger="revealed" hx-swap="outerHTML">
        <div class="loading-indicator">
          <div class="spinner"></div>
        </div>
      </div>
    `
    : "";

  // If this is a pagination request (has cursor), just return cards + load more
  if (cursor) {
    return c.html(cardsHtml + loadMoreHtml);
  }

  // Otherwise return the full grid wrapper
  return c.html(`
    <div class="letters-grid">
      ${cardsHtml}
      ${loadMoreHtml}
    </div>
  `);
});

// GET /partials/letter/:id - Returns HTML fragment of letter detail
app.get("/letter/:id", sessionAuth, async (c) => {
  const userId = c.get("userId");
  const letterId = c.req.param("id");
  const db = drizzle(c.env.DATABASE);

  const [letter] = await db
    .select()
    .from(letters)
    .where(and(eq(letters.id, letterId), eq(letters.userId, userId)))
    .limit(1);

  if (!letter) {
    return c.html(`
      <div class="error-state">
        <p>Letter not found.</p>
        <a href="/" hx-get="/partials/letters" hx-target="#main-content" hx-push-url="/">Back to inbox</a>
      </div>
    `);
  }

  const subject = letter.subject || "Untitled";
  const sender = letter.sender || "Unknown sender";
  const summary = letter.summary || "";
  const category = getCategoryLabel(letter.category);
  const urgencyClass = getUrgencyClass(letter.urgency);
  const dateStr = formatDate(letter.createdAt);
  const dueDateStr = letter.dueDate ? formatDate(letter.dueDate) : null;
  const pdfUrl = `/mail/${letter.id}/pdf`;

  return c.html(`
    <div class="letter-detail">
      <header class="detail-header">
        <button class="back-btn" hx-get="/partials/letters" hx-target="#main-content" hx-push-url="/">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M19 12H5M12 19l-7-7 7-7"/>
          </svg>
          Back
        </button>
        <button class="delete-btn" hx-delete="/mail/${letter.id}" hx-confirm="Delete this letter?" hx-target="#main-content" hx-push-url="/">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6h14z"/>
          </svg>
          Delete
        </button>
      </header>

      <div class="detail-content">
        <div class="detail-info">
          <div class="detail-title-row">
            <h1 class="detail-subject">${escapeHtml(subject)}</h1>
            <span class="urgency-indicator ${urgencyClass}">${letter.urgency || "low"}</span>
          </div>
          
          <div class="detail-meta">
            <span class="detail-sender">${escapeHtml(sender)}</span>
            ${category ? `<span class="detail-category">${escapeHtml(category)}</span>` : ""}
            <span class="detail-date">${dateStr}</span>
          </div>

          ${letter.actionRequired ? '<div class="action-required-banner">Action Required</div>' : ""}
          
          ${dueDateStr ? `<div class="due-date-banner">Due: ${dueDateStr}</div>` : ""}

          ${
            summary
              ? `
            <div class="detail-summary">
              <h2>Summary</h2>
              <p>${escapeHtml(summary)}</p>
            </div>
          `
              : ""
          }
        </div>

        <div class="detail-pdf">
          <iframe src="${pdfUrl}" title="PDF Viewer"></iframe>
        </div>
      </div>
    </div>
  `);
});

// Handle delete and return to list
app.delete("/letter/:id", sessionAuth, async (c) => {
  const userId = c.get("userId");
  const letterId = c.req.param("id");
  const db = drizzle(c.env.DATABASE);

  const [letter] = await db
    .select()
    .from(letters)
    .where(and(eq(letters.id, letterId), eq(letters.userId, userId)))
    .limit(1);

  if (!letter) {
    c.header("HX-Redirect", "/");
    return c.html("");
  }

  // Delete from R2
  await c.env.SCANNED_MAIL_BUCKET.delete(letter.fileBucketKey);
  if (letter.thumbnailBucketKey) {
    await c.env.SCANNED_MAIL_BUCKET.delete(letter.thumbnailBucketKey);
  }

  // Delete from D1
  await db.delete(letters).where(eq(letters.id, letterId));

  // Redirect to home
  c.header("HX-Redirect", "/");
  return c.html("");
});

export default app;