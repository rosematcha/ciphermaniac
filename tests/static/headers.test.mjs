import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const headers = readFileSync(new URL('../../static/_headers', import.meta.url), 'utf8');

function parseRules(source) {
  const rules = [];
  for (const line of source.split('\n')) {
    if (/^(\/|https:)/.test(line)) {
      rules.push({ path: line.trim(), directives: [] });
    } else if (/^\s+!? ?[\w-]+:?/.test(line)) {
      rules.at(-1).directives.push(line.trim());
    }
  }
  return rules;
}

/** A Pages path rule as a RegExp: `*` matches anything, `:name` one segment. */
function patternOf(path) {
  const parts = path.split(/(\*|:\w+)/);
  const source = parts
    .map(part => {
      if (part === '*') {
        return '.*';
      }
      return part.startsWith(':') ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${source}$`);
}

/** Every value Pages would send for `name` on `path`, joined as it joins them. */
function headerValue(path, name, source = headers) {
  const values = [];
  for (const rule of parseRules(source)) {
    if (!patternOf(rule.path).test(path)) {
      continue;
    }
    for (const directive of rule.directives) {
      if (directive === `! ${name}`) {
        values.length = 0;
      } else if (directive.startsWith(`${name}:`)) {
        values.push(directive.slice(name.length + 1).trim());
      }
    }
  }
  return values.join(', ');
}

const cacheControl = (path, source = headers) => headerValue(path, 'Cache-Control', source);

test('service worker script prevents HTTP storage and requires revalidation', () => {
  assert.equal(cacheControl('/sw.js'), 'no-store, no-cache, must-revalidate');
});

test('Pages app routes and R2-only paths receive no custom cache policy', () => {
  for (const path of [
    '/live/testcup-2027',
    '/live/v1/schedule.json',
    '/releases/v1/online/aaaaaaaaaaaa/master.json',
    '/current.json',
    '/channels/shadow.json',
    '/manifest.webmanifest'
  ]) {
    assert.equal(cacheControl(path), '', path);
  }
});

test('data files keep the six-hour policy, and the pages beside them do not', () => {
  for (const path of ['/players/999/profile.json', '/toys/index.json']) {
    assert.equal(cacheControl(path), 'public, max-age=21600', path);
  }
  for (const path of ['/players/999', '/players/compare', '/toys/social-graphics']) {
    assert.equal(cacheControl(path), '', path);
  }
});

test('bundles, fonts and snapshots retain an unambiguous year-long policy', () => {
  for (const path of ['/assets/app-hash.js', '/fonts/inter.woff2', '/reports/Snapshots/2026-01-01/master.json']) {
    assert.equal(cacheControl(path), 'public, max-age=31536000, immutable', path);
  }
  assert.equal(cacheControl('/reports/master.json'), 'public, max-age=21600');
  assert.equal(cacheControl('/reports/Snapshots/index.json'), 'public, max-age=21600');
});

test('matching Pages rules merge values unless explicitly detached', () => {
  const source =
    '/reports/*\n  Cache-Control: public, max-age=21600\n/reports/Snapshots/*\n  Cache-Control: public, max-age=31536000, immutable';
  assert.equal(
    cacheControl('/reports/Snapshots/data.json', source),
    'public, max-age=21600, public, max-age=31536000, immutable'
  );
  assert.equal(
    cacheControl(
      '/reports/Snapshots/data.json',
      source.replace('/reports/Snapshots/*\n', '/reports/Snapshots/*\n  ! Cache-Control\n')
    ),
    'public, max-age=31536000, immutable'
  );
});

test('every page is HTTPS-only and refuses to be framed by another site', () => {
  for (const path of ['/', '/settings', '/host/ABC123', '/t/ABC123', '/assets/app-hash.js']) {
    assert.equal(headerValue(path, 'Strict-Transport-Security'), 'max-age=31536000', path);
    assert.equal(headerValue(path, 'Content-Security-Policy'), "frame-ancestors 'self'", path);
    assert.equal(headerValue(path, 'X-Frame-Options'), 'SAMEORIGIN', path);
  }
});

test('only the pages.dev copy is kept out of search results', () => {
  for (const path of ['/', '/cards/PRE/073', '/players']) {
    assert.equal(headerValue(path, 'X-Robots-Tag'), '', path);
    assert.equal(headerValue(`https://ciphermaniac.pages.dev${path}`, 'X-Robots-Tag'), 'noindex', path);
  }
});

test('missing bundles and fonts get a real 404 page instead of the cached SPA shell', () => {
  assert.ok(existsSync(new URL('../../static/assets/404.html', import.meta.url)));
  assert.ok(existsSync(new URL('../../static/fonts/404.html', import.meta.url)));
  assert.ok(!existsSync(new URL('../../static/404.html', import.meta.url)));
});
