import type { Request, Response, NextFunction } from 'express';
import {
  SETTLEMENT_HEADER,
  parseSettlementHeader,
  settlementFromResult,
  routeFromResourceUrl,
  type RequestFacts,
  type Settlement,
  type X402SettleResult,
} from './settlement';
import { AccensaError, AccensaNetworkError } from './src/errors';
import { fetchWithRetry, type RetryOptions } from './retry';
import {
  SETTLE_ENDPOINT,
  settleEndpointUrl,
  signSettleReport,
  toSettleHookPayload,
  toSettleReportError,
  type SettleHookPayload,
  type SignedSettleReport,
} from './src/settle-report';

export { verifyReceipt, buildBatch, receiptLeaf, MAX_PROOF_LEN, type BatchInfo } from './merkle';
export { fetchWithRetry, HttpError, type RetryOptions } from './retry';
export {
  SETTLEMENT_HEADER,
  parseSettlementHeader,
  settlementFromResult,
  routeFromResourceUrl,
  type RequestFacts,
  type Settlement,
  type X402SettleResult,
} from './settlement';
export { WEBHOOK_SIGNATURE_HEADER, signWebhookSignature, verifyWebhookSignature } from './webhooks';

/** Multi-currency price formatting utilities. */
export {
  formatStroops,
  formatPriceCompact,
  assetSymbol,
  parseAssetCode,
  UNKNOWN_ASSET_CODE,
  toStroops,
  fromStroops,
  TOKENS,
  type TokenMeta,
} from './src/price-formatter';

/** Strict, typed Order and Product fetches against the Accensa indexer. */
export {
  AccensaClient,
  type AccensaClientOptions,
  type OrdersPage,
  type ProductsPage,
} from './src/client';
/** Resilient WebSocket subscription to live payments (#451). */
export {
  subscribeToPayments,
  paymentsStreamUrl,
  type SubscribeToPaymentsOptions,
} from './src/realtime/client';
/** Typed error classes for the failure modes consumers actually branch on. */
export {
  AccensaError,
  AccensaAuthError,
  AccensaRateLimitError,
  AccensaNetworkError,
  AccensaContractError,
  type AccensaErrorOptions,
} from './src/errors';
/** Strict mappers from the indexer's wire rows to Order/Product. */
export {
  orderFromWire,
  ordersFromResponse,
  productFromWire,
  productsFromResponse,
  type OrdersResponse,
  type ProductsResponse,
} from './src/mapping';
/** The strict Order and Product types themselves. */
export type { Order, OrderMetadata } from './src/types/order';
export type { Product, ProductMetadata } from './src/types/product';
/** Zero-knowledge commitments and opening proofs for off-chain privacy (#173). */
export {
  ZK_PROOF_SCHEME,
  canonicalJson,
  sha256Hex,
  randomBlinding,
  commitmentOf,
  createCommitment,
  createOpeningProof,
  verifyOpeningProof,
  sha256CommitmentVerifier,
  type CommitmentResult,
  type OpeningProof,
  type ZkVerifier,
} from './src/zk-proof';
/** Escrow dispute and refund request functionality (#387). */
export {
  DisputeReason,
  submitDispute,
  validateDisputeRequest,
  estimateDisputeFee,
  mapDisputeReason,
  type DisputeRequest,
  type DisputeOptions,
  type DisputeResult,
} from './src/dispute';

/**
 * Widget exports. These are browser-only (the web component touches
 * `customElements` and `window` at module scope), so the module registers
 * itself only when a DOM exists; importing it in Node is still safe.
 */
import { AccensaCheckoutWidget } from './src/widget/checkout-widget';
export { AccensaCheckoutWidget };
export {
  type CheckoutConfig,
  type WidgetMessage,
  type ParentMessage,
} from './src/widget/checkout-widget';
export {
  initWidgetHost,
  sendToWidget,
  embedWidget,
  createWidget,
  type WidgetHostOptions,
  type PaymentRequest,
} from './src/widget';

