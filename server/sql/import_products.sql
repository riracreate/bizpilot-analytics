-- One set-based insert for all new products. Values are bound JSON parameters.
INSERT INTO products (user_id, sku, name, category)
SELECT DISTINCT ON (r.sku) %(user_id)s, r.sku, r.product,
       COALESCE(NULLIF(btrim(r.category), ''), 'Uncategorized')
FROM jsonb_to_recordset(%(rows)s::jsonb)
    AS r(source_row INTEGER, sku TEXT, product TEXT, category TEXT)
ORDER BY r.sku, (NULLIF(btrim(r.category), '') IS NULL), r.source_row
ON CONFLICT (user_id, sku) DO UPDATE
SET category = CASE
    WHEN products.category = 'Uncategorized' AND EXCLUDED.category <> 'Uncategorized'
    THEN EXCLUDED.category
    ELSE products.category
END;
