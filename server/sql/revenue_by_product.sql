-- Parameters are bound by psycopg; in a SQL editor replace %(dataset_id)s with an ID.
-- Scope every summary to one dataset so different currencies never get added together.
SELECT p.id AS product_id, p.sku, p.name AS product,
       SUM(s.quantity) AS units, SUM(s.revenue) AS revenue
FROM sales s
JOIN products p ON p.id = s.product_id
WHERE s.dataset_id = %(dataset_id)s
GROUP BY p.id, p.sku, p.name
ORDER BY revenue DESC, p.id;
