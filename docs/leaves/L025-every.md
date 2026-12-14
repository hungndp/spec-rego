# L025-every: `every … in … {…}`

`every x in xs {…}` and `every k, v in xs {…}`, universal quantification, as OPA v1.23.0
writes it: a call of `internal.every` with the key and value declared. The domain is
evaluated once per value it takes, and the body must hold for every pair of the domain —
an array's indices and elements, an object's entries in key order, a set's each member
with itself. An empty domain holds vacuously; a domain that is no collection, or
undefined, makes the literal undefined rather than true. Bindings made for a pair, and
inside the body, stay inside: the literal yields the outer env unchanged. The key and
value are variables only, unlike `some … in`'s patterns; the domain is read as a whole
term. The declared variables' scope and its errors are the locals stage's. Evaluated by
intercept in front of the evaluation core, whose own Every answer skips a key over an
object.
