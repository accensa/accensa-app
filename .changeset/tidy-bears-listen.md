---
'@accensa/sdk': patch
---

fix(sdk): accept the `Bearer` authorization scheme case-insensitively

`verifyAuth` compared the scheme exactly against `Bearer`, so a correct token
sent as `bearer` or `BEARER` was refused with `Invalid authorization format`.
The scheme is now matched without regard to case, as required by RFC 7235.
Every other check (token presence, signature, expiry, issuer) is unchanged.
