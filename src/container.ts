import { Container } from "@cloudflare/containers";

export class PdfProcessor extends Container {
  defaultPort = 8080;
  sleepAfter = "30s";

  override onStart() {
    console.log("PDF Processor container started");
  }

  override onStop() {
    console.log("PDF Processor container stopped");
  }

  override onError(error: unknown) {
    console.error("PDF Processor container error:", error);
  }
}