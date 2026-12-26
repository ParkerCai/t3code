// Generate all sizes from the same vector. ICO entries are individually sized PNGs.
import { mkdirSync, writeFileSync, copyFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { T3_WORDMARK_PATH } from "../apps/web/src/components/t3WordmarkPath";

const root = resolve(import.meta.dir, "..");
const out = join(root, ".generated/fork/brand");
const svg =
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="512" height="512">
  <path fill="black" d="M40 0H88C116 0 128 12 128 40V88C128 116 116 128 88 128H40C12 128 0 116 0 88V40C0 12 12 0 40 0Z"/>
  <path fill="white" d="${T3_WORDMARK_PATH}"/>
</svg>`);
// Modern ICNS entries contain PNGs in the same monochrome design as the Windows icon.
export async function makeMacIcon(file: string) {
  const entries: Buffer[] = [];
  for (const [tag, size] of Object.entries({
    icp4: 16,
    icp5: 32,
    icp6: 64,
    ic07: 128,
    ic08: 256,
    ic09: 512,
    ic10: 1024,
    ic11: 32,
    ic12: 64,
    ic13: 256,
    ic14: 512,
  })) {
    const edge = Math.max(1, Math.round(size * 0.09));
    const png = await sharp(svg, { density: 216 })
      .resize(size - 2 * edge, size - 2 * edge)
      .extend({
        top: edge,
        bottom: edge,
        left: edge,
        right: edge,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();
    const entry = Buffer.alloc(8);
    entry.write(tag);
    entry.writeUInt32BE(png.length + 8, 4);
    entries.push(entry, png);
  }
  const icon = Buffer.concat([Buffer.from("icns0000"), ...entries]);
  icon.writeUInt32BE(icon.length, 4);
  writeFileSync(file, icon);
}

export async function makeIcons() {
  mkdirSync(out, { recursive: true });
  const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
  const images = await Promise.all(sizes.map((n) => sharp(svg).resize(n, n).png().toBuffer()));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  for (const [i, n] of sizes.entries()) {
    const base = 6 + i * 16;
    header[base] = header[base + 1] = n % 256;
    header.writeUInt16LE(1, base + 4);
    header.writeUInt16LE(32, base + 6);
    header.writeUInt32LE(images[i]!.length, base + 8);
    header.writeUInt32LE(offset, base + 12);
    offset += images[i]!.length;
  }
  writeFileSync(join(out, "P3.ico"), Buffer.concat([header, ...images]));
  for (const n of [16, 32, 180, 192, 512]) {
    await sharp(svg)
      .resize(n, n)
      .png()
      .toFile(join(out, "p3-" + n + ".png"));
  }
}
export function installWebIcons() {
  const dist = join(root, "apps/web/dist");
  for (const [file, name] of Object.entries({
    "P3.ico": "favicon.ico",
    "p3-16.png": "favicon-16x16.png",
    "p3-32.png": "favicon-32x32.png",
    "p3-180.png": "apple-touch-icon.png",
    "p3-192.png": "icon-192x192.png",
    "p3-512.png": "icon-512x512.png",
  }))
    copyFileSync(join(out, file), join(dist, name));
}
if (import.meta.main) await makeIcons();
