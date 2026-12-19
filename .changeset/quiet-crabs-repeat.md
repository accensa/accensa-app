---
'@accensa/sdk': patch
---

fix(sdk): restore base64url padding before decoding tokens

`verifyToken` passed base64url segments straight to `atob` after swapping
`-`/`_`, without restoring the `=` padding that base64url drops. The payload
and signature are now decoded through one `decodeBase64Url` helper that
restores the padding, validates the alphabet, and rejects the one segment
length no amount of padding can repair — with this module's
`Invalid token format` error instead of an engine-specific `atob` message.
