import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const valuesOf = (query, setup = {}) => JSON.parse(rego({ query, ...setup }))
  .map(({ bindings }) => bindings.x);
const mod = (body) => ({ modules: [`package t\n${body}`], query: 'data.t.p = x' });

const cases = [
  ['value replacement', mod('f(_) := 2\np := y if y = f(true) with f as 1'), [1]],
  ['function replacement', mod('f(_) := 2\ng(_) := 1\np := y if y = f(true) with f as g'), [1]],
  ['captured result, function replacement',
    mod('f(_) := 2\ng(_) := 1\np if f(true, 1) with f as g'), [true]],
  ['builtin replacement', mod('f(_) := 2\np := y if y = f([1, 2]) with f as count'), [2]],
  ['captured result, builtin replacement', mod('f(_) := 2\np if f([1], 1) with f as count'), [true]],
  ['replacement sees the original definition',
    mod('f(x) := 2\ng(x) := f(x)\np := y if y := f(1) with f as g'), [2]],
  ['rule replacement', mod('f(_) := 2\nf0 := 1\np := y if y = f(true) with f as f0'), [1]],
  ['local variable replacement',
    mod('f(1) = 2\np if { my_var := 1\n q with f as my_var }\nq if f(1) == 1'), [true]],
  ['indirect call through another rule',
    mod('f(_) := 1\np if q with f as [1 | true][0]\nq if f([1, 2, 3]) == 1'), [true]],
  ['nested replacements stack',
    mod('f(_) := 1\ng(_) := 0\np if { v := 3\n m with f as v }\nm if { v := 300\n n with g as v }\nn if { f(0) == 3\n g(0) == 300 }'),
    [true]],
  ['builtin target replaced by a value', { query: 'x = count([1, 2]) with count as 9' }, [9]],
  ['builtin target, captured result', { query: 'count([1], x) with count as 9' }, [9]],
  ['two functions at once',
    mod('f(_) := 1\ng(_) := 2\np := y if y = [f(0), g(0)] with f as 10 with g as 20'), [[10, 20]]],
  ['simultaneous swap', mod('f(_) := 1\ng(_) := 2\np := y if y = [f(0), g(0)] with f as g with g as f'),
    [[2, 1]]],
  ['mixed with an input replacement',
    { ...mod('f(_) := 2\np := y if y = f(input.x) with f as 7 with input.x as 3'), input: '{"x":1}' }, [7]],
  ['mixed with a data replacement',
    { ...mod('f(_) := 2\np := y if y = [f(1), data.cfg.a] with f as 7 with data.cfg.a as 5'),
      data: '{"cfg":{"a":0}}' },
    [[7, 5]]],
  ['arity two value replacement', mod('f(a, b) := a + b\np := y if y = f(1, 2) with f as 9'), [9]],
  ['undefined replacement value', { ...mod('f(_) := 2\np := y if y = f(1) with f as input.missing'), input: '{}' },
    []],
  ['false replacement value', mod('f(_) := 2\np if f(1) with f as false'), []],
  ['negated literal under the replacement', mod('f(_) := 2\np if not f(1) == 2 with f as 3'), [true]],
  ['the replacement ends with its literal',
    mod('f(_) := 2\np := y if { a := f(1) with f as 9\n y = [a, f(1)] }'), [[9, 2]]],
];

for (const [name, setup, expected] of cases) {
  test(name, () => {
    assert.deepEqual(valuesOf(setup.query, setup), expected);
  });
}
