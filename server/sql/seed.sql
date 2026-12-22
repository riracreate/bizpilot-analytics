-- Entirely fictional data. Unique keys make repeated seeding non-destructive.
INSERT INTO users (local_key, display_name)
VALUES ('local-owner', 'Local owner') ON CONFLICT (local_key) DO NOTHING;

INSERT INTO datasets (user_id, source_key, name, currency)
SELECT id, 'bizpilot-demo-v1', 'Sample sales · January 2026', 'USD'
FROM users WHERE local_key = 'local-owner'
ON CONFLICT (user_id, source_key) DO NOTHING;

INSERT INTO products (user_id, sku, name)
SELECT u.id, p.sku, p.name FROM users u
CROSS JOIN (VALUES
    ('DEMO-NOTE', 'Notebook'),
    ('DEMO-MUG', 'Travel mug'),
    ('DEMO-BAG', 'Canvas bag')
) AS p(sku, name)
WHERE u.local_key = 'local-owner'
ON CONFLICT (user_id, sku) DO NOTHING;

INSERT INTO sales (user_id, dataset_id, product_id, source_row, sale_date, quantity, unit_price)
SELECT u.id, d.id, p.id, v.source_row, v.sale_date::date, v.quantity, v.unit_price
FROM (VALUES
    (1, '2026-01-01', 'DEMO-NOTE', 3, 12.50),
    (2, '2026-01-01', 'DEMO-MUG',  2, 18.00),
    (3, '2026-01-02', 'DEMO-BAG',  1, 25.00),
    (4, '2026-01-02', 'DEMO-NOTE', 2, 12.50),
    (5, '2026-01-03', 'DEMO-MUG',  4, 18.00),
    (6, '2026-01-03', 'DEMO-BAG',  2, 25.00),
    (7, '2026-01-04', 'DEMO-NOTE', 5, 12.50),
    (8, '2026-01-04', 'DEMO-MUG',  1, 18.00),
    (9, '2026-01-05', 'DEMO-BAG',  3, 25.00)
) AS v(source_row, sale_date, sku, quantity, unit_price)
JOIN users u ON u.local_key = 'local-owner'
JOIN datasets d ON d.user_id = u.id AND d.source_key = 'bizpilot-demo-v1'
JOIN products p ON p.user_id = u.id AND p.sku = v.sku
ON CONFLICT (dataset_id, source_row) DO NOTHING;
