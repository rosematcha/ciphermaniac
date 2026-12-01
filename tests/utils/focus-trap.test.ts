/**
 * Tab inside a modal layer: focus wraps between its first and last controls,
 * comes back in from outside, and a layer with nothing to focus holds it.
 */

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { focusableIn, keepTabIn } from '../../src/lib/focusTrap.ts';

interface FakeElement {
  name: string;
  tabIndex: number;
  focus: () => void;
}

const doc = globalThis as unknown as { document?: { activeElement: unknown } };
afterEach(() => {
  delete doc.document;
});

function layer(names: string[]) {
  const focused: string[] = [];
  const nodes: FakeElement[] = names.map(name => ({
    name,
    // An `off` control is out of the tab order, as a roving radio that isn't chosen is.
    tabIndex: name.startsWith('off') ? -1 : 0,
    focus: () => {
      focused.push(name);
      doc.document = { activeElement: nodes.find(n => n.name === name) };
    }
  }));
  const root = {
    querySelectorAll: () => nodes,
    contains: (node: unknown) => nodes.includes(node as FakeElement)
  } as unknown as HTMLElement;
  return { root, nodes, focused };
}

function tab(shiftKey = false, key = 'Tab') {
  let prevented = false;
  return {
    event: { key, shiftKey, preventDefault: () => (prevented = true) } as unknown as KeyboardEvent,
    prevented: () => prevented
  };
}

test('only tab stops count', () => {
  const { root } = layer(['close', 'off-save', 'name']);
  assert.deepEqual(
    focusableIn(root).map(node => (node as unknown as FakeElement).name),
    ['close', 'name']
  );
});

test('Shift+Tab from a chosen radio past the first wraps to the last control', () => {
  const { root, nodes, focused } = layer(['off-day2', 'top128', 'off-cut', 'place']);
  doc.document = { activeElement: nodes[1] };
  keepTabIn(root, tab(true).event);
  assert.deepEqual(focused, ['place']);
});

test('Tab from the last control wraps to the first, and Shift+Tab from the first to the last', () => {
  const { root, nodes, focused } = layer(['close', 'name', 'send']);
  doc.document = { activeElement: nodes[2] };
  const forward = tab();
  keepTabIn(root, forward.event);
  assert.equal(forward.prevented(), true);
  const back = tab(true);
  keepTabIn(root, back.event);
  assert.deepEqual(focused, ['close', 'send']);
});

test('Tab in the middle moves on as usual, and other keys pass through', () => {
  const { root, nodes, focused } = layer(['close', 'name', 'send']);
  doc.document = { activeElement: nodes[1] };
  const middle = tab();
  keepTabIn(root, middle.event);
  const enter = tab(false, 'Enter');
  keepTabIn(root, enter.event);
  assert.deepEqual([middle.prevented(), enter.prevented(), focused], [false, false, []]);
});

test('focus outside the layer comes back in', () => {
  const { root, focused } = layer(['close', 'send']);
  doc.document = { activeElement: { name: 'page behind' } };
  keepTabIn(root, tab().event);
  keepTabIn(root, tab(true).event);
  assert.deepEqual(focused, ['close', 'send']);
});

test('a layer with nothing to focus keeps Tab from leaving', () => {
  const { root } = layer([]);
  const pressed = tab();
  keepTabIn(root, pressed.event);
  assert.equal(pressed.prevented(), true);
});

test('Shift+Tab from the layer itself, focused on open, wraps to its last control', () => {
  const { root, focused } = layer(['close', 'name', 'send']);
  // The layer contains itself, as a real element does.
  const contains = root.contains.bind(root);
  (root as unknown as { contains: (n: unknown) => boolean }).contains = n => n === root || contains(n as Node);
  doc.document = { activeElement: root };
  const press = tab(true);
  keepTabIn(root, press.event);
  assert.equal(press.prevented(), true);
  assert.deepEqual(focused, ['send']);
});
