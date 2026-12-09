/**
 * A minimal PDF writer for label sheets: one page per label, each page the
 * label's exact physical size with the label image filling it. Lossless Flate
 * RGB, so a print shop gets the same pixels the canvas drew.
 *
 * Hand-written because the whole job is a few dozen lines of PDF syntax, and a
 * PDF library would add hundreds of KB to a tool page for features it never
 * uses. The browser's CompressionStream('deflate') emits zlib, which is exactly
 * what FlateDecode reads.
 */

export interface PdfImage {
  /** packed RGB, 3 bytes per pixel, row-major from the top */
  rgb: Uint8Array;
  w: number;
  h: number;
  wMm: number;
  hMm: number;
}

const PT_PER_MM = 72 / 25.4;
const encoder = new TextEncoder();

/** Drop the alpha channel. Labels are drawn on an opaque white fill. */
export function rgbaToRgb(rgba: Uint8ClampedArray): Uint8Array {
  const rgb = new Uint8Array((rgba.length / 4) * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i]!;
    rgb[j + 1] = rgba[i + 1]!;
    rgb[j + 2] = rgba[i + 2]!;
  }
  return rgb;
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function points(mm: number): string {
  return String(Math.round(mm * PT_PER_MM * 1000) / 1000);
}

export async function buildPdf(pages: PdfImage[]): Promise<Uint8Array<ArrayBuffer>> {
  const images = await Promise.all(pages.map(p => deflate(p.rgb)));
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: Uint8Array | string) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  // Objects are numbered in the order they're written, starting at 1.
  const object = (...body: (Uint8Array | string)[]) => {
    offsets.push(length);
    push(`${String(offsets.length)} 0 obj\n`);
    body.forEach(push);
    push('\nendobj\n');
  };

  // The second line's high bytes mark the file as binary for transfer tools.
  push('%PDF-1.4\n%âãÏÓ\n');
  const kids = pages.map((_, i) => `${String(3 + i * 3)} 0 R`).join(' ');
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object(`<< /Type /Pages /Kids [${kids}] /Count ${String(pages.length)} >>`);
  pages.forEach((page, i) => {
    const n = 3 + i * 3;
    const w = points(page.wMm);
    const h = points(page.hMm);
    const image = images[i]!;
    object(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] ` +
        `/Resources << /XObject << /Im0 ${String(n + 2)} 0 R >> >> /Contents ${String(n + 1)} 0 R >>`
    );
    const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    object(`<< /Length ${String(content.length)} >>\nstream\n`, content, '\nendstream');
    object(
      `<< /Type /XObject /Subtype /Image /Width ${String(page.w)} /Height ${String(page.h)} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${String(image.length)} >>\nstream\n`,
      image,
      '\nendstream'
    );
  });

  const xref = length;
  const size = String(offsets.length + 1);
  push(`xref\n0 ${size}\n0000000000 65535 f \n`);
  offsets.forEach(o => push(`${String(o).padStart(10, '0')} 00000 n \n`));
  push(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
