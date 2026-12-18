/**
 * Stellar Expert explorer links, derived from the configured network.
 *
 * This is the single place in `apps/web/src` that knows the explorer URL shape.
 * Every view that links a transaction or a contract goes through here, so a
 * mainnet deployment is one environment variable rather than five string edits
 * scattered across pages — and a link can never again point at a testnet page
 * for a transaction that only exists on mainnet.
 */

export type StellarNetwork = 'testnet' | 'mainnet';

const NETWORK_ENV = 'NEXT_PUBLIC_STELLAR_NETWORK';

/** stellar.expert names the mainnet network `public` in its URL path. */
const EXPLORER_SEGMENT: Record<StellarNetwork, string> = {
  testnet: 'testnet',
  mainnet: 'public',
};

export const STELLAR_EXPERT_ORIGIN = 'https://stellar.expert';

let cachedDeploymentNetwork: StellarNetwork | undefined;

function getDeploymentNetwork(): StellarNetwork {
  if (cachedDeploymentNetwork === undefined) {
    cachedDeploymentNetwork = resolveStellarNetwork();
  }
  return cachedDeploymentNetwork;
}

export function _resetDeploymentNetworkForTesting(): void {
  cachedDeploymentNetwork = undefined;
  defaultWarningState.warnedAboutUnsetNetwork = false;
}

/**
 * Resolves the Stellar network the app is pointed at.
 *
 * - A recognised value (`testnet`, `mainnet`, or the `public`/`pubnet` aliases)
 *   is used directly.
 * - An unrecognised value throws: a typo here would otherwise send every link
 *   to the wrong network silently.
 * - An unset value falls back to `testnet` and warns once. It does not throw,
 *   because a hard failure would take down statically-rendered pages at build
 *   time; the warning is the "clearly-labelled default" that keeps an
 *   unconfigured mainnet deploy from being silent.
 */
export interface ExplorerWarningOptions {
  /** Logger used for the unset-network warning. Defaults to console.warn. */
  warn?: (message: string) => void;
  /** Per-run warning state. Defaults to the process-wide flag. */
  state?: { warnedAboutUnsetNetwork: boolean };
}

const defaultWarningState = { warnedAboutUnsetNetwork: false };

export function resolveStellarNetwork(
  raw: string | undefined = process.env.NEXT_PUBLIC_STELLAR_NETWORK,
  { warn, state = defaultWarningState }: ExplorerWarningOptions = {},
): StellarNetwork {
  const value = raw?.trim().toLowerCase();

  if (value === 'testnet') return 'testnet';
  if (value === 'mainnet' || value === 'public' || value === 'pubnet') return 'mainnet';

  if (value) {
    throw new Error(
      `${NETWORK_ENV} is "${raw}", which is not a known Stellar network. ` +
        `Set it to "mainnet" or "testnet".`,
    );
  }

  const logger = warn ?? (typeof console !== 'undefined' ? console.warn.bind(console) : undefined);
  if (!state.warnedAboutUnsetNetwork && logger) {
    state.warnedAboutUnsetNetwork = true;
    logger(
      `${NETWORK_ENV} is not set; explorer links will point at testnet. ` +
        `Set it to "mainnet" for a production deployment.`,
    );
  }
  return 'testnet';
}

function explorerBase(network: StellarNetwork): string {
  return `${STELLAR_EXPERT_ORIGIN}/explorer/${EXPLORER_SEGMENT[network]}`;
}

/** A Stellar transaction hash is 64 hexadecimal characters. */
const TX_HASH_PATTERN = /^[0-9a-fA-F]{64}$/;

/** A Soroban contract id is a 56-character StrKey starting with `C` (base32). */
const CONTRACT_ID_PATTERN = /^C[A-Z2-7]{55}$/;

/** Link to a transaction on the block explorer. */
export function explorerTxUrl(
  txHash: string,
  network: StellarNetwork = getDeploymentNetwork(),
): string {
  if (!TX_HASH_PATTERN.test(txHash)) {
    throw new Error('Invalid Stellar transaction hash: expected a 64-character hex string.');
  }
  return `${explorerBase(network)}/tx/${encodeURIComponent(txHash)}`;
}

/** Link to a contract on the block explorer. */
export function explorerContractUrl(
  contractId: string,
  network: StellarNetwork = getDeploymentNetwork(),
): string {
  if (!CONTRACT_ID_PATTERN.test(contractId)) {
    throw new Error('Invalid Stellar contract id: expected a 56-character C... StrKey.');
  }
  return `${explorerBase(network)}/contract/${encodeURIComponent(contractId)}`;
}
