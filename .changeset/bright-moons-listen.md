---
'@accensa/sdk': minor
---

BREAKING CHANGE: `verifyAuth`/`verifyToken` now require a positive numeric `exp` claim

A token with no `exp` claim, or with an `exp` that is not a positive number
(string, zero, negative, null, boolean), is now rejected with
`Missing exp claim` / `Invalid exp claim` instead of being accepted
indefinitely. Tokens minted with a normal `exp` are unaffected; the
`clockTolerance` option behaves exactly as before.
