# @accensa/sdk

Middleware hook and receipt verification for Accensa, the merchant back-office for x402 sellers on Stellar.

## Installation

```bash
npm install @accensa/sdk
# or
pnpm add @accensa/sdk
# or
yarn add @accensa/sdk
```

**Runtime:** Node.js 18+. The SDK uses `node:crypto` for Ed25519 signing and SHA-256 hashing. Browser environments are not supported for settlement reporting (signing requires Node.js crypto), but the merkle verification module can run in any JavaScript environment that provides `crypto.createHash`.

**Peer dependency:** `express` (optional) — only needed if you use `attachAccensaHook`.
Signing uses WebCrypto Ed25519 when `globalThis.crypto.subtle` supports it, and falls back to Node.js `crypto` otherwise. The SDK is supported and tested on Node.js, Vercel Edge Functions, Cloudflare Workers, and Deno Deploy. Runtimes without either WebCrypto Ed25519 or Node.js crypto fail loudly rather than sending an unsigned report.

## Security & Key Management

### The Signing Key

**This is a dedicated signing key, generated specifically for settlement reporting.**
**It is NEVER your merchant's Stellar account key.**

Generating a key for this purpose (requires Node.js):

```sh
node -e "const crypto = require('crypto'); console.log(crypto.generateKeyPairSync('ed25519').privateKey.export({format: 'der', type: 'pkcs8'}).toString('hex').slice(32))"
```

Or you can use any standard tool to generate a 32-byte Ed25519 seed in hex.

### Threat Model

- **What the key grants**: The ability to write route attribution for payments
  to the indexer.
- **What it does NOT grant**: The ability to fabricate a payment, move funds, or
  change ledger records. The indexer verifies all payments on-chain, so an
  attacker cannot invent a transaction that never happened on the Stellar ledger.
- **Blast radius**: An attacker with this key can misattribute revenue (e.g.
  assigning analytics credit to a different route) or create attribution for
  real payments to routes that don't exist.
- **Detection**: To detect a compromise, monitor your analytics for attribution
  to routes your application does not serve, or unusual spikes in attribution
  for specific routes that don't match your web traffic.
- **Storage Guidance**: The private key (`privateKeyHex`) must be provided via
  an environment variable at minimum, or ideally fetched from a secret manager
  at runtime. Never commit the key to source control. The SDK is designed to
  ensure the key is never logged (even on failure).

### Key Rotation

Accensa supports key rotation with zero downtime.

During a rollover, your deployment's `MERCHANT_PUBLIC_KEY` environment variable
(or the database `merchants` row) accepts a comma-separated list of multiple
public keys. The indexer will accept a signature from any of them.

1. Generate a new keypair.
2. Add the new public key to the list in your Accensa backend (e.g.
   `MERCHANT_PUBLIC_KEY="old_key,new_key"`).
3. Wait for the new configuration to deploy.
4. Update your seller application to use the new `privateKeyHex` (and pass
   `keyId` to `reportSettlement` / `AccensaHookOptions` so the backend can
   easily identify which key was used if desired).
5. Once all instances are running the new key, remove the old public key from
   the backend. The entire rollover can be safely completed within a short
   maintenance window, but keys can overlap indefinitely if needed.

### Signing Contract (For Non-JS Implementers)

## Quick Start

### Using `createSettleHook` (recommended)

If your server uses `@x402/core`'s resource server directly, this is the preferred integration. The settle result arrives from the facilitator as ground truth:

```ts
import { createSettleHook } from '@accensa/sdk';

resourceServer.onAfterSettle(
  createSettleHook({
    indexerUrl: 'https://your-accensa-dashboard.vercel.app',
    privateKeyHex: process.env.ACCENSA_PRIVATE_KEY_HEX,
  }),
);
```

### Using `attachAccensaHook` (Express middleware)

For Express-based x402 sellers. Reads the settlement from the `X-PAYMENT-RESPONSE` header after the response finishes:

