---
'@accensa/sdk': patch
---

fix(sdk): enforce the `nbf` (not-before) claim in token verification

`verifyToken` now rejects a token whose `nbf` lies further in the future than
`clockTolerance` with `Token not yet valid`, applying the same tolerance used
for `exp` in the opposite direction. A present `nbf` that is not a finite
number is rejected with `Invalid nbf claim`. The `exp` rule and result shape
are unchanged.
