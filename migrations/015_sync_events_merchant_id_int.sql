-- 015_sync_events_merchant_id_int.sql
--
-- Migrates any pre-existing sync_events table whose merchant_id column was
-- created as UUID instead of INT (#954).
--
-- sync-history.ts previously declared `merchant_id UUID NOT NULL REFERENCES
-- merchants(id)`, which PostgreSQL rejects on a fresh database because
-- merchants.id is SERIAL (INT). Fresh databases now create sync_events with
-- `merchant_id INT` directly in sync-history.ts; this migration converts any
-- legacy UUID sync_events table in place and attaches the foreign key to
-- merchants(id).

BEGIN;

DO $$
DECLARE
    v_data_type text;
    v_constraint record;
BEGIN
    SELECT data_type
      INTO v_data_type
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'sync_events'
       AND column_name = 'merchant_id';

    IF v_data_type = 'uuid' THEN
        FOR v_constraint IN
            SELECT conname
              FROM pg_constraint
             WHERE conrelid = 'sync_events'::regclass
               AND contype = 'f'
        LOOP
            EXECUTE format('ALTER TABLE sync_events DROP CONSTRAINT %I', v_constraint.conname);
        END LOOP;

        DROP INDEX IF EXISTS idx_sync_events_merchant_ledger;

        -- UUID merchant_id rows cannot map to integer merchants(id) keys.
        DELETE FROM sync_events;

        ALTER TABLE sync_events
            ALTER COLUMN merchant_id TYPE INT USING NULL::INT;

        ALTER TABLE sync_events
            ADD CONSTRAINT sync_events_merchant_id_fkey
            FOREIGN KEY (merchant_id) REFERENCES merchants(id) ON DELETE CASCADE;

        CREATE INDEX IF NOT EXISTS idx_sync_events_merchant_ledger
            ON sync_events(merchant_id, ledger DESC);
    END IF;
END $$;

COMMIT;

-- ============================== DOWN ==============================
-- Not executed automatically. Run by hand to roll back.
--
-- BEGIN;
-- -- Rolling back INT -> UUID is lossy because integer merchant IDs are not UUIDs.
-- -- Drop and recreate only if intentionally reverting to an older schema.
-- COMMIT;