```ts
import express from 'express';
import { attachAccensaHook } from '@accensa/sdk';

const app = express();

// Mount AFTER your x402 payment middleware
app.use(
  attachAccensaHook({
    indexerUrl: 'https://your-accensa-dashboard.vercel.app',
    privateKeyHex: process.env.ACCENSA_PRIVATE_KEY_HEX,
  }),
);
```

### Verifying a Merkle Receipt

```ts
import { verifyReceipt } from '@accensa/sdk/merkle';

const isValid = verifyReceipt(leaf, proof, root);
```

### Subpath Imports

The SDK publishes several independent subpaths so you can import only what you need:

- `@accensa/sdk/merkle` — Merkle receipt verification
- `@accensa/sdk/receipt-anchor` — Receipt anchor registry
- `@accensa/sdk/receipt-anchor-client` — On-chain Soroban RPC verification client
- `@accensa/sdk/types` — TypeScript types (`Order`, `Product`, etc.)
- `@accensa/sdk/webhooks` — Webhook signature verification
- `@accensa/sdk/retry` — Retry utilities
- `@accensa/sdk/zk-proof` — Zero-knowledge proof helpers
- `@accensa/sdk/events` — Event handling utilities
- `@accensa/sdk/subscription` — Subscription management helpers
- `@accensa/sdk/session/express` — Express session helpers

### Formatting prices

Use `formatStroops` for raw integer stroop amounts from the ledger, and
`formatPrice` from `@accensa/sdk/currency` for decimal amount strings:

```ts
import { formatStroops } from '@accensa/sdk';
import { formatPrice } from '@accensa/sdk/currency';

formatStroops('12500000', 'native'); // "1.25 XLM"
formatPrice('12.5', 7); // "12.5"
```

## API Reference

### `createSettleHook(options)`

Builds an `onAfterSettle` handler for an x402 resource server.

**Options (`SettleHookOptions`):**

| Property        | Type                        | Required | Description                             |
| --------------- | --------------------------- | -------- | --------------------------------------- |
| `indexerUrl`    | `string`                    | Yes      | Base URL of your Accensa deployment     |
| `privateKeyHex` | `string`                    | Yes      | Ed25519 private key in hex format       |
| `timeoutMs`     | `number`                    | No       | Report timeout in ms (default: 5000)    |
| `method`        | `string`                    | No       | HTTP method to attribute (default: GET) |
| `onError`       | `(error, payload?) => void` | No       | Error handler (default: console.error)  |
| `fetchImpl`     | `typeof fetch`              | No       | Custom fetch implementation             |

### `attachAccensaHook(options)`

Returns Express middleware that reports route attribution for x402-paid requests.

Accepts all `SettleHookOptions` plus:

| Property    | Type                    | Required | Description                    |
| ----------- | ----------------------- | -------- | ------------------------------ |
| `attribute` | `(req) => RequestFacts` | No       | Custom route attribution logic |

### `verifyReceipt(leaf, proof, root)`

Verifies a payment receipt against an anchored Merkle batch root using sorted-pair SHA-256 hashing.

- `leaf` — hex-encoded 32-byte hash of the receipt
- `proof` — hex-encoded 32-byte sibling hashes, leaf-to-root order
- `root` — hex-encoded 32-byte Merkle root anchored on-chain

Returns `true` if the proof is valid, `false` otherwise. Throws if any input is not a valid hex-encoded 32-byte value.

### `parseSettlementHeader(header)`

Decodes the base64-encoded `X-PAYMENT-RESPONSE` header into an `X402SettleResult` object. Returns `null` for absent, malformed, or unparseable headers.

### `settlementFromResult(result, facts)`

Combines an x402 settle result with request facts into a `Settlement` object. Returns `null` unless the settlement succeeded and carries a transaction hash.

### `routeFromResourceUrl(url)`

Extracts the pathname from an x402 resource URL for route attribution.

## Signing Contract

The settlement report is authenticated with Ed25519 signatures. The SDK handles this automatically, but non-JS implementers must:

1. **Construct the JSON payload** — a JSON object with `tx_hash`, `route`, `method`, and optional fields (`request_id`, `payer`, `amount`, `network`, `reported_at`).
2. **Sign the raw request body** — the Ed25519 signature is over the exact UTF-8 bytes of the JSON string. The bytes signed must match the body sent in the HTTP request exactly.
3. **Set the header** — pass the hex-encoded signature in the `X-Signature` HTTP header.

