import assert from 'node:assert/strict';
import test from 'node:test';

// The module reads the DOM, so a small fake browser comes first.
const motion = { reduced: false };

class FakeElement {
  parentElement: FakeElement | null = null;
  animated = 0;
  constructor(
    readonly tagName = 'DIV',
    readonly classes: string[] = []
  ) {}
  /** A skeleton somewhere inside, as a loading section holds. */
  holdsSkeleton = false;
  classList = { contains: (name: string) => this.classes.includes(name) };
  /** The selectors arrivals.ts asks about: plain classes and the skeleton family. */
  matches(selector: string): boolean {
    return selector
      .split(',')
      .map(part => part.trim())
      .some(part =>
        part.startsWith('[class*')
          ? this.classes.some(name => name.includes('skeleton'))
          : this.classes.includes(part.slice(1))
      );
  }
  querySelector(): FakeElement | null {
    return this.holdsSkeleton ? new FakeElement('SPAN', ['skeleton']) : null;
  }
  animate(): void {
    this.animated++;
  }
}
class FakeImage extends FakeElement {}
let observed: (records: MutationRecord[]) => void = () => {};

const place = { pathname: '/' };
let frames: Array<() => void> = [];
/** Runs the next paint's frame callbacks. */
const paint = () => {
  const due = frames;
  frames = [];
  due.forEach(callback => callback());
};
Object.assign(globalThis, {
  requestAnimationFrame: (callback: () => void) => frames.push(callback),
  document: { hidden: false },
  matchMedia: () => ({ matches: motion.reduced }),
  Element: FakeElement,
  HTMLElement: FakeElement,
  HTMLImageElement: FakeImage,
  MutationObserver: class {
    constructor(callback: (records: MutationRecord[]) => void) {
      observed = callback;
    }
    observe(): void {
      // The test delivers records itself.
    }
  }
});

const { watchArrivals } = await import('../../src/lib/arrivals.ts');
const main = new FakeElement('MAIN');
watchArrivals(main as unknown as HTMLElement, () => place.pathname);

/** Delivers one batch: nodes added under `target`, with `removed` of its old children gone. */
const insert = (target: FakeElement, nodes: FakeElement[], removed: number | FakeElement[] = 0) =>
  observed([
    {
      target,
      addedNodes: nodes,
      removedNodes: typeof removed === 'number' ? Array.from({ length: removed }, () => new FakeElement()) : removed
    }
  ] as unknown as MutationRecord[]);

test('the first draw shows at once, and what lands after it fades', () => {
  const shell = new FakeElement();
  insert(main, [shell]);
  paint();
  const late = new FakeElement();
  insert(shell, [late]);
  assert.deepEqual([shell.animated, late.animated], [0, 1]);
});

test('a page change shows the new page at once; late sections fade, but not art, skeletons or nested nodes', () => {
  const newPage = new FakeElement();
  insert(main, [newPage], 1);
  paint();
  assert.equal(newPage.animated, 0, 'the new page itself never fades');
  const section = new FakeElement();
  const row = new FakeElement();
  row.parentElement = section;
  const art = new FakeImage('IMG');
  const skeleton = new FakeElement('SPAN', ['skeleton']);
  const lateRoot = new FakeElement('SECTION');
  insert(newPage, [section, row, art, skeleton]);
  insert(main, [lateRoot]);
  assert.deepEqual(
    [section, row, art, skeleton, lateRoot].map(node => node.animated),
    [1, 0, 0, 0, 1]
  );
});

test('reduced motion leaves late content alone', () => {
  motion.reduced = true;
  insert(main, [new FakeElement()], 1);
  paint();
  const quiet = new FakeElement();
  insert(main, [quiet]);
  motion.reduced = false;
  assert.equal(quiet.animated, 0);
});

test('content after the arrival window pops in as before', t => {
  insert(main, [new FakeElement()], 1);
  paint();
  const later = performance.now() + 1300;
  t.mock.method(performance, 'now', () => later);
  const settled = new FakeElement();
  insert(main, [settled]);
  assert.equal(settled.animated, 0);
});

test('rows already on screen never fade back in when re-sorted or redrawn', () => {
  insert(main, [new FakeElement()], 1);
  paint();
  const tbody = new FakeElement('TBODY');
  const row = new FakeElement('TR');
  insert(tbody, [row], 1);
  assert.equal(row.animated, 0);
});

test('a page body replacing its own skeleton fades in and is not taken for a page change', () => {
  insert(main, [new FakeElement()], 1);
  paint();
  const loading = new FakeElement('SECTION');
  loading.holdsSkeleton = true;
  const body = new FakeElement('SECTION');
  insert(main, [body], [loading]);
  assert.equal(body.animated, 1);
});

test('a page arriving in place of the chunk fallback shows at once', () => {
  const fallback = new FakeElement('DIV', ['chunk-fallback']);
  fallback.holdsSkeleton = true;
  insert(main, [fallback], 1);
  paint();
  const page = new FakeElement('SECTION');
  insert(main, [page], [fallback]);
  assert.equal(page.animated, 0);
});

test('leaving a page still loading shows the next one at once', () => {
  insert(main, [new FakeElement()], 1);
  paint();
  const loading = new FakeElement('SECTION');
  loading.holdsSkeleton = true;
  place.pathname = '/players';
  const next = new FakeElement('SECTION');
  insert(main, [next], [loading]);
  place.pathname = '/';
  assert.equal(next.animated, 0);
});

test('skeleton frames never fade; they wait to show', () => {
  insert(main, [new FakeElement()], 1);
  paint();
  const frame = new FakeElement('DIV', ['arche', 'arche-skeleton']);
  insert(main, [frame]);
  assert.equal(frame.animated, 0);
});

test('what lands before the new page first paints is part of it, so it never fades', () => {
  const loading = new FakeElement('SECTION');
  loading.holdsSkeleton = true;
  insert(main, [loading], 1);
  const body = new FakeElement('SECTION');
  insert(main, [body], [loading]);
  paint();
  assert.equal(body.animated, 0);
});

test('content replacing a skeleton that has begun to show swaps in without a fade', t => {
  insert(main, [new FakeElement()], 1);
  paint();
  const later = performance.now() + 450;
  t.mock.method(performance, 'now', () => later);
  const loading = new FakeElement('SECTION');
  loading.holdsSkeleton = true;
  const body = new FakeElement('SECTION');
  insert(main, [body], [loading]);
  assert.equal(body.animated, 0);
});