/** Strongly-typed Soroban contract event definitions and decoders (#421). */
export {
  decodeAccensaEvent,
  tryDecodeAccensaEvent,
  matchAccensaEvent,
  isDepositEvent,
  isRefundEvent,
  isDisputeEvent,
  isAnchorEvent,
  isMultisigEvent,
  depositTopicFilter,
  refundTopicFilter,
  disputeTopicFilter,
  anchorTopicFilter,
  multisigTopicFilter,
  EventDecodeError,
  type AccensaEvent,
  type AccensaEventType,
  type DepositEvent,
  type RefundEvent,
  type DisputeEvent,
  type DisputeStatus,
  type AnchorEvent,
  type MultisigEvent,
  type MultisigOperation,
  type RawSorobanRpcEvent,
} from './src/events';

/**
 * This package deliberately ships no paywall middleware.
 *
 * Gating a route behind x402 is `@x402/express` (or another x402 server
 * binding) talking to a facilitator — not something Accensa reimplements. This
 * SDK's job starts after that: take the settlement the x402 layer reports and
 * attribute it to the route that earned it, via `attachAccensaHook` below.
 * `apps/demo-merchant` shows the two composed.
 *
 * An earlier `withX402` export stood in for the x402 layer by synthesising a
 * settlement — a fabricated transaction hash and payer, reported to the
 * dashboard as though a payment had occurred. It was removed rather than fixed:
 * a mock that writes to the merchant's payment history is precisely what the
 * contract documented at the top of `settlement.ts` forbids.
 */

export { SETTLE_ENDPOINT } from './src/settle-report';

/**
 * The wire contract of `/api/hook/settle`.
 *
 * Re-exported from `src/settle-report.ts`, which owns the endpoint's shapes;
 * they are aliases of `apps/web/openapi.yaml` rather than declarations, so
 * see `src/api/` for how that works.
 */
export {
  isSettleMethod,
  toSettleHookPayload,
  toSettleMethod,
  SETTLE_METHODS,
  type SettleHookResult,
} from './src/settle-report';
export type { SettleHookPayload };

/** Named types for the indexer's HTTP surface, from the OpenAPI spec. */
export type {
  ApiOperationName,
  ApiPath,
  HttpMethod,
  SettlementMethod,
  SettlementReport,
  SettlementReportResult,
} from './src/api';

export interface AccensaHookOptions {
  /** Base URL of your Accensa deployment, e.g. https://accensa-dashboard.vercel.app */
  indexerUrl: string;
  /** Ed25519 private key in hex format to sign the settlement report. */
  privateKeyHex: string;
  /**
   * Identifies which key signed this report, when multiple keys are active
   * during a rollover. Passed to the indexer as the X-Key-Id header.
   */
  keyId?: string;
  /** Abandon a report after this many milliseconds. Defaults to 5000. */
  timeoutMs?: number;
  /** Injected in tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Clock used to stamp `reported_at` at send time. Defaults to `() => new Date()`. */
  now?: () => Date;
  /**
   * Retry policy for delivering the report (#123). Defaults to 3 retries
   * with exponential backoff starting at 200ms; a 4xx response from the
   * indexer is never retried, since the request itself won't become valid by
   * asking again.
   */
  retry?: RetryOptions;
  /**
   * Called when reporting fails, with the payload that could not be delivered.
   * Reporting is best-effort by design — a paid request must not fail because
   * attribution could not be recorded — but failures should be visible rather
   * than swallowed. Defaults to `console.error`.
   */
  onError?: (error: unknown, payload?: SettleHookPayload) => void;
}

/**
 * How long a report may take before it is abandoned, in milliseconds.
 *
 * Reporting happens after the response has already been sent, so a hung socket
 * costs the merchant nothing visible — but it does pin a request object and an
 * open connection for as long as the OS allows, which under load is how a
 * seller's process runs out of sockets. Five seconds is far longer than the
 * endpoint needs and far shorter than the default TCP timeout.
 */
export const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * The request surface the middleware reads.
 *
 * Express's `Request` satisfies it structurally, and so does anything shaped
 * like it — which is why {@link attachAccensaHook} is generic over the request
 * rather than pinned to Express. A caller with a typed `Request<Params, ...>`
 * keeps that type through to its own handlers.
 */
