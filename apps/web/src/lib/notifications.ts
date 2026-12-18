import type { Client } from 'pg';

/**
 * Notification categories shown in the merchant portal's notification center.
 *
 * The drawer groups every notification under one of these four buckets, so a
 * merchant can scan "Security" without wading through payout confirmations.
 */
export type NotificationCategory = 'transactions' | 'disputes' | 'security' | 'system';

export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = [
  'transactions',
  'disputes',
  'security',
  'system',
];

/** Parses a category claim, rejecting anything that is not a known category. */
export function parseNotificationCategory(value: unknown): NotificationCategory | null {
  return typeof value === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value)
    ? (value as NotificationCategory)
    : null;
}

/**
 * A read/dismissal action POSTed to `/api/notifications`.
 *
 * Shared by the API route (which validates it) and the client hook (which
 * builds it), so the two ends of the wire cannot drift apart.
 */
export type NotificationAction =
  | { action: 'mark-all-read' }
  | { action: 'mark-read'; id: number }
  | { action: 'dismiss'; id: number };

/** A notification as `/api/notifications` returns it. */
export interface Notification {
  id: number;
  category: NotificationCategory;
  title: string;
  body: string;
  read: boolean;
  created_at: string;
  read_at: string | null;
}

/** The list response: the merchant's notifications plus the live unread count. */
export interface NotificationsResponse {
  notifications: Notification[];
  unreadCount: number;
}

interface NotificationRow {
  id: string;
  category: string;
  title: string;
  body: string;
  read: boolean;
  created_at: Date | string;
  read_at: Date | string | null;
}

const MAX_SAFE_NOTIFICATION_ID = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Parses a Postgres `BIGSERIAL` notification id into a safe positive JS integer.
 *
 * Refuses non-integer values, non-positive values, and values above
 * `Number.MAX_SAFE_INTEGER` (2^53 - 1) so precision loss can never silently
 * corrupt an id across the database-to-API boundary.
 */
export function parseNotificationId(raw: string | number): number {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 1) {
      throw new RangeError(`Notification id is not a safe positive integer: ${raw}`);
    }
    return raw;
  }
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) {
    throw new RangeError(`Notification id is not a positive integer string: ${String(raw)}`);
  }
  const parsed = BigInt(raw);
  if (parsed > MAX_SAFE_NOTIFICATION_ID) {
    throw new RangeError(
      `Notification id ${raw} exceeds Number.MAX_SAFE_INTEGER (${Number.MAX_SAFE_INTEGER})`,
    );
  }
  return Number(parsed);
}

function fromRow(row: NotificationRow): Notification {
  return {
    id: parseNotificationId(row.id),
    category: parseNotificationCategory(row.category) ?? 'system',
    title: row.title,
    body: row.body,
    read: row.read,
    created_at:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    read_at:
      row.read_at == null
        ? null
        : row.read_at instanceof Date
          ? row.read_at.toISOString()
          : String(row.read_at),
  };
}

/**
 * The canonical notifications schema lives in `migrations/016_notifications.sql`.
 * This runtime guard runs the DDL once per process so a code-provisioned
 * database still gets the table, while normal requests issue no DDL.
 */
let notificationSchemaReady: Promise<void> | null = null;

async function runNotificationSchemaDdl(client: Client): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS notifications (
      id BIGSERIAL PRIMARY KEY,
      merchant_id INT NOT NULL REFERENCES merchants(id),
      category VARCHAR(20) NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      read BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      read_at TIMESTAMPTZ
    );
  `);
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_notifications_merchant_created
     ON notifications (merchant_id, created_at DESC);`,
  );
  await client.query(
    `CREATE INDEX IF NOT EXISTS idx_notifications_merchant_unread
     ON notifications (merchant_id, read) WHERE read = false;`,
  );
}

/**
 * Ensures the notifications schema exists at most once per process.
 *
 * Rows are scoped by `merchant_id` and every query the API issues carries
 * that predicate, matching the tenant isolation the payments and sync_state
 * tables already enforce.
 */
export function ensureNotificationSchema(client: Client): Promise<void> {
  if (!notificationSchemaReady) {
    notificationSchemaReady = runNotificationSchemaDdl(client).catch((error) => {
      notificationSchemaReady = null;
      throw error;
    });
  }
  return notificationSchemaReady;
}

/** Maximum number of notifications returned by `listNotifications`. */
export const MAX_NOTIFICATION_LIMIT = 100;

