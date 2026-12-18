-- 016_notifications.sql
--
-- Merchant portal notification center (#923). Previously the table was only
-- created lazily by ensureNotificationSchema() on every request; moving it
-- here means a fresh database gets the table from migrations alone and a
-- normal request issues no DDL.

BEGIN;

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

CREATE INDEX IF NOT EXISTS idx_notifications_merchant_created
  ON notifications (merchant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_merchant_unread
  ON notifications (merchant_id, read) WHERE read = false;

COMMIT;

-- ============================== DOWN ==============================
-- Not executed automatically. Run by hand to roll back.
--
-- BEGIN;
-- DROP TABLE IF EXISTS notifications;
-- COMMIT;