export interface AttributableRequest {
  method?: string;
  path?: string;
  route?: { path?: string };
  headers?: Record<string, string | string[] | undefined>;
}

/**
 * Reports one settlement to Accensa.
 *
 * Best-effort: resolves false rather than throwing, so a caller in a request
 * path can ignore the result safely. That holds for *every* failure, including
 * a settlement whose method the indexer will not accept - the report is
 * rejected through `onError` with no request made, rather than escaping from a
 * `res.on('finish')` listener and taking the process with it.
 */
export async function reportSettlement(
  settlement: Settlement,
  opts: AccensaHookOptions,
): Promise<boolean> {
  if (!opts || typeof opts !== 'object') {
    reportToConsole(new AccensaError('Invalid options supplied to reportSettlement'));
    return false;
  }

  const report = opts.onError ?? reportToConsole;

  // Built inside the try: the payload is validated against the spec
  // (`toSettleHookPayload`), and a validation failure has nowhere useful to
  // go except the same `onError` channel as a delivery failure.
  let body: SettleHookPayload | undefined;
  try {
    body = toSettleHookPayload(settlement);
  } catch (error) {
    report(error, body);
    return false;
  }

  if (!opts.indexerUrl || typeof opts.indexerUrl !== 'string') {
    report(new AccensaError('Missing or invalid indexerUrl in options'), body);
    return false;
  }

  // Only safe once the options are known good: `settleEndpointUrl` reads
  // `indexerUrl` directly, so deriving it earlier turns a rejected report into
  // an uncaught TypeError on a path that promises never to throw.
  const url = settleEndpointUrl(opts.indexerUrl);

  const doFetch = opts.retry?.fetchImpl ?? opts.fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== 'function') {
    report(new AccensaNetworkError('No fetch implementation available'), body);
    return false;
  }

  // Abort rather than wait forever. `finally` clears the timer on every exit,
  // including the success path, so a resolved report does not hold the process
  // open for the remainder of the window.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  const clock = opts.now ?? (() => new Date());
  const baseBody = body;
  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(opts.keyId ? { 'X-Key-Id': opts.keyId } : {}),
  };
  let signingError: unknown;

  // Stamp `reported_at` and sign the serialized bytes on each attempt so a
  // retry after backoff carries a fresh timestamp rather than replaying stale
  // signed bytes past the indexer's five-minute window.
  const signedFetch: typeof fetch = async (input, init) => {
    let signed: SignedSettleReport;
    try {
      signed = await signSettleReport(baseBody, opts.privateKeyHex, clock);
    } catch (error) {
      signingError = error;
      const abort = new Error('Signing failed');
      abort.name = 'AbortError';
      throw abort;
    }
    body = signed.body;
    const pending = doFetch(input, {
      ...init,
      headers: { ...baseHeaders, 'X-Signature': signed.signatureHex },
      body: signed.payload,
    });
    // Signing can take longer than a very short timeout. Do not wait on a
    // fetch implementation that only listens for a future abort event.
    if (init?.signal?.aborted) {
      void pending.catch(() => {});
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    return pending;
  };

  try {
    // A transient 5xx from the indexer (or a dropped connection) is retried
    // with exponential backoff (#123) — a 4xx, or the abort above firing,
    // still fails on the first attempt, since retrying either changes nothing.
    await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers: baseHeaders,
        signal: controller.signal,
      },
      { ...opts.retry, fetchImpl: signedFetch },
    );
    return true;
  } catch (error) {
    report(toSettleReportError(signingError ?? error, settlement.txHash, url), body);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Default {@link AccensaHookOptions.onError}: loud enough to find, quiet enough to ignore. */
function reportToConsole(error: unknown, payload?: SettleHookPayload): void {
  console.error('[accensa] could not report settlement', payload?.tx_hash ?? '', error);
}

/**
 * Express middleware that reports route attribution for x402-paid requests.
 *
 * Reads the settlement from the `X-PAYMENT-RESPONSE` header the x402 middleware
 * sets, once the response is complete. Requests that were not paid for carry no
 * such header and are ignored.
 *
 * Mount this *after* your x402 payment middleware, so the header exists by the
 * time the response finishes.
 *
 * If your server uses `@x402/core`'s resource server directly, prefer
 * {@link createSettleHook} — it receives the settle result as ground truth
 * rather than reading it back off the wire.
 */
export interface AccensaMiddlewareOptions<
  Req extends AttributableRequest = Request,
> extends AccensaHookOptions {
  /**
   * Derives what to attribute the payment to.
   *
   * The default reads `req.route.path`, `req.path`, and `x-request-id`, which
   * is right for plain Express. A server whose router exposes its template
   * elsewhere — or one that paywalls several verbs on a path — supplies this
   * instead. Typing the hook with your own request shape gives the callback
   * that type.
   */
  attribute?: (req: Req) => RequestFacts;
}

export function attachAccensaHook<Req extends AttributableRequest = Request>(
  opts: AccensaMiddlewareOptions<Req>,
) {
  const report = opts.onError ?? reportToConsole;

  return function accensaHook(req: Req, res: Response, next: NextFunction) {
    res.on('finish', () => {
      // `attribute` is caller code running on a response that has already been
      // sent. A bug in it must surface through onError, not as an uncaught
      // exception on a 'finish' listener — which Node turns into a process
      // crash by default.
      let facts: RequestFacts;
      try {
        facts = opts.attribute ? opts.attribute(req) : requestFacts(req);
      } catch (error) {
        report(error);
        return;
      }

      const header = res.getHeader(SETTLEMENT_HEADER);
      const settlement = settlementFromResult(
        parseSettlementHeader(typeof header === 'string' ? header : undefined),
        facts,
      );
      if (settlement) void reportSettlement(settlement, opts);
    });

    next();
  };
}

export interface SettleHookOptions extends AccensaHookOptions {
  /**
   * HTTP method to attribute. The x402 payment payload identifies the resource
   * by URL and carries no method, so a server that paywalls more than one verb
   * on the same path must supply this itself. Defaults to GET.
   */
  method?: string;
}

/**
 * Builds an `onAfterSettle` handler for an x402 resource server.
 *
 * This is the preferred integration: the settle result arrives directly from
 * the facilitator, so nothing has to be parsed back out of a response.
 *
 * ```ts
 * resourceServer.onAfterSettle(createSettleHook({ indexerUrl, privateKeyHex }));
 * ```
 */
export function createSettleHook(opts: SettleHookOptions) {
  let report = reportToConsole;
  if (opts && typeof opts === 'object' && typeof opts.onError === 'function') {
    report = opts.onError;
  }

  return async function onAfterSettle(ctx: {
    result: X402SettleResult;
    paymentPayload?: { resource?: { url?: string } };
  }): Promise<void> {
    try {
      if (!ctx || !ctx.result) return;
      const settlement = settlementFromResult(ctx.result, {
        route: routeFromResourceUrl(ctx.paymentPayload?.resource?.url),
        method: opts?.method ?? 'GET',
      });
      if (settlement) await reportSettlement(settlement, opts);
    } catch (error) {
      report(error);
    }
  };
}

function requestFacts(req: AttributableRequest): RequestFacts {
  const requestId = req.headers?.['x-request-id'];
  return {
    route: req.route?.path ?? req.path ?? '',
    method: req.method ?? '',
    requestId: Array.isArray(requestId) ? requestId[0] : requestId,
  };
}

/**
 * @module SDK Core Export Definitions
 * This module re-exports the primary primitives required by consuming clients for interaction with the Accensa protocol.
 */
export {
  calculateSplitPayment,
  validateSplitTotals,
  suggestOptimalSplit,
  buildSplitPaymentTransaction,
  buildSplitAuthEntries,
  applySlippageTolerance,
  DEFAULT_USDC_ISSUER,
  DEFAULT_USDC_ASSET,
  type TokenAllocation,
  type SplitRates,
  type SplitCustomerBalances,
  type SplitCalculationParams,
  type SplitCalculationResult,
  type SplitPaymentTransactionParams,
  type SorobanSplitAuthEntry,
} from './src/payment/split';
