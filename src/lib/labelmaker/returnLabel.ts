/**
 * The "If found" label: the owner's details, sized to the same geometry as the
 * deck label it travels with so the pair prints on one sheet of one size.
 * Black type only, which reads the same on thermal and color.
 */
import { type Contact, contactDetails } from './contact';
import { type LabelDims } from './printers';
import { loadFonts } from './renderLabel';

const DESIGN_W = 696;
const DESIGN_H = 271;
const HEADING = 'IF FOUND, PLEASE RETURN TO';

/** Largest size up to `base` at which `text` fits `maxWidth`, measured in the current font at `base`. */
function fitSize(ctx: CanvasRenderingContext2D, text: string, base: number, maxWidth: number) {
  const { width } = ctx.measureText(text);
  return width > maxWidth ? (base * maxWidth) / width : base;
}

export async function renderReturnLabel(canvas: HTMLCanvasElement, contact: Contact, dims: LabelDims) {
  const W = dims.wDots;
  const H = dims.hDots;
  const u = Math.min(H / DESIGN_H, W / DESIGN_W);
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }
  await loadFonts();
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);

  const pad = 38 * u;
  const maxWidth = W - 2 * pad;
  const name = contact.name.trim();
  const details = contactDetails(contact);
  const headingSize = 15 * u;
  ctx.font = `800 ${46 * u}px Archivo`;
  const nameSize = name ? fitSize(ctx, name, 46 * u, maxWidth) : 0;
  ctx.font = `500 ${25 * u}px Archivo`;
  const detailSize = Math.min(...details.map(line => fitSize(ctx, line, 25 * u, maxWidth)), 25 * u);
  const lineGap = 8 * u;
  const blockH = headingSize + 14 * u + (name ? nameSize * 1.06 + 10 * u : 0) + details.length * (detailSize + lineGap);
  let y = (H - blockH) / 2;

  ctx.fillStyle = '#000';
  ctx.textBaseline = 'top';
  ctx.font = `700 ${headingSize}px Archivo`;
  ctx.letterSpacing = `${1.5 * u}px`;
  ctx.fillText(HEADING, pad, y, maxWidth);
  ctx.letterSpacing = '0px';
  y += headingSize + 14 * u;
  if (name) {
    ctx.font = `800 ${nameSize}px Archivo`;
    ctx.fillText(name, pad, y);
    y += nameSize * 1.06 + 10 * u;
  }
  ctx.font = `500 ${detailSize}px Archivo`;
  for (const line of details) {
    ctx.fillText(line, pad, y);
    y += detailSize + lineGap;
  }
}
