import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { letters } from "./db/schema";

export type LetterProcessingMessage = {
  letterId: string;
  userId: string;
  fileBucketKey: string;
};

export type LetterExtraction = {
  subject: string;
  summary: string;
  category:
    | "bill"
    | "statement"
    | "notification"
    | "personal"
    | "legal"
    | "medical"
    | "government"
    | "marketing"
    | "financial"
    | "insurance"
    | "other";
  sender: string | null;
  urgency: "low" | "medium" | "high" | "critical";
  actionRequired: boolean;
  dueDate: string | null;
};

export async function handleLetterProcessing(
  batch: MessageBatch<LetterProcessingMessage>,
  env: CloudflareBindings,
): Promise<void> {
  for (const message of batch.messages) {
    const { letterId, userId, fileBucketKey } = message.body;

    console.log(`[QUEUE] Processing letter ${letterId}`);

    const db = drizzle(env.DATABASE);

    try {
      // Fetch PDF from R2
      const pdfObject = await env.SCANNED_MAIL_BUCKET.get(fileBucketKey);
      if (!pdfObject) {
        console.error(`[QUEUE] PDF not found in R2: ${fileBucketKey}`);
        await db
          .update(letters)
          .set({ status: "failed" })
          .where(eq(letters.id, letterId));
        message.ack();
        continue;
      }

      const fileBuffer = await pdfObject.arrayBuffer();

      // Get container and process
      console.log(`[QUEUE] Getting container for letter ${letterId}`);
      const processorId = env.PDF_PROCESSOR.idFromName(letterId);
      const processor = env.PDF_PROCESSOR.get(processorId);

      // Send PDF to container for processing
      console.log(`[QUEUE] Preparing form data for container`);
      const containerFormData = new FormData();
      containerFormData.append(
        "file",
        new Blob([fileBuffer], { type: "application/pdf" }),
        "input.pdf",
      );

      console.log(`[QUEUE] Sending request to container...`);
      const response = await processor.fetch("http://container/process", {
        method: "POST",
        body: containerFormData,
      });

      console.log(`[QUEUE] Container response status: ${response.status}`);

      if (response.ok) {
        const result = (await response.json()) as {
          success: boolean;
          text: string;
          thumbnail: string;
          pageCount: number;
        };

        console.log(
          `[QUEUE] Container returned: ${result.pageCount} pages, ${result.text?.length || 0} chars text`,
        );

        // Store thumbnail in R2
        const thumbnailBucketKey = `${userId}/${letterId}-thumb.webp`;
        const thumbnailBuffer = Uint8Array.from(atob(result.thumbnail), (c) =>
          c.charCodeAt(0),
        );
        await env.SCANNED_MAIL_BUCKET.put(thumbnailBucketKey, thumbnailBuffer, {
          httpMetadata: { contentType: "image/webp" },
        });
        console.log(`[QUEUE] Stored thumbnail in R2: ${thumbnailBucketKey}`);

        // FIRST: Persist the basic info so we don't lose it if AI fails
        await db
          .update(letters)
          .set({
            fullText: result.text,
            thumbnailBucketKey,
            status: "ready",
          })
          .where(eq(letters.id, letterId));
        console.log(`[QUEUE] Persisted basic letter info, status set to ready`);

        // THEN: Try to extract structured information using AI
        try {
          console.log(`[QUEUE] Extracting information with AI...`);

          const aiResponse = await env.AI.run(
            "@cf/meta/llama-3.2-11b-vision-instruct",
            {
              messages: [
                {
                  role: "system",
                  content: `You are an expert document analyst. Extract structured information from scanned letters.

CRITICAL RULES:
1. Respond with ONLY a valid JSON object - no markdown, no code blocks, no backticks, no extra text
2. You MUST include ALL 7 fields in your response - never omit any field
3. The "subject" field is REQUIRED - always create a descriptive title

REQUIRED JSON Schema (include ALL fields):
{
  "subject": string,        // REQUIRED: Concise title, 3-8 words (e.g. "Vehicle Lease Welcome Letter", "January Electric Bill", "Auto Loan Approval Notice")
  "summary": string,        // REQUIRED: 2-4 sentence overview of the letter content and key details
  "category": string,       // REQUIRED: One of: "bill", "statement", "notification", "personal", "legal", "medical", "government", "marketing", "financial", "insurance", "other"
  "sender": string | null,  // REQUIRED: Organization or person name, null only if truly unidentifiable
  "urgency": string,        // REQUIRED: One of: "low", "medium", "high", "critical"
  "actionRequired": boolean, // REQUIRED: true if recipient must take action, false otherwise
  "dueDate": string | null  // REQUIRED: ISO format YYYY-MM-DD, null if no deadline mentioned
}

Category definitions:
- bill: Payment requests, invoices
- statement: Account summaries, balance reports
- notification: Informational notices, updates, welcome letters
- legal: Legal documents, court matters, contracts
- financial: Banking, investments, loans
- insurance: Policy documents, claims
- medical: Healthcare, test results
- government: Official government correspondence
- marketing: Promotional material, advertisements
- personal: Personal correspondence
- other: Doesn't fit other categories

Urgency definitions:
- critical: Immediate action needed, legal consequences, past due
- high: Deadline within 7 days, important financial matter
- medium: Deadline within 30 days, requires response
- low: Informational only, no action needed`,
                },
                {
                  role: "user",
                  content: [
                    {
                      type: "image_url",
                      image_url: {
                        url: `data:image/webp;base64,${result.thumbnail}`,
                      },
                    },
                    {
                      type: "text",
                      text: `Analyze this scanned letter. Here is the extracted text:

${result.text}

Respond with ONLY the JSON object, no other text.`,
                    },
                  ],
                },
              ],
            },
          );

          console.log(`[QUEUE] AI response:`, aiResponse);

          type AiResponseType = {
            response?: string | Partial<LetterExtraction>;
            tool_calls?: unknown[];
            usage?: unknown;
          };

          const typedResponse = aiResponse as AiResponseType;
          let extracted: LetterExtraction;

          if (
            typeof typedResponse.response === "object" &&
            typedResponse.response !== null
          ) {
            const resp = typedResponse.response;
            extracted = {
              subject: resp.subject || "Untitled Letter",
              summary: resp.summary || "",
              category: resp.category || "other",
              sender: resp.sender ?? null,
              urgency: resp.urgency || "low",
              actionRequired: resp.actionRequired ?? false,
              dueDate: resp.dueDate ?? null,
            };
          } else {
            const responseText =
              typeof typedResponse.response === "string"
                ? typedResponse.response
                : String(aiResponse);

            let jsonStr = responseText.trim();
            if (jsonStr.startsWith("```")) {
              jsonStr = jsonStr
                .replace(/```json?\n?/g, "")
                .replace(/```$/g, "");
            }

            const parsed = JSON.parse(jsonStr) as Partial<LetterExtraction>;
            extracted = {
              subject: parsed.subject || "Untitled Letter",
              summary: parsed.summary || "",
              category: parsed.category || "other",
              sender: parsed.sender ?? null,
              urgency: parsed.urgency || "low",
              actionRequired: parsed.actionRequired ?? false,
              dueDate: parsed.dueDate ?? null,
            };
          }

          console.log(`[QUEUE] AI extraction complete:`, extracted);

          let dueDate: Date | null = null;
          if (extracted.dueDate) {
            const parsed = new Date(extracted.dueDate);
            if (!isNaN(parsed.getTime())) {
              dueDate = parsed;
            }
          }

          await db
            .update(letters)
            .set({
              subject: extracted.subject,
              summary: extracted.summary,
              category: extracted.category,
              sender: extracted.sender,
              urgency: extracted.urgency,
              actionRequired: extracted.actionRequired,
              dueDate,
            })
            .where(eq(letters.id, letterId));
          console.log(`[QUEUE] Updated letter with AI-extracted fields`);
        } catch (aiError) {
          console.error(`[QUEUE] AI extraction failed:`, aiError);
        }
      } else {
        const errorText = await response.text();
        console.error(`[QUEUE] Container processing failed: ${errorText}`);
        await db
          .update(letters)
          .set({ status: "failed" })
          .where(eq(letters.id, letterId));
      }

      message.ack();
    } catch (error) {
      console.error("[QUEUE] Processing error:", error);
      await db
        .update(letters)
        .set({ status: "failed" })
        .where(eq(letters.id, letterId));

      // TODO (harry):
      // ack to prevent infinite retries on permanent failures
      // For transient failures, you might want to use message.retry() instead
      message.ack();
    }
  }
}
