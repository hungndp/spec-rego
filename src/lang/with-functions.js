// L030-with-functions: `with` on functions and builtins (DESIGN.md "Leaves"). A function or builtin target is
// replaced, for the duration of one literal, by a plain value (every call answers it), by another function, or by
// a builtin (calls dispatch there instead). The replacement term is read in the caller's context, before any of
// the literal's replacements apply, so a replacement function that calls the replaced name sees the original
// definition rather than itself. Replacements stack in the context's overrides, so a nested `with` sees the
// outer ones and an inner replacement of the same name shadows the outer until its literal ends. Input and data
// modifiers in the same literal are applied in the same pass, in the shape L029's document reader consumes.

import { walk } from '../core/ast-walk.js';
import { catalogueEntry } from '../core/catalogue.js';
import { onStageError } from '../core/compile.js';
import { CODES } from '../core/errors.js';
import { evalLiteral, evaluate, intercept, match } from '../core/eval.js';
import { landedNode } from '../core/landed.js';
import { keysOf, startsWith } from '../core/paths.js';
import { defineHook } from '../core/registry.js';
import { nodeAt } from '../core/rule-tree.js';
import { holds, isObject, objectOf } from '../core/value.js';

// The identity a call dispatch and a `with` target share: a function by its data path, a builtin by its name.
const functionKey = (path) => `function:${JSON.stringify(path)}`;
const builtinKey = (name) => `builtin:${name}`;

function dottedName(term) {
  if (term.kind === 'Var') return term.name;
  if (term.kind !== 'Ref' || term.head.kind !== 'Var') return null;
  const parts = [term.head.name];
  for (const seg of term.path) {
    if (seg.kind !== 'Scalar' || typeof seg.value !== 'string') return null;
    parts.push(seg.value);
  }
  return parts.join('.');
}

// What one modifier replaces: {kind: 'function'|'builtin', key, path?} or a document {kind: 'input'|'data', path}.
function targetOf(target, tree) {
  const root = target.kind === 'Var' ? target.name : target.head?.name;
  const path = keysOf(target.path ?? []);
  if (root === 'data' && !path.includes(undefined)
    && nodeAt(tree, path)?.rules?.kind === 'function') {
    return { kind: 'function', key: functionKey(path), path };
  }
  if (root !== 'input' && root !== 'data') {
    const name = dottedName(target);
    if (name !== null && catalogueEntry(name) !== undefined) {
      return { kind: 'builtin', key: builtinKey(name), name };
    }
  }
  return { kind: root, path };
}

// A replacement term that names a function or a builtin replaces by that callable; anything else is a value term
// to evaluate in the caller's env. A bound local of a builtin's name is a value, not the builtin.
function callableOf(term, env) {
  if (term.kind === 'Ref' && term.head.kind === 'Var' && term.head.name === 'data' && !env.isBound('data')) {
    const path = keysOf(term.path);
    if (!path.includes(undefined)
      && nodeAt(env.ctx.program.tree, path)?.rules?.kind === 'function') {
      return { type: 'call', target: { kind: 'function', path } };
    }
    return null;
  }
  const name = dottedName(term);
  const head = term.kind === 'Var' ? term.name : term.head?.name;
  if (name !== null && head !== 'data' && head !== 'input' && !env.isBound(head)
    && catalogueEntry(name) !== undefined) {
    return { type: 'call', target: { kind: 'builtin', name } };
  }
  return null;
}

function replaceAt(doc, path, value) {
  if (path.length === 0) return value;
  const [key, ...rest] = path;
  const pairs = isObject(doc) ? [...doc.entries()] : [];
  pairs.push([key, replaceAt(isObject(doc) ? doc.get(key) : undefined, rest, value)]);
  return objectOf(pairs);
}

// The withData record L029's ref reader walks: a patch document plus the replaced target paths.
function addDataTarget(view, path, value) {
  const targets = view?.targets ?? [];
  const covered = targets.some((target) => startsWith(path, target));
  const kept = covered ? targets : [...targets.filter((target) => !startsWith(target, path)), path];
  return { patch: replaceAt(view?.patch, path, value), targets: kept };
}

function pushReplacement(overrides, key, replacement, batch) {
  const stacks = new Map(overrides?.withFunctions ?? []);
  stacks.set(key, [...(stacks.get(key) ?? []), { ...replacement, batch }]);
  return { ...overrides, withFunctions: stacks };
}

function* modifierValues(mods, env, index, acc) {
  if (index === mods.length) {
    yield [acc, env];
    return;
  }
  const { target, value } = mods[index];
  const callable = target.kind === 'function' || target.kind === 'builtin' ? callableOf(value, env) : null;
  if (callable !== null) {
    yield* modifierValues(mods, env, index + 1, [...acc, callable]);
    return;
  }
  for (const [v, bound] of evaluate(value, env)) {
    const replacement = target.kind === 'function' || target.kind === 'builtin' ? { type: 'value', value: v } : v;
    yield* modifierValues(mods, bound, index + 1, [...acc, replacement]);
  }
}

function contextWith(ctx, mods, values, batch) {
  let { input, overrides } = ctx;
  mods.forEach((mod, index) => {
    if (mod.target.kind === 'input') input = replaceAt(input, mod.target.path, values[index]);
    else if (mod.target.kind === 'data') {
      overrides = { ...overrides, withData: addDataTarget(overrides?.withData, mod.target.path, values[index]) };
    } else overrides = pushReplacement(overrides, mod.target.key, values[index], batch);
  });
  return ctx.derive({ input, overrides });
}

