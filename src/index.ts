import { Hono } from "hono";
import authHandler from "./handlers/auth";
import mailHandler from "./handlers/mail";
import partialsHandler from "./handlers/partials";
import { handleLetterProcessing, type LetterProcessingMessage } from "./queue";

export { PdfProcessor } from "./container";

const app = new Hono<{ Bindings: CloudflareBindings }>();

// Auth routes
app.route("/auth", authHandler);

// Mail routes
app.route("/mail", mailHandler);

// Partials routes (htmx fragments)
app.route("/partials", partialsHandler);

export default {
  fetch: app.fetch,
  queue: handleLetterProcessing,
} satisfies ExportedHandler<CloudflareBindings, LetterProcessingMessage>;
