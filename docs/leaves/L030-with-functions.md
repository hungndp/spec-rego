# L030-with-functions: `with` on functions and builtins

`expr with f as …` where `f` is a function or a builtin, as OPA v1.23.0 writes it. The
replacement is a plain value (every call answers it, a captured-result argument unifies
with it), another function, or a builtin (calls dispatch there, captured form included).
Replacement terms are read in the caller's context before any of the literal's
replacements apply, and a replacement callable runs with its own literal's replacements
popped, so it sees the original definitions and simultaneous replacements of two names
by each other swap. Replacements stack in the context's overrides: a nested `with` sees
the outer ones, an inner replacement of the same name shadows the outer for its literal,
and indirect calls through other rules see them all. Input and data modifiers in the
same literal apply in the same pass. A builtin named as target or replacement is the
builtin itself, not an unbound variable, so the safety stage's refusal of that name is
reviewed away. Evaluated by intercepts in front of the `With` literal, call dispatch,
and a standalone call literal, whose builtin path otherwise bypasses call evaluation.
