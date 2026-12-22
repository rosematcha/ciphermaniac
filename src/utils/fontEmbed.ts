// Builds a self-contained @font-face stylesheet (woff2 inlined as base64 data: URIs)
// for feeding to modern-screenshot's `font.cssText` option. The exported image is
// rasterized via an SVG <foreignObject>, where url() refs to same-origin fonts don't
// resolve — so the font binaries must be inlined as data: URIs.

const SUBSETS = [
  {
    name: 'latin',
    range:
      'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
  },
  {
    name: 'latin-ext',
    range:
      'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1EFF,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF'
  }
] as const;

let cached: Promise<string> | null = null;

async function woff2DataUri(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`${url}: HTTP ${res.status}`);
  }
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  // Chunk the fromCharCode spread — passing an entire multi-KB Uint8Array as
  // args blows the call-stack limit on large fonts.
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:font/woff2;base64,${btoa(binary)}`;
}

/**
 * Returns a memoized @font-face stylesheet for Inter, the same variable latin and
 * latin-ext files, weights and ranges as src/styles/fonts.css, each inlined as a base64
 * data: URI, so an export matches the preview. Pass as `font: { cssText }` to
 * modern-screenshot.
 */
export function interEmbedCss(): Promise<string> {
  if (!cached) {
    const attempt = (async () => {
      const rules = await Promise.all(
        SUBSETS.map(async subset => {
          const uri = await woff2DataUri(`/fonts/inter-${subset.name}-var.woff2`);
          return `@font-face{font-family:'Inter';font-style:normal;font-weight:400 800;font-display:swap;src:url(${uri}) format('woff2');unicode-range:${subset.range};}`;
        })
      );
      return rules.join('');
    })();
    // Don't pin a failed load — one transient fetch error would otherwise
    // break image export for the rest of the session.
    attempt.catch(() => {
      if (cached === attempt) {
        cached = null;
      }
    });
    cached = attempt;
  }
  return cached;
}

/**
 * Everything an image export loads on first use: modern-screenshot and Inter, inlined. A deploy may
 * have removed the file since the page opened, and only a reload finds the new one.
 */
export async function loadExporter() {
  try {
    return await Promise.all([import('modern-screenshot'), interEmbedCss()]);
  } catch (cause) {
    throw new Error('Could not export the image. Reload the page and try again.', { cause });
  }
}