/**
 * Validates the page size: positive integers only, clamped to
 * `MAX_NOTIFICATION_LIMIT`. Zero, negative values, fractions and non-finite
 * values are refused with a RangeError.
 */
function normalizeNotificationLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError('limit must be a positive integer');
  }
  return Math.min(limit, MAX_NOTIFICATION_LIMIT);
}

/**
 * Lists a merchant's notifications, newest first.
 *
 * `read` is deliberately not a filter: the drawer shows read and unread
 * together so a merchant can revisit a payout confirmation, and the unread
 * state is carried per row (plus aggregated in `unreadCount`).
 *
 * `category` is an optional filter: when present only that category's rows
 * are returned, so the drawer's "Security" tab can query the database
 * directly instead of filtering a mixed page client-side.
 */
export async function listNotifications(
  client: Client,
  merchantId: number,
  limit = 50,
  category?: NotificationCategory,
): Promise<Notification[]> {
  const params: [number, number, ...string[]] = [merchantId, normalizeNotificationLimit(limit)];
  let categoryClause = '';
  if (category) {
    params.push(category);
    categoryClause = ` AND category = $${params.length}`;
  }

  const res = await client.query<NotificationRow>(
    `SELECT id, category, title, body, read, created_at, read_at
     FROM notifications
     WHERE merchant_id = $1${categoryClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $2`,
    params,
  );
  return res.rows.map(fromRow);
}

/** How many unread notifications the merchant has; drives the bell badge. */
export async function getUnreadNotificationCount(
  client: Client,
  merchantId: number,
): Promise<number> {
  const res = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM notifications
     WHERE merchant_id = $1 AND read = false`,
    [merchantId],
  );
  return res.rows.length ? Number(res.rows[0].count ?? 0) : 0;
}

/**
 * Marks every one of the merchant's unread notifications as read.
 *
 * Returns how many rows changed, so the API can report the effect instead of
 * leaving the client to infer it. Already-read rows are untouched, so
 * `read_at` keeps the time of the *first* read rather than sliding forward
 * every time the merchant clears the badge.
 */
export async function markAllNotificationsAsRead(
  client: Client,
  merchantId: number,
): Promise<{ updated: number }> {
  const res = await client.query(
    `UPDATE notifications
     SET read = true, read_at = now()
     WHERE merchant_id = $1 AND read = false`,
    [merchantId],
  );
  return { updated: res.rowCount ?? 0 };
}

/**
 * Marks a single notification as read, scoped to the merchant so one tenant
 * can never mutate another's row.
 *
 * Returns true when the notification existed for this merchant and was
 * unread; false when it was already read or does not belong to the caller.
 */
export async function markNotificationAsRead(
  client: Client,
  merchantId: number,
  id: number,
): Promise<boolean> {
  const safeId = parseNotificationId(id);
  const res = await client.query(
    `UPDATE notifications
     SET read = true, read_at = now()
     WHERE merchant_id = $1 AND id = $2 AND read = false`,
    [merchantId, safeId],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Dismisses (deletes) a single notification, scoped to the merchant.
 *
 * Dismissal is a delete rather than a flag: a dismissed notification is gone
 * from the drawer, and keeping the row around would let the table grow
 * without bound for a merchant who clears the same alerts every day.
 *
 * Returns true when a row was removed.
 */
export async function dismissNotification(
  client: Client,
  merchantId: number,
  id: number,
): Promise<boolean> {
  const safeId = parseNotificationId(id);
  const res = await client.query(`DELETE FROM notifications WHERE merchant_id = $1 AND id = $2`, [
    merchantId,
    safeId,
  ]);
  return (res.rowCount ?? 0) > 0;
}

/**
 * Inserts a notification for a merchant.
 *
 * The portal itself has no write path yet — announcements, dispute updates,
 * payout confirmations, and security alerts are produced by the indexer and
 * sync pipeline — but the insert is what those producers call, and it lets
 * tests seed a merchant's drawer without a live chain.
 */
export async function createNotification(
  client: Client,
  merchantId: number,
  category: NotificationCategory,
  title: string,
  body: string,
): Promise<Notification> {
  const res = await client.query<NotificationRow>(
    `INSERT INTO notifications (merchant_id, category, title, body)
     VALUES ($1, $2, $3, $4)
     RETURNING id, category, title, body, read, created_at, read_at`,
    [merchantId, category, title, body],
  );
  return fromRow(res.rows[0]);
}
