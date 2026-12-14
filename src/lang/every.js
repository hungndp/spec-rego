// L025-every: `every x in xs {…}` and `every k, v in xs {…}`, universal quantification
// (DESIGN.md "Leaves"). OPA rewrites it as a call of internal.every with the key and value
// declared: the domain is evaluated once per value it takes, and the body must hold for
// every pair of the domain — an array's indices and elements, an object's entries in key
// order, a set's members each with themselves. An empty domain holds vacuously. A domain
// that is no collection, or undefined, makes the literal undefined rather than true: the
// quantification never ran. Bindings made for a pair, and inside the body, stay inside:
// the literal yields the outer env unchanged, once per domain value that satisfies it.
// The declared variables' scope and its errors are the locals stage's (L012-assign).
//
// The key and value are variables only, unlike `some … in`'s patterns; anything else in
// their place is a parse error, as OPA has it. The domain is a whole term. The head this
// lands over answers Every literals in its evaluation core, wrongly for a key over an
// object (it yields nothing where entries should be checked), so the evaluator here
// stands in front of it by intercept, as L024-some-in's does.

import { evalBody, evaluate, intercept, match } from '../core/eval.js';
import { num } from '../core/number.js';
import { defineNode, defineSyntax } from '../core/registry.js';
import { isArray, isObject, isSet } from '../core/value.js';

// One declared variable of the quantification; `token` in parseEvery is the `every` token,
// already consumed by the parser core when this syntax is called.
const parseDeclared = (p) => {
  const tok = p.next();
  if (tok.type === 'ident') return { kind: 'Var', name: tok.value, text: tok.text };
  return p.fail('expected variable');
};

function parseEvery(p, token) {
  const declared = [parseDeclared(p)];
  if (p.accept(',')) declared.push(parseDeclared(p));
  const value = declared.pop();
  const key = declared.pop() ?? null;
  p.expect('in');
  const domain = p.parseTerm(0);
  p.expect('{');
  const body = p.parseBody('}');
  return { kind: 'Every', text: p.text(token), key, value, domain, body, negated: false, with: [] };
}

defineSyntax('literal', 'every', parseEvery);

// The pairs a domain value quantifies over, or null when it is no collection at all.
function pairsOf(domain) {
  if (isObject(domain)) return domain.entries();
  const pairs = [];
  if (isSet(domain)) {
    for (const member of domain.values()) pairs.push([member, member]);
    return pairs;
  }
  if (!isArray(domain)) return null;
  domain.forEach((element, index) => pairs.push([num(BigInt(index)), element]));
  return pairs;
}

// Whether the body holds for one pair: some env matching key and value under which the
// whole body holds. Only existence matters, so the search stops at the first such env.
function pairHolds(literal, pair, env) {
  const keyEnvs = literal.key === null ? [env] : match(literal.key, pair[0], env);
  for (const e1 of keyEnvs) {
    for (const e2 of match(literal.value, pair[1], e1)) {
      const it = evalBody(literal.body, e2)[Symbol.iterator]();
      const holds = !it.next().done;
      it.return?.();
      if (holds) return true;
    }
  }
  return false;
}

function* evalEvery(literal, env) {
  for (const [domain, e] of evaluate(literal.domain, env)) {
    const pairs = pairsOf(domain);
    if (pairs === null) continue;
    if (pairs.every((pair) => pairHolds(literal, pair, e))) yield e;
  }
}

defineNode('Every', evalEvery);

intercept('literal', 'Every', (literal, env) => evalEvery(literal, env));
