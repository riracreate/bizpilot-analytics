-- Additive metadata and a one-time revenue migration. Runs in the caller's
-- transaction under the same advisory lock as schema setup and imports.
ALTER TABLE datasets ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE datasets ADD COLUMN IF NOT EXISTS original_filename TEXT;
ALTER TABLE datasets ADD COLUMN IF NOT EXISTS file_size BIGINT CHECK (file_size >= 0);
ALTER TABLE datasets ADD COLUMN IF NOT EXISTS row_count INTEGER CHECK (row_count >= 0);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'sales'::regclass AND attname = 'reported_revenue' AND NOT attisdropped
    ) THEN
        ALTER TABLE sales ADD COLUMN reported_revenue NUMERIC(24, 2)
            CHECK (reported_revenue >= 0 AND reported_revenue <> 'NaN'::numeric);
        ALTER TABLE sales ALTER COLUMN unit_price DROP NOT NULL;
        -- Existing rows have prices and retain exactly the same generated revenue.
        -- CSV totals can now be preserved without inventing rounded unit prices.
        ALTER TABLE sales DROP COLUMN revenue;
        ALTER TABLE sales ADD COLUMN revenue NUMERIC(24, 2)
            GENERATED ALWAYS AS (COALESCE(reported_revenue, quantity * unit_price)) STORED NOT NULL;
        ALTER TABLE sales ADD CONSTRAINT sales_amount_required
            CHECK (unit_price IS NOT NULL OR reported_revenue IS NOT NULL);
        ALTER TABLE sales ADD CONSTRAINT sales_amount_consistent
            CHECK (reported_revenue IS NULL OR unit_price IS NULL
                   OR reported_revenue = quantity * unit_price);
    END IF;
END $$;

-- Preserve the Phase 2 owner's ID and all foreign keys; imports and samples
-- belong to the same local user, even when importing into a fresh database.
UPDATE users SET local_key = 'local-owner',
    display_name = CASE WHEN display_name = 'Demo owner' THEN 'Local owner' ELSE display_name END
WHERE local_key = 'demo-owner'
  AND NOT EXISTS (SELECT 1 FROM users WHERE local_key = 'local-owner');
