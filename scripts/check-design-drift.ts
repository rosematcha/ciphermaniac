#!/usr/bin/env tsx
/**
 * Design-system drift check.
 *
 * A style guide that only documents the system is a suggestion. This is the
 * part that enforces it: every rule below encodes a ruling from DESIGN.md, and
 * anything new that breaks one fails the build.
 *
 * Existing drift is not blocked — it is recorded in the baseline file and may
 * only ever shrink. That keeps the check shippable on a codebase mid-migration
 * while still making it impossible to add more. When a ruling is applied
 * everywhere, its baseline entries disappear and the check gets stricter for
 * free. A baseline entry that no longer matches anything is also a failure, so
 * the file cannot rot into a permanent amnesty.
 *
 * Usage:
 *   npx tsx scripts/check-design-drift.ts            # fail on new drift
 *   npx tsx scripts/check-design-drift.ts --list     # print every finding
 *   npx tsx scripts/check-design-drift.ts --update   # re-record the baseline
 */

import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'config', 'design-drift-baseline.json');
const UPDATE = process.argv.includes('--update');
const LIST = process.argv.includes('--list');

/**
 * Sheets that draw something other than UI. The social graphics canvas exports
 * at a fixed scale and must look identical in both modes, so it cannot read
 * live tokens; the label maker draws physical thermal ink on physical stock.
 * Both are documented exceptions.
 */
const EXEMPT_SHEETS = ['pages/social-graphics.css', 'pages/label-maker.css'];

/** Sizes on the named scale in tokens.css, plus those still pending a ruling. */
const SCALE = new Set([9, 10.5, 11, 12, 13, 15, 18, 22, 30]);
/** Not yet on the scale — tracked by the "Type scale" ruling, allowed for now. */
const PENDING_SIZES = new Set([14, 16, 17]);
/** One-off display sizes: hero overrides, the survey completion screen. */
const DISPLAY_SIZES = new Set([19, 20, 26, 28, 32, 40]);

/** Literal px values that have a radius token and should use it. */
const RADIUS_TOKENS: Record<string, string> = {
  '6px': '--radius-sm',
  '10px': '--radius-md',
  '14px': '--radius-lg',
  '999px': '--radius-pill'
};

interface Finding {
  /** Stable identity across line moves: sheet + rule id + selector. */
  key: string;
  file: string;
  line: number;
  rule: string;
  message: string;
}

interface CssRule {
  selector: string;
  body: string;
  line: number;
}

/** Flat split into top-level-ish rules. Enough for declaration-level checks. */
function parseRules(source: string): CssRule[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '));
  const rules: CssRule[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stripped)) !== null) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    if (!selector || selector.startsWith('@')) {
      continue;
    }
    rules.push({
      selector,
      body: match[2],
      line: stripped.slice(0, match.index).split('\n').length
    });
  }
  return rules;
}

function decl(body: string, prop: string): string | undefined {
  const re = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i');
  return re.exec(body)?.[1]?.trim();
}

interface CheckContext {
  /** Selectors in this sheet that take a ring on behalf of a descendant. */
  focusWithin: string[];
}

interface Hit {
  rule: string;
  message: string;
}

type Check = (rule: CssRule, ctx: CheckContext) => Hit[];

/** Splits at the characters `sep` matches, outside any (...). */
function splitTop(text: string, sep: RegExp): string[] {
  const parts = [''];
  let depth = 0;
  for (const ch of text) {
    depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (depth === 0 && sep.test(ch)) {
      parts.push('');
    } else {
      parts[parts.length - 1] += ch;
    }
  }
  return parts.filter(part => part.trim() !== '');
}

/** A compound split into its own text, with every (...) left out, and the
    argument lists of its own :is() and :where(), which style the subject too
    (one nested in :has() or :not() does not). */
function scanCompound(compound: string): { outer: string; args: string[] } {
  const args: string[] = [];
  let outer = '';
  let depth = 0;
  let start = -1;
  for (let i = 0; i < compound.length; i += 1) {
    const ch = compound[i] ?? '';
    if (ch === '(') {
      if (depth === 0 && /:(?:is|where)$/.test(compound.slice(0, i))) {
        start = i + 1;
      }
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        args.push(compound.slice(start, i));
        start = -1;
      }
    } else if (depth === 0) {
      outer += ch;
    }
  }
  return { outer, args };
}