The backend verifies this signature before parsing the JSON.

## Wire Contract

The report payload (`SettleHookPayload`) and Ed25519 signature scheme are a wire contract between the SDK and the Accensa indexer. Changes to the payload fields or signing mechanism are **breaking changes** and require a major version bump. See [CONTRIBUTING.md](../../CONTRIBUTING.md) for the semver policy.

## Benchmarks

The SDK had a `vitest bench` script and three `.bench.ts` files, but no
workflow or root script ever invoked them — so they rotted silently. They were
removed rather than given an executing home because benchmark timings on shared
CI runners are inherently noisy, and gating merges on absolute numbers would
add flaky failures without meaningful signal. If you need to profile a change,
run `vitest bench` locally against the files you add; do not re-add a
CI-scheduled benchmark step without a plan for stable runners.

## License

MIT
The backend verifies this signature before parsing the JSON, ensuring the request is strictly authenticated based on the raw bytes.

## Generated types

`SettleHookPayload` (the shape of that JSON payload) is generated from
[`apps/web/openapi.yaml`](../../apps/web/openapi.yaml), the OpenAPI spec for
the indexer API, rather than hand-declared — see
[issue #169](https://github.com/accensa/accensa-app/issues/169). This closes
the gap where the indexer's API and this SDK's types could drift apart
silently: a change to what `/api/hook/settle` accepts now shows up as a diff
in `generated/api-types.ts`, not a `400` discovered in production.

```bash
pnpm gen:api   # regenerates packages/sdk/generated/api-types.ts from the spec
```

CI regenerates the file and fails the build if it does not match what's
checked in, the same way the SDK suite runs the vendored Merkle conformance
fixture (`packages/sdk/merkle-vectors.json`, copied from `accensa-contracts`).

The generated file is deliberately mechanical, so consuming it means
four-level index chains and `never` guards at both ends. `src/api/` is the
hand-written layer over it:

- `src/api/schema.ts` names every schema in the spec (`SettlementReport`,
  `PaymentsResponse`, `VerifyResponse`, ...) in one reviewable list.
- `src/api/operations.ts` names what each `operationId` sends and returns, and
  derives the types: `RequestBodyOf<'reportSettlement'>`,
  `ResponseBodyOf<'reportSettlement', 400>`, `QueryParams<'listPayments'>`,
  `ApiOperation<'/api/hook/settle', 'post'>`.
- `SettleHookPayload` is defined _as_ the spec's `SettlementReport`, so a
  change to `openapi.yaml` reaches what the SDK POSTs. That narrowing is
  visible at runtime too: a settlement whose method is not one of the seven
  the spec enumerates is refused locally, through `onError`, before anything
  is signed or sent.

Both lists are asserted to have the spec's exact key sets in
`src/api/api-types.test-d.ts`, which `pnpm test` type-checks, so a schema or
operation added to the spec cannot be left unaliased.

## Reading Orders and Products

The SDK ships a small typed client for the Accensa indexer's read API. Every
method returns strict `Order` / `Product` values — no `any`, no
`Record<string, unknown>` — with optional columns (e.g. `metadata`) mapped from
SQL `NULL` to `undefined` so strict null checks work in the consuming app.

```ts
import { AccensaClient } from '@accensa/sdk';

const accensa = new AccensaClient({
  indexerUrl: 'https://accensa-dashboard.vercel.app',
  // The indexer scopes reads to the signed-in merchant; attach whatever
  // credential your deployment expects.
  headers: { Authorization: 'Bearer ...' },
});

// Most recent orders, newest first.
const { orders, nextCursor } = await accensa.listOrders({ limit: 50 });
for (const order of orders) {
  console.log(order.id, order.productId, order.amount, order.createdAt);
}

// One order by transaction hash (searches the most recent 1000 payments).
const order = await accensa.fetchOrder('a'.repeat(64));

// Products (paid endpoints) with their indexed revenue.
const { products } = await accensa.listProducts();
for (const product of products) {
  console.log(product.id, product.calls, product.totalRevenue);
}

// One product by route path (searches the top 200 by revenue).
const product = await accensa.fetchProduct('/api/hello');
```

Prefer the raw mappers when you hold a response body yourself
(e.g. a webhook payload): `orderFromWire`, `ordersFromResponse`,
`productFromWire`, and `productsFromResponse` parse an `unknown` JSON value
into the strict types. The `Order` and `Product` types are also re-exported
from the package root, and available directly from `@accensa/sdk/types`.

## Error Handling

Every error the SDK throws extends the base `AccensaError`, so a single
`instanceof AccensaError` catch handles the whole SDK surface. The subclasses
discriminate the failure modes you actually branch on:

| Class                   | Thrown when                                                                                                 | Metadata               |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------- |
| `AccensaAuthError`      | The indexer rejected the credential (HTTP 401/403).                                                         | `status`, `path`       |
| `AccensaRateLimitError` | A rate-limited RPC or indexer node answered 429 and the retry budget was spent.                             | `path`, `retryAfterMs` |
| `AccensaNetworkError`   | The indexer could not be reached — `fetch` failed, timed out, or is unavailable.                            | `url`, `cause`         |
| `AccensaContractError`  | The indexer (or a receipt) violated the wire contract: a malformed row, a non-JSON body, a bad Merkle hash. | `index`                |
| `AccensaError`          | The base class; also thrown directly for other non-2xx statuses (e.g. 500).                                 | `status`               |

Rate limits are retried automatically: the client waits out `Retry-After`
(up to 3 times) before throwing `AccensaRateLimitError`, so a transient 429
from a public Soroban RPC node never crashes the app mid-poll. Reads are
also served from a short in-memory cache (10s TTL, configurable via
`cacheTtlMs`, `0` to disable), so repeated profile/product reads across page
navigations bypass the network. Call `client.clearCache()` after a write.

```ts
import { AccensaClient, AccensaAuthError, AccensaNetworkError } from '@accensa/sdk';

const accensa = new AccensaClient({ indexerUrl: 'https://accensa-dashboard.vercel.app' });

try {
  const { orders } = await accensa.listOrders();
} catch (error) {
  if (error instanceof AccensaAuthError) {
    // The credential is stale — refresh and retry; the request itself was fine.
    console.error(`auth failed: ${error.status} on ${error.path}`);
  } else if (error instanceof AccensaNetworkError) {
    // Nothing wrong with the request — back off and retry.
    console.error(`could not reach ${error.url}`, error.cause);
  } else {
    throw error;
  }
}
```

The error classes are also available from the main package import `@accensa/sdk`.

## Verifying Inbound Webhooks

Merchants receiving webhooks from the Accensa indexer can verify that the
request actually came from Accensa and was not tampered with. Every outbound
webhook is signed with **HMAC-SHA256** using a shared secret, and the hex
digest travels in the `X-Webhook-Signature` header.

```ts
import { signWebhookSignature, verifyWebhookSignature } from '@accensa/sdk';

// Server side — Accensa signs the raw body it is about to POST.
const body = JSON.stringify({ tx_hash: '...', route: '/api/hello' });
const signature = signWebhookSignature(body, process.env.WEBHOOK_SECRET!);

// Merchant side — verify before trusting anything in the payload.
const rawBody = await readRawRequestBody(req); // exact bytes, not re-serialised
if (
  !verifyWebhookSignature(rawBody, req.headers['x-webhook-signature'], process.env.WEBHOOK_SECRET!)
) {
  return res.status(401).json({ error: 'Invalid signature' });
}
```

Two things to get right:

1. **Sign and verify the exact bytes.** The signature is computed over the raw
   request body as sent. Re-serialising the JSON on the receiving side (e.g.
   `JSON.stringify(JSON.parse(body))`) can reorder keys or change whitespace
   and the signature will no longer match.
2. **The comparison is timing-safe.** `verifyWebhookSignature` uses
   `crypto.timingSafeEqual`, so a failed check does not leak how much of the
   digest matched.

`signWebhookSignature` produces the same hex digest the indexer computes, so a
merchant using `verifyWebhookSignature` accepts genuine Accensa webhooks and
rejects forged or altered ones.

## Verifying Receipts On-Chain with `ReceiptAnchorClient`

`verifyReceipt()` (above) checks a receipt off-chain, with no network call, by
recomputing the Merkle root yourself. `ReceiptAnchorClient` is the on-chain
alternative: it reads Accensa's `ReceiptAnchor` contract directly over Soroban
RPC, so the answer comes from the ledger rather than from anything you
computed locally. It lives at a separate entry point,
`@accensa/sdk/receipt-anchor-client`, so importing it (and its
`@stellar/stellar-sdk` dependency) is opt-in and doesn't add weight to the
rest of the SDK.

> **Not to be confused with `AccensaClient`** (above, under "Reading Orders
> and Products"): that client talks to Accensa's own indexer HTTP API to read
> orders/products, and has no concept of a contract at all.
> `ReceiptAnchorClient` talks to a Soroban contract directly over RPC — the
> two are unrelated beyond sharing the same SDK.

```ts
import { ReceiptAnchorClient } from '@accensa/sdk/receipt-anchor-client';

const client = new ReceiptAnchorClient();
const verified = await client.verifyReceiptOnChain(
  1, // batchId
  'c476fc0553303ec4275bd4cb50ab7fa8182e343dbc4c721d7e2076fd77a5b56c', // leaf
  [
    '7ca64ee60e2b975f59f2a1f1cc1526d5b001a5c29f70291f316ba1c012a01bd1',
    '1733fad16ada0c23d8cdaff52bea66bea308dddddcb79348842acef0065c9615',
  ], // proof
); // true

const batch = await client.getBatch(1); // { root, count, periodStart, periodEnd }
```

With no arguments, `ReceiptAnchorClient` reads the `ReceiptAnchor` instance
Accensa operates on Stellar testnet
([`CBHRJU7C…`](https://stellar.expert/explorer/testnet/contract/CBHRJU7CF4XIFRNDITFHNQHABKBMFM2FYFHLGWN3JGSFYYCDSMDAWPRV)).
This is the right choice for verifying receipts issued by Accensa's own
deployment, which covers most integrations.

### Custom contract initialization

If you have deployed your **own** `ReceiptAnchor` instance — for example to
control anchoring yourself, or because you're running on a network Accensa
doesn't operate on — override `contractId` (and, if it isn't testnet,
`rpcUrl` and `networkPassphrase` to match):

```ts
import { ReceiptAnchorClient } from '@accensa/sdk/receipt-anchor-client';
import { Networks } from '@stellar/stellar-sdk';

const client = new ReceiptAnchorClient({
  // Your own ReceiptAnchor deployment.
  contractId: 'C...',
  // Must be an RPC endpoint for the same network the contract above is
  // deployed on - a mainnet contractId against a testnet rpcUrl (or the
  // reverse) fails simulation with a "contract not found" style error.
  rpcUrl: 'https://soroban-rpc.mainnet.stellar.org',
  networkPassphrase: Networks.PUBLIC,
});

const verified = await client.verifyReceiptOnChain(batchId, leaf, proof);
```

**When to use which:**

|                                                           | Default (`new ReceiptAnchorClient()`)                             | Custom `contractId`                           |
| --------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------- |
| Verifying receipts issued by Accensa's hosted deployment  | ✅                                                                | —                                             |
| Verifying receipts from your own `ReceiptAnchor` instance | —                                                                 | ✅                                            |
| RPC endpoint                                              | Accensa's testnet default (`https://soroban-testnet.stellar.org`) | Must point at **your** contract's own network |
| Network passphrase                                        | Testnet default                                                   | Must match `rpcUrl`'s network                 |

Every call `ReceiptAnchorClient` makes is a read-only RPC simulation: nothing
is signed, nothing is submitted, and no transaction fee is paid. That means
verifying a receipt never requires a Stellar account, a wallet, or any trust
in Accensa's servers - only a correctly paired `contractId` and `rpcUrl`.
