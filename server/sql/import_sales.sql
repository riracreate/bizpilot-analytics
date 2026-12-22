-- One set-based insert joins every cleaned row to its product in the database.
INSERT INTO sales (user_id, dataset_id, product_id, source_row, sale_date,
                   quantity, unit_price, reported_revenue)
SELECT %(user_id)s, %(dataset_id)s, p.id, r.source_row, r.sale_date,
       r.quantity, r.unit_price, r.reported_revenue
FROM jsonb_to_recordset(%(rows)s::jsonb)
    AS r(source_row INTEGER, sale_date DATE, sku TEXT, quantity INTEGER,
         unit_price NUMERIC, reported_revenue NUMERIC)
JOIN products p ON p.user_id = %(user_id)s AND p.sku = r.sku;