/** An attribute selector through its closing bracket, reading quoted values and escapes whole. */
const ATTRIBUTE = /\[(?:\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\]"'\\])*\]/g;

/** What each selector in a list styles: its last compound, plus the subjects
    inside that compound's :is() and :where(). Attribute selectors are emptied
    first, so their quoted text reads as neither a class nor a combinator. */
function subjects(selector: string): string[] {
  return splitTop(selector.replace(ATTRIBUTE, '[]'), /,/).flatMap(part => {
    const { outer, args } = scanCompound(splitTop(part, /[\s>+~]/).pop() ?? '');
    return [outer, ...args.flatMap(subjects)];
  });
}

/** Properties that draw a control's face rather than place it. */
const FACE_PROPERTY =
  /^(-webkit-)?appearance$|^background(-.+)?$|^border(-.+)?$|^box-shadow$|^padding(-.+)?$|^font(-.+)?$|^(min-|max-)?height$|^color$/;

const CHECKS: Check[] = [
  // Ruling: "Select". The package's .select draws every native menu; a page
  // may place one (width, margin, grid, flex) but not redraw its face.
  rule => {
    if (!subjects(rule.selector).some(subject => /^select(?![\w-])|\.select(?![\w-])/.test(subject))) {
      return [];
    }
    const face = rule.body
      .split(';')
      .map(part => part.split(':')[0]?.trim().toLowerCase() ?? '')
      .filter(prop => FACE_PROPERTY.test(prop));
    return face.length > 0
      ? [{ rule: 'select-face', message: `${face.join(', ')} on a select — the package's .select owns the face` }]
      : [];
  },

  // Ruling: "Type scale". One named scale; no eyeballed half-steps.
  rule => {
    const value = decl(rule.body, 'font-size');
    if (!value || value.includes('var(') || value.includes('clamp(') || value.includes('em') || value === 'inherit') {
      return [];
    }
    const px = Number.parseFloat(value);
    if (Number.isNaN(px) || SCALE.has(px) || PENDING_SIZES.has(px) || DISPLAY_SIZES.has(px)) {
      return [];
    }
    if (/\bimg\b/.test(rule.selector)) {
      return []; // sizes alt text when the image 404s, not typography
    }
    return [
      {
        rule: 'type-scale',
        message: `font-size: ${value} is off the scale (tokens.css names 9/10.5/11/12/13/15/18/22/30)`
      }
    ];
  },

  // Ruling: "Floating layers". Depth in the page is drawn with an edge and a
  // fill, never cast; a menu, popover, sheet or dialog casts the one
  // --shadow-float. The focus ring, hairlines and state rings are box-shadows
  // by mechanism, not elevation, and keep their own checks.
  rule => {
    const value = decl(rule.body, 'box-shadow');
    if (!value || value === 'none' || value.includes('var(--focus-ring') || value === 'var(--shadow-float)') {
      return [];
    }
    if (/^\s*inset\b/.test(value) || value.includes('0 0 0')) {
      return []; // hairlines and rings, handled by their own checks
    }
    if (/-?\d+px\s+-?\d+px\s+0\s+0/.test(value)) {
      return [
        {
          rule: 'offset-shadow',
          message: `flat offset shadow "${value}" — only a floating layer casts a shadow, and it is var(--shadow-float)`
        }
      ];
    }
    // A shadow's third length is its blur radius.
    const lengths = value.split(/\s+/).filter(part => /^-?\d*\.?\d+(px|rem|em)?$/.test(part));
    const blur = lengths[2];
    if (blur !== undefined && Number.parseFloat(blur) !== 0) {
      return [
        {
          rule: 'no-blur-shadow',
          message: `blurred shadow "${value}" — only a floating layer casts a shadow, and it is var(--shadow-float)`
        }
      ];
    }
    return [];
  },

  // Ruling: "Chip shape" / shape tokens. A literal that has a token must use it.
  rule => {
    const value = decl(rule.body, 'border-radius');
    if (!value || value.includes('var(')) {
      return [];
    }
    const token = RADIUS_TOKENS[value.trim()];
    return token ? [{ rule: 'radius-token', message: `border-radius: ${value} — use var(${token})` }] : [];
  },

  // Ruling: "Focus indicator". One ring, one opacity, via the token.
  (rule, ctx) => {
    const found: Hit[] = [];
    const shadow = decl(rule.body, 'box-shadow');
    if (shadow && /0 0 0 3px color-mix/.test(shadow)) {
      found.push({ rule: 'focus-ring-token', message: 'hand-rolled focus ring — use var(--focus-ring)' });
    }
    const outline = decl(rule.body, 'outline');
    const base = rule.selector.replace(/:focus(-visible)?\b.*$/, '').trim();
    const ancestorRings = ctx.focusWithin.some(sel => base.startsWith(sel) && base !== sel);
    if (outline === 'none' && !shadow && !/:focus-within/.test(rule.selector) && !ancestorRings) {
      found.push({ rule: 'focus-suppressed', message: 'outline: none with no replacement ring' });
    }
    return found;
  },

  // Ruling: "No caps". Labels, captions and column heads are set in sentence
  // case and take their rank from weight and size. The canvas-export sheets
  // are exempt, as for every ruling.
  rule => {
    if (decl(rule.body, 'text-transform') !== 'uppercase') {
      return [];
    }
    return [
      { rule: 'no-caps', message: 'text-transform: uppercase — set the label in sentence case; weight carries rank' }
    ];
  },

  // Ruling: disabled state. One opacity, one cursor.
  rule => {
    if (!/:disabled|\[disabled\]|\[aria-disabled='true'\]|\.disabled\b/.test(rule.selector)) {
      return [];
    }
    const opacity = decl(rule.body, 'opacity');
    if (!opacity || opacity === '0.4') {
      return [];
    }
    return [{ rule: 'disabled-state', message: `disabled opacity ${opacity} — the house value is 0.4` }];
  },

  // Ruling: no coloured side rules. A bar down one edge of a row or card reads
  // as a status flag; state is shown in words or weight instead.
  rule => {
    const sides = ['border-left', 'border-right', 'border-inline-start', 'border-inline-end'];
    return sides.flatMap(side => {
      const value = decl(rule.body, side) ?? decl(rule.body, `${side}-width`);
      const px = value ? Number.parseFloat(/(\d*\.?\d+)px/.exec(value)?.[1] ?? '0') : 0;
      return px > 1
        ? [{ rule: 'no-side-rule', message: `${side}: ${value} — a one-sided rule wider than a hairline` }]
        : [];
    });
  },

  // Ruling: no status dots, pulsing or still. A small filled circle beside a
  // label is decoration standing in for words.
  rule => {
    const radius = decl(rule.body, 'border-radius');
    if (!radius || !/^(50%|999px|var\(--radius-pill\))$/.test(radius)) {
      return [];
    }
    const size = (prop: string): number => Number.parseFloat(decl(rule.body, prop) ?? 'NaN');
    const small = size('width') <= 12 && size('height') <= 12;
    const filled = Boolean(decl(rule.body, 'background') ?? decl(rule.body, 'background-color'));
    return small && filled
      ? [{ rule: 'no-status-dot', message: 'a small filled circle — say the state in words' }]
      : [];
  }
];

function sheetFiles(): string[] {
  return execSync('git ls-files src/styles', { cwd: ROOT, encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter(f => f.endsWith('.css'));
}

/** Every ruling broken in one sheet's source, with the rule that breaks it. */
export function sheetDrift(source: string): (Hit & { selector: string; line: number })[] {
  const rules = parseRules(source);
  const ctx: CheckContext = {
    focusWithin: rules
      .filter(r => r.selector.includes(':focus-within'))
      .map(r => r.selector.replace(':focus-within', '').trim())
  };
  return rules.flatMap(rule =>
    CHECKS.flatMap(check => check(rule, ctx)).map(hit => ({ ...hit, selector: rule.selector, line: rule.line }))
  );
}

function collectFindings(): Finding[] {
  return sheetFiles().flatMap(file => {
    const short = file.replace('src/styles/', '');
    if (EXEMPT_SHEETS.includes(short)) {
      return [];
    }
    return sheetDrift(readFileSync(join(ROOT, file), 'utf8')).map(hit => ({
      key: `${short}|${hit.rule}|${hit.selector}`,
      file: short,
      line: hit.line,
      rule: hit.rule,
      message: hit.message
    }));
  });
}

/**
 * The namespacing ruling, checked across sheets rather than within one.
 *
 * Only an *identical selector* in two sheets is flagged. A page sheet adding
 * `.data td.mb-cell` to the shared table is extension and fine; two sheets both
 * writing `.snapshot-banner { ... }` is a conflict decided by load order, where
 * the loser is invisible and editing it appears to do nothing.
 */
function collectCollisions(): Finding[] {
  const owners = new Map<string, Set<string>>();
  for (const file of sheetFiles()) {
    const short = file.replace('src/styles/', '');
    if (short === 'tokens.css' || short === 'fonts.css') {
      continue;
    }
    for (const rule of parseRules(readFileSync(join(ROOT, file), 'utf8'))) {
      for (const selector of rule.selector.split(',').map(x => x.trim())) {
        if (!selector.startsWith('.')) {
          continue;
        }
        const set = owners.get(selector) ?? new Set<string>();
        set.add(short);
        owners.set(selector, set);
      }
    }
  }
  const findings: Finding[] = [];
  for (const [selector, sheets] of [...owners].sort()) {
    if (sheets.size < 2) {
      continue;
    }
    const list = [...sheets].sort();
    findings.push({
      key: `${list.join(',')}|selector-collision|${selector}`,
      file: list[0],
      line: 0,
      rule: 'selector-collision',
      message: `"${selector}" is declared in ${list.join(' and ')} — load order decides which wins`
    });
  }
  return findings;
}

function writeBaseline(keys: string[]): void {
  const unique = [...new Set(keys)].sort();
  writeFileSync(
    BASELINE,
    `${JSON.stringify(
      {
        note: 'Known design drift, recorded so new drift fails the build. This list may only shrink — see scripts/check-design-drift.ts.',
        generated: new Date().toISOString().slice(0, 10),
        allowed: unique
      },
      null,
      2
    )}\n`
  );
  console.log(`design-drift: baseline updated with ${unique.length} known findings`);
}

function report(findings: Finding[], allowed: Set<string>): void {
  for (const f of [...findings].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)) {
    console.log(`  ${allowed.has(f.key) ? 'known' : ' NEW '}  ${f.file}:${f.line}  [${f.rule}] ${f.message}`);
  }
  console.log(`\n${findings.length} findings, ${findings.filter(f => !allowed.has(f.key)).length} new`);
}

function runCheck(findings: Finding[]): void {
  const baseline: string[] = JSON.parse(readFileSync(BASELINE, 'utf8')).allowed;
  const allowed = new Set(baseline);
  const added = findings.filter(f => !allowed.has(f.key));
  const seen = new Set(findings.map(f => f.key));
  const stale = baseline.filter(k => !seen.has(k));

  if (LIST) {
    report(findings, allowed);
  }

  if (added.length > 0) {
    console.error(
      `\ndesign-drift: ${added.length} new violation(s) — see the rules in scripts/check-design-drift.ts\n`
    );
    for (const f of added) {
      console.error(`  ${f.file}:${f.line}  [${f.rule}] ${f.message}`);
    }
    console.error('\nFix them, or if the drift is deliberate, run: npx tsx scripts/check-design-drift.ts --update');
    process.exit(1);
  }

  if (stale.length > 0) {
    console.error(`\ndesign-drift: ${stale.length} baseline entr(ies) no longer match anything.`);
    console.error('That usually means a ruling got applied — good. Re-record with --update so the check tightens:\n');
    for (const k of stale) {
      console.error(`  ${k}`);
    }
    process.exit(1);
  }

  console.log(`design-drift: no new drift (${baseline.length} known, tracked in config/design-drift-baseline.json)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const allFindings = [...collectFindings(), ...collectCollisions()];
  if (UPDATE) {
    writeBaseline(allFindings.map(f => f.key));
  } else {
    runCheck(allFindings);
  }
}