function* evalModified(literal, env, mods) {
  const inner = { ...literal, with: [] };
  for (const [values, bound] of modifierValues(mods, env, 0, [])) {
    const scoped = bound.withContext(contextWith(env.ctx, mods, values, {}));
    if (inner.negated && landedNode('Not') === undefined) {
      const answers = evalLiteral({ ...inner, negated: false }, scoped)[Symbol.iterator]();
      if (answers.next().done) yield env;
      else answers.return?.();
    } else {
      for (const result of evalLiteral(inner, scoped)) yield result.withContext(env.ctx);
    }
  }
}

function evalWith(literal, env, next) {
  const mods = literal.with.map(({ target, value }) => ({
    target: targetOf(target, env.ctx.program.tree),
    value,
  }));
  // A literal with only document modifiers is L029's, exactly as before this leaf.
  if (!mods.some(({ target }) => target.kind === 'function' || target.kind === 'builtin')) return next();
  return evalModified(literal, env, mods);
}

intercept('literal', 'With', evalWith);

// The stack of replacements for one call target in this context, top last.
function stackOf(ctx, key) {
  return ctx.overrides?.withFunctions?.get(key) ?? [];
}

function callKey(call) {
  if (call.target?.kind === 'function') return functionKey(call.target.path);
  if (call.target?.kind === 'builtin') return builtinKey(call.target.name);
  return null;
}

// The context a replacement callable runs under: every replacement its own `with` literal installed popped, so
// the names it reads are as they were outside that literal (an outer replacement, or the original definition) —
// simultaneous replacements of two names by each other swap, rather than chasing each other round.
function poppedContext(ctx, replacement) {
  const stacks = new Map([...ctx.overrides.withFunctions].map(([key, stack]) => [
    key, stack.at(-1)?.batch === replacement.batch ? stack.slice(0, -1) : stack,
  ]));
  return ctx.derive({ overrides: { ...ctx.overrides, withFunctions: stacks } });
}

function targetArity(call, env) {
  if (call.target.kind === 'builtin') return catalogueEntry(call.target.name)?.arity;
  const ruleSet = nodeAt(env.ctx.program.tree, call.target.path)?.rules;
  return ruleSet?.rules[0]?.args?.length ?? ruleSet?.default?.args?.length;
}

function* argumentTuples(terms, env, index, acc) {
  if (index === terms.length) {
    yield [acc, env];
    return;
  }
  for (const [value, bound] of evaluate(terms[index], env)) {
    yield* argumentTuples(terms, bound, index + 1, [...acc, value]);
  }
}

// A value replacement answers every call with the value: the input arguments still evaluate (they may bind or
// be undefined), and a captured-result argument unifies with the value and answers true.
function* valueCall(call, replacement, env) {
  const arity = targetArity(call, env);
  if (arity === undefined || (call.args.length !== arity && call.args.length !== arity + 1)) return;
  const output = call.args.length === arity + 1 ? call.args[arity] : null;
  for (const [, bound] of argumentTuples(call.args.slice(0, arity), env, 0, [])) {
    if (output === null) yield [replacement.value, bound];
    else for (const matched of match(output, replacement.value, bound)) yield [true, matched];
  }
}

function* replacedCall(call, env, replacement) {
  if (replacement.type === 'value') {
    yield* valueCall(call, replacement, env);
    return;
  }
  const scoped = env.withContext(poppedContext(env.ctx, replacement));
  for (const [value, bound] of evaluate({ ...call, target: replacement.target }, scoped)) {
    yield [value, bound.withContext(env.ctx)];
  }
}

intercept('node', 'Call', (call, env, next) => {
  const key = callKey(call);
  const stack = key === null ? [] : stackOf(env.ctx, key);
  if (stack.length === 0) return next();
  return replacedCall(call, env, stack.at(-1));
});

// A standalone call literal normally reaches the builtin machinery without evaluating the call node, so a
// replaced builtin (or function) named by the literal itself is evaluated here instead.
intercept('literal', 'Expr', (literal, env, next) => {
  if (literal.term.kind !== 'Call') return next();
  const key = callKey(literal.term);
  if (key === null || stackOf(env.ctx, key).length === 0) return next();
  return (function* () {
    for (const [value, bound] of evaluate(literal.term, env)) {
      if (holds(value)) yield bound;
    }
  })();
});

// The safety check reads a builtin named as a replacement (or as the target) as an unbound variable: `with f as
// count` binds nothing, the name is the builtin itself. An unsafe-variable refusal naming only such heads is
// this leaf's construct, not OPA's error, so compilation goes on; any other unsafe name keeps the refusal.
function builtinHeads(program) {
  const heads = new Set();
  const roots = [...program.modules.flatMap((mod) => mod.rules), ...program.query];
  walk(roots, (node) => {
    for (const { target, value } of node.with ?? []) {
      for (const term of [target, value]) {
        const name = dottedName(term);
        if (name !== null && catalogueEntry(name) !== undefined) {
          heads.add(term.kind === 'Var' ? term.name : term.head.name);
        }
      }
    }
  });
  return heads;
}

onStageError((stage, error, program) => {
  if (stage !== 'modules' || program.tree === null || !Array.isArray(error?.errors)) return false;
  const heads = builtinHeads(program);
  return error.errors.every(({ code, message }) => {
    const name = /^var (\S+) is unsafe$/.exec(message)?.[1];
    return code === CODES.unsafeVar && name !== undefined && heads.has(name);
  });
});

// DESIGN.md's hook: the overrides a function or builtin target replaced by `value` installs on `ctx`.
defineHook('with-function', (target, value, ctx) => {
  const classified = targetOf(target, ctx.program.tree);
  if (classified.kind !== 'function' && classified.kind !== 'builtin') return ctx.overrides;
  return pushReplacement(ctx.overrides, classified.key, { type: 'value', value }, {});
});
