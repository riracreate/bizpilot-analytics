-- Phase 4 additive migration: add product categories for analytics breakdowns.
-- Safe to run repeatedly; preserves existing products and sales rows.
ALTER TABLE products ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'Uncategorized'
    CHECK (btrim(category) <> '');

-- Assign fictional categories to the Phase 2 demo products if they are still uncategorized.
UPDATE products p
SET category = v.category
FROM (VALUES
    ('DEMO-NOTE', 'Stationery'),
    ('DEMO-MUG', 'Drinkware'),
    ('DEMO-BAG', 'Accessories')
) AS v(sku, category)
JOIN users u ON u.local_key IN ('local-owner', 'demo-owner')
WHERE p.user_id = u.id AND p.sku = v.sku AND p.category = 'Uncategorized';
