import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepInside, popoverPosition } from '../src/lib/popover.js';

const viewport = { width: 1000, height: 800 };
const box = (top, left, height = 20, width = 30) => ({ top, bottom: top + height, left, right: left + width });

test('a menu opens below its button when there is room, filling the space down to the edge', () => {
  const { top, bottom, maxHeight } = popoverPosition(box(100, 500), viewport);
  assert.deepEqual({ top, bottom, maxHeight }, { top: '124px', bottom: 'auto', maxHeight: '668px' });
});

test('a menu opens above a button near the bottom, filling the space up to the edge', () => {
  const { top, bottom, maxHeight } = popoverPosition(box(700, 500), viewport);
  assert.deepEqual({ top, bottom, maxHeight }, { top: 'auto', bottom: '104px', maxHeight: '688px' });
});

test('a menu opens below when that leaves 200px or less but more than above', () => {
  assert.equal(popoverPosition(box(10, 500, 700), viewport).top, '714px');
  assert.equal(popoverPosition(box(300, 500, 400), viewport).top, 'auto', 'less room below than above');
  assert.equal(popoverPosition(box(580, 500), viewport).top, 'auto', 'exactly 200px below, more above');
  assert.equal(popoverPosition(box(100, 500, 100), { width: 1000, height: 300 }).top, 'auto', 'as much room above as below');
});

test('a menu lines up with its button\'s right edge, or its left edge when asked or short of room', () => {
  const right = popoverPosition(box(100, 500), viewport);
  assert.deepEqual([right.left, right.right], ['', '470px']);
  const left = popoverPosition(box(100, 500), viewport, 'left');
  assert.deepEqual([left.left, left.right], ['500px', '']);
  const narrow = popoverPosition(box(100, 100, 20, 30), viewport);
  assert.deepEqual([narrow.left, narrow.right], ['100px', ''], 'a right edge under 240px from the left');
  assert.equal(popoverPosition(box(100, 900), viewport, 'left').left, '760px', 'never past the right edge');
  assert.equal(popoverPosition(box(100, 2), viewport, 'left').left, '8px', 'never past the left edge');
  assert.equal(popoverPosition(box(100, 990, 20, 30), viewport).right, '8px');
  assert.equal(popoverPosition(box(100, 210, 20, 30), viewport).right, '760px', 'a right edge exactly 240px from the left');
  assert.equal(
    popoverPosition(box(100, 208, 20, 30), { width: 245, height: 800 }).right,
    '8px',
    'a narrow window measures from 8px inside its own right edge',
  );
});

test('keepInside moves an open menu left until it fits, never past the left edge', () => {
  assert.equal(keepInside({ left: 900, right: 1050 }, 1000), '842px');
  assert.equal(keepInside({ left: 20, right: 1100 }, 1000), '8px');
  assert.equal(keepInside({ left: 700, right: 993 }, 1000), '699px', 'one pixel over');
  assert.equal(keepInside({ left: 700, right: 992 }, 1000), null, 'exactly 8px from the edge');
  assert.equal(keepInside({ left: 700, right: 900 }, 1000), null);
});
