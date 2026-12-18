export const MAX_ATTEMPTS = 8;
export const DELIVERY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const ATTEMPT_TIMEOUT_MS = 2_000;
export const MAX_BACKOFF_MS = 60 * 60 * 1000;

/** Default wall-clock budget one `deliverDue` run spends sending claimed rows. */
export const DELIVERY_BUDGET_MS = 8_000;

/**
 * How long a row may sit in `delivering` before `resetStaleDelivering` treats
 * its worker as dead and puts it back to `pending`.
 *
 * A live worker holds a claim for at most DELIVERY_BUDGET_MS (the loop stops
 * starting attempts after it) plus one ATTEMPT_TIMEOUT_MS (the attempt started
 * just before the deadline, hard-aborted by the transport) plus the attempt
 * bookkeeping: about 10s. Five minutes is far past that, so a slow but live
 * delivery is never reset and resent, while a crashed worker's rows are still
 * recovered on a later run.
 */
export const STALE_DELIVERING_MS = 5 * 60 * 1000;
