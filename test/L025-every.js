// L025-every: `every x in xs {…}` and `every k, v in xs {…}`, universal quantification
// (DESIGN.md "Leaves"). Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const holds = (body, extra = {}) => {
  const modules = [`package test\n\np if {\n\t${body}\n}\n`];
  return JSON.parse(rego({ query: 'data.test.p = x', modules, ...extra }))
    .map((row) => row.bindings.x);
};

test('empty domains hold vacuously', () => {
  assert.deepEqual(holds('every x in [] { x != x }'), [true]);
  assert.deepEqual(holds('every x in set() { x != x }'), [true]);
  assert.deepEqual(holds('every x in {} { x != x }'), [true]);
  assert.deepEqual(holds('every _ in [1] {}'), [true]);
});

test('undefined and non-collection domains are undefined, not true', () => {
  assert.deepEqual(holds('every _ in input { true }'), []);
  assert.deepEqual(holds('every _ in data.foo { true }'), []);
  assert.deepEqual(holds('every v in 42 { v > 1 }'), []);
  assert.deepEqual(holds('every v in "foobar" { v > 1 }'), []);
  assert.deepEqual(holds('every v in true { v > 1 }'), []);
  assert.deepEqual(holds('every v in null { v > 1 }'), []);
  assert.deepEqual(holds('every v in input { v > 1 }', { input: '1' }), []);
});

test('key and value over arrays, objects and sets', () => {
  assert.deepEqual(holds('every k, v in ["a", "b"] { k < 2; v != "" }'), [true]);
  assert.deepEqual(holds('every k, v in {"a": 1, "b": 2} { k != ""; v > 0 }'), [true]);
  assert.deepEqual(holds('every k, v in {"a": 1} { k == "b"; v > 0 }'), []);
  assert.deepEqual(holds('every v in {"a": 1, "b": 2} { v > 0 }'), [true]);
  assert.deepEqual(holds('every k, v in {1, 2} { k == v }'), [true]);
  assert.deepEqual(holds('every v in [1, 2] { v != 1 }'), []);
  assert.deepEqual(holds('every v in [1, 2] { v != 2 }'), []);
});

test('bindings stay inside; the domain is read per outer env', () => {
  const modules = ['package test\n\np contains v if {\n\tevery v in [1, 2] { v < 3 }\n\tv := 10\n\tv > 3\n}\n'];
  const rows = JSON.parse(rego({ query: 'data.test.p = x', modules }));
  assert.deepEqual(rows.map((row) => row.bindings.x), [[10]]);
  const input = '{"servers":[{"ports":["80","443"]},{"ports":["80"]}]}';
  assert.deepEqual(
    holds('some s in input.servers; every port in s.ports { port != 443 }', { input }),
    [true],
  );
  assert.deepEqual(holds('every xs in [[1, 2], [3]] { every x in xs { x > 0 } }'), [true]);
  assert.deepEqual(holds('every x in input.xs { x > 0 } with input.xs as [1, 2]'), [true]);
});

test('key and value are variables only', () => {
  assert.throws(() => holds('every 1 in [1] { true }'), /expected variable/);
  assert.throws(() => holds('every x, 2 in [1] { true }'), /expected variable/);
  assert.throws(() => holds('every x [1] { true }'), /expected "in"/);
});
