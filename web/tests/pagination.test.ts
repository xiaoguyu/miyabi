import assert from 'node:assert/strict'
import { test } from 'vitest'

import { getPageNumbers, parseJumpPage, totalPages } from '@/lib/pagination'

test('total page count normalizes missing, empty and fractional totals', () => {
  assert.equal(totalPages(undefined, 20), 1)
  assert.equal(totalPages(null, 20), 1)
  assert.equal(totalPages(0, 20), 1)
  assert.equal(totalPages(1, 20), 1)
  assert.equal(totalPages(20, 20), 1)
  assert.equal(totalPages(21, 20), 2)
  assert.equal(totalPages(40, 20), 2)
  assert.equal(totalPages(41, 20), 3)
  assert.equal(totalPages(5.5, 2), 3)
  assert.equal(totalPages(-5, 20), 1)
  assert.equal(totalPages(5, 0), 5)
  assert.equal(totalPages(5, -1), 5)
  assert.equal(totalPages(5, 2.5), 2)
})

test('small totals list every page', () => {
  assert.deepEqual(getPageNumbers(1, 1), [1])
  assert.deepEqual(getPageNumbers(2, 2), [1, 2])
  assert.deepEqual(getPageNumbers(1, 4), [1, 2, 3, 4])
  assert.deepEqual(getPageNumbers(3, 5), [1, 2, 3, 4, 5])
  assert.deepEqual(getPageNumbers(1, 9), [1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.deepEqual(getPageNumbers(1, 10), [1, 2, 3, 4, 5, 'ellipsis-right', 10])
})

test('near the start shows a 5-page window and the last page', () => {
  assert.deepEqual(getPageNumbers(1, 30), [1, 2, 3, 4, 5, 'ellipsis-right', 30])
  assert.deepEqual(getPageNumbers(2, 30), [1, 2, 3, 4, 5, 'ellipsis-right', 30])
  assert.deepEqual(getPageNumbers(3, 30), [1, 2, 3, 4, 5, 'ellipsis-right', 30])
})

test('an ellipsis never hides a single page', () => {
  assert.deepEqual(getPageNumbers(4, 30), [1, 2, 3, 4, 5, 6, 'ellipsis-right', 30])
  assert.deepEqual(getPageNumbers(5, 30), [1, 2, 3, 4, 5, 6, 7, 'ellipsis-right', 30])
  assert.deepEqual(getPageNumbers(26, 30), [1, 'ellipsis-left', 24, 25, 26, 27, 28, 29, 30])
})

test('in the middle shows first, 5-page window, last with both ellipses', () => {
  assert.deepEqual(getPageNumbers(6, 30), [1, 'ellipsis-left', 4, 5, 6, 7, 8, 'ellipsis-right', 30])
  assert.deepEqual(getPageNumbers(15, 30), [
    1,
    'ellipsis-left',
    13,
    14,
    15,
    16,
    17,
    'ellipsis-right',
    30
  ])
})

test('near the end shows the first page and a 5-page window', () => {
  assert.deepEqual(getPageNumbers(28, 30), [1, 'ellipsis-left', 26, 27, 28, 29, 30])
  assert.deepEqual(getPageNumbers(29, 30), [1, 'ellipsis-left', 26, 27, 28, 29, 30])
  assert.deepEqual(getPageNumbers(30, 30), [1, 'ellipsis-left', 26, 27, 28, 29, 30])
})

test('out-of-range and fractional input is clamped', () => {
  assert.deepEqual(getPageNumbers(99, 30), [1, 'ellipsis-left', 26, 27, 28, 29, 30])
  assert.deepEqual(getPageNumbers(0, 30), [1, 2, 3, 4, 5, 'ellipsis-right', 30])
  assert.deepEqual(getPageNumbers(2, 4.9), [1, 2, 3, 4])
})

test('parseJumpPage validates positive integers and clamps to total pages', () => {
  assert.equal(parseJumpPage('', 30), null)
  assert.equal(parseJumpPage('   ', 30), null)
  assert.equal(parseJumpPage('0', 30), null)
  assert.equal(parseJumpPage('-1', 30), null)
  assert.equal(parseJumpPage('1.5', 30), null)
  assert.equal(parseJumpPage('abc', 30), null)
  assert.equal(parseJumpPage('1', 30), 1)
  assert.equal(parseJumpPage(' 15 ', 30), 15)
  assert.equal(parseJumpPage('99', 30), 30)
  assert.equal(parseJumpPage('5', 0), 1)
})
