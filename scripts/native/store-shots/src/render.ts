// One headless Chromium that turns a page into an exact PNG, and the image steps before and after it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { chromium, FONTS, sharp } from "./env";
import type { ArtBox, Box } from "./template";

export type Files = Record<string, Buffer>;

export class Renderer {
  private constructor(private readonly browser: any, private readonly page: any, private files: Files) {} // eslint-disable-line @typescript-eslint/no-explicit-any

  static async open(): Promise<Renderer> {
    const browser = await chromium.launch({ args: ["--force-color-profile=srgb", "--font-render-hinting=none", "--disable-lcd-text"] });
    const context = await browser.newContext({ deviceScaleFactor: 1, viewport: { width: 800, height: 800 } });
    const page = await context.newPage();
    const self = new Renderer(browser, page, {});
    await context.route("**/*", (r: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const url = new URL(r.request().url());
      if (url.hostname !== "store.local") return r.abort();
      if (url.pathname.startsWith("/fonts/")) return r.fulfill({ contentType: "font/ttf", body: readFileSync(path.join(FONTS, path.basename(url.pathname))) });
      const body = self.files[url.pathname.slice(1)];
      return body ? r.fulfill({ contentType: url.pathname === "/" ? "text/html" : "image/png", body }) : r.fulfill({ status: 404, body: "" });
    });
    return self;
  }

  /** Returns the picture and the boxes of every element that matches `measure`. */
  async shoot(html: string, w: number, h: number, files: Files, measure = "h1 span, .note"): Promise<{ png: Buffer; boxes: (Box & { text: string })[] }> {
    this.files = { ...files, "": Buffer.from(html) };
    await this.page.setViewportSize({ width: w, height: h });
    const missing: string[] = [];
    const seen = (r: any) => { if (r.status() !== 200) missing.push(r.url()); }; // eslint-disable-line @typescript-eslint/no-explicit-any
    this.page.on("response", seen);
    await this.page.goto(`http://store.local/?${Date.now()}`, { waitUntil: "load" });
    await this.page.evaluate("Promise.all([...document.images].map((i) => i.decode())).then(() => document.fonts.ready).then(() => 0)");
    this.page.off("response", seen);
    const lost = missing.filter((u) => !u.endsWith("favicon.ico"));
    if (lost.length) throw new Error(`the page misses ${lost.join(", ")}`);
    const boxes = await this.page.evaluate(`[...document.querySelectorAll(${JSON.stringify(measure)})].map((e) => { const b = e.getBoundingClientRect(); return { text: e.textContent, x: b.x, y: b.y, w: b.width, h: b.height }; })`);
    const png = await this.page.screenshot({ type: "png" });
    return { png, boxes };
  }

  close(): Promise<void> {
    return this.browser.close();
  }
}

/** Down to an exact width with Lanczos; never up. */
export async function shrink(input: Buffer | string, w: number, h: number): Promise<Buffer> {
  return sharp(input).resize(w, h, { fit: "fill", kernel: "lanczos3" }).png({ compressionLevel: 1 }).toBuffer();
}

/** 24-bit sRGB PNG with the profile inside and without an alpha channel. */
export async function finish(input: Buffer | string, bg: string): Promise<Buffer> {
  return sharp(input).flatten({ background: bg }).removeAlpha().toColourspace("srgb").withIccProfile("srgb").png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
}

/** The visible part of an art file: everything with real opacity. */
export async function artBox(file: string): Promise<ArtBox> {
  const { data, info } = await sharp(file).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  let [x0, y0, x1, y1] = [info.width, info.height, -1, -1];
  for (let y = 0; y < info.height; y++)
    for (let x = 0; x < info.width; x++)
      if (data[y * info.width + x] > 200) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { x: x0 / info.width, y: y0 / info.height, w: (x1 - x0 + 1) / info.width, h: (y1 - y0 + 1) / info.height, px: info.width };
}

/** Distance between the letters and the visible pixels of an object that is placed at `at`. A line of text counts from the
 *  top of its capitals to just under its baseline, which is about the middle 70 % of its box. */
export async function gapToArt(art: Buffer, at: Box, text: Box[]): Promise<number | null> {
  const { data, info } = await sharp(art).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  let best = Infinity;
  for (const t of text) {
    const [x0, x1, y0, y1] = [t.x, t.x + t.w, t.y + t.h * 0.16, t.y + t.h * 0.86];
    for (let y = 0; y < info.height; y += 2)
      for (let x = 0; x < info.width; x += 2) {
        if (data[y * info.width + x] < 128) continue;
        const dx = Math.max(x0 - (at.x + x), 0, at.x + x - x1);
        const dy = Math.max(y0 - (at.y + y), 0, at.y + y - y1);
        const d = Math.hypot(dx, dy);
        if (d < best) best = d;
      }
  }
  return Number.isFinite(best) ? best : null;
}
