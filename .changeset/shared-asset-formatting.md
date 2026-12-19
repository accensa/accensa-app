---
'@accensa/sdk': major
---

Rename the stroop formatter export to `formatStroops` so only the currency helper is named `formatPrice`. Share one `parseAssetCode` implementation across the SDK and web app, support colon and hyphen asset identifiers, and return `UNKNOWN` for issuer-only identifiers instead of inventing a code.
