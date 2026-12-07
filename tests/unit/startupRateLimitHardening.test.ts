import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";

const readRepo = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), "utf-8");

describe("Startup Ingress Rate-Limit & PWA Burst Hardening", () => {
  const serverSource = readRepo("server.ts");
  const viteConfig = readRepo("vite.config.ts");
  const mainTsx = readRepo("src/main.tsx");
  const appTsx = readRepo("src/App.tsx");
  const categoryProvider = readRepo("src/lib/CategoryProvider.tsx");
  const bookkeepingPdf = readRepo("src/services/bookkeepingPdfService.ts");

  it("evaluates prebuilt dist/ dynamically on server and cleans up SW on all AI Studio preview hosts", () => {
    expect(serverSource).toContain("isAiStudioPreviewHostReq");
    expect(serverSource).toContain("shouldServePrebuiltDist");
    expect(serverSource).toContain("hasPrebuiltDist");
    expect(serverSource).toContain('app.get("/sw.js"');
    expect(serverSource).not.toContain("const usePrebuiltDist =");
  });

  it("restricts VitePWA precache globs to core app shell assets and caches route chunks lazily", () => {
    expect(viteConfig).toContain("globPatterns:");
    expect(viteConfig).toContain("StaleWhileRevalidate");
    expect(viteConfig).toContain("experimentalMinChunkSize:");
    expect(viteConfig).not.toContain("if (id.includes('lucide-react')) return 'vendor-icons';");
    expect(viteConfig).not.toContain("if (id.includes('motion')) return 'vendor-animation';");
  });

  it("disables SW on all AI Studio preview hosts and avoids controllerchange reload storms in main.tsx", () => {
    expect(mainTsx).toContain(".aistudio.google.com");
    expect(mainTsx).toContain(".usercontent.goog");
    expect(mainTsx).toContain("immediate: false");
    expect(mainTsx).not.toContain("addEventListener('controllerchange'");
  });

  it("uses exponential backoff retries in lazyWithRetry and guards against 429 reload loops", () => {
    expect(appTsx).toContain("const delays = [800, 2000, 4500];");
    expect(appTsx).toContain("isRateLimited");
    expect(appTsx).toContain("120000");
  });

  it("gates server category registry sync to admins and lazy-loads jspdf", () => {
    expect(categoryProvider).toContain("isAdminAccount(profile)");
    expect(bookkeepingPdf).not.toContain('import { jsPDF } from "jspdf"');
    expect(bookkeepingPdf).toContain('await import("jspdf")');
  });
});
