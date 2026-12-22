-- Top N products (default 5) ranked by gross revenue within the optional date range.
-- Product ID breaks ties deterministically so bar order stays stable across refreshes.
SELECT p.id AS product_id, p.sku, p.name AS product, p.category,
       COUNT(*) AS orders,
       SUM(s.quantity) AS units,
       SUM(s.revenue) AS revenue
FROM sales s
JOIN products p ON p.id = s.product_id
WHERE s.dataset_id = %(dataset_id)s
  AND (%(start_date)s::date IS NULL OR s.sale_date >= %(start_date)s::date)
  AND (%(end_date)s::date IS NULL OR s.sale_date <= %(end_date)s::date)
GROUP BY p.id, p.sku, p.name, p.category
ORDER BY revenue DESC, p.id ASC
LIMIT %(limit)s;
