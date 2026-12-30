import { build } from "esbuild";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

async function main() {
  const folder = await mkdtemp(path.join(tmpdir(), "paytriva-tabs-"));
  let browser, server;
  try {
    const bundle = path.join(folder, "bundle.js");
    await build({ entryPoints: ["tests/ui/document-tabs-entry.tsx"], bundle: true, platform: "browser", format: "iife", outfile: bundle, jsx: "automatic", alias: { "@": path.resolve("src"), "next/image": path.resolve("tests/ui/image-mock.tsx") }, define: { "process.env.NODE_ENV": '"production"' } });
    server = createServer(async (req, res) => {
      res.setHeader("Content-Security-Policy", "default-src 'self'; frame-src 'self' blob:; frame-ancestors 'self'; img-src 'self' blob: data:; script-src 'self'; style-src 'self' 'unsafe-inline'");
      res.setHeader("X-Frame-Options", "SAMEORIGIN");
      if (req.url === "/bundle.js") { res.setHeader("content-type", "text/javascript"); res.end(await readFile(bundle)); }
      else { res.setHeader("content-type", "text/html"); res.end('<div id="root"></div><script src="/bundle.js"></script>'); }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error" && /content security|refused to frame/i.test(message.text())) errors.push(message.text()); });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("tab", { name: "Invoice: invoice.pdf" }).waitFor();
    await page.locator('iframe[src^="blob:"]').waitFor();
    await page.getByRole("tab", { name: "Attachment: reference.jpg" }).click();
    const image = page.getByRole("img", { name: "Preview of reference.jpg" });
    await image.waitFor();
    await page.waitForFunction(() => { const image = document.querySelector('img[alt="Preview of reference.jpg"]'); return image && image.complete && image.naturalWidth > 0; });
    await page.getByRole("button", { name: "Use document value for Invoice number" }).click();
    await page.getByText("Match", { exact: true }).waitFor();
    await page.getByRole("textbox", { name: "Request Invoice number" }).fill("ACTUAL-456");
    await page.getByText("Different — review", { exact: false }).first().waitFor();
    await page.getByRole("tab", { name: "Attachment: reference.jpg" }).focus();
    await page.keyboard.press("ArrowLeft");
    if (await page.getByRole("tab", { name: "Invoice: invoice.pdf" }).getAttribute("aria-selected") !== "true") throw new Error("Arrow-key tab navigation failed");
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("Document tabs, local PDF and image previews, field selection, and keyboard navigation passed.");
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise((resolve) => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
