-- Top three products ranked by gross revenue, with a stable tie-breaker.
SELECT p.id AS product_id, p.sku, p.name AS product,
       SUM(s.quantity) AS units, SUM(s.revenue) AS revenue
FROM sales s
JOIN products p ON p.id = s.product_id
WHERE s.dataset_id = %(dataset_id)s
GROUP BY p.id, p.sku, p.name
ORDER BY revenue DESC, p.id
LIMIT 3;
