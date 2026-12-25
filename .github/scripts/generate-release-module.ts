/**
 * Generate the embedded-release module consumed by the app build.
 *
 * `shared/generated/release.ts` exports the release manifest, so `npm run build`
 * and the Pages Functions bundle embed the exact release. The committed default
 * exports `null` for local development; the production workflow regenerates this
 * file before building and does NOT commit the generated production release id
 * to main.
 * @module .github/scripts/generate-release-module
 */

export function renderModule(manifest: unknown): string {
  const body = manifest === null ? 'null' : JSON.stringify(manifest, null, 2);
  return `/**
 * GENERATED — do not edit. Written by .github/scripts/generate-release-module.ts.
 * The committed default is \`null\` for local path resolution; the release
 * workflow overwrites this with the immutable manifest before building.
 */
import type { ReleaseManifest } from '../data/build/release';

export const EMBEDDED_RELEASE: ReleaseManifest | null = ${body};
`;
}
