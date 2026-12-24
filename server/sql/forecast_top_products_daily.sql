-- Daily revenue history for the top 3 products by gross revenue in one dataset.
WITH ranked AS (
    SELECT p.id AS product_id, p.sku, p.name AS product, p.category,
           SUM(s.revenue) AS total_revenue
    FROM sales s
    JOIN products p ON p.id = s.product_id
    WHERE s.dataset_id = %(dataset_id)s
    GROUP BY p.id, p.sku, p.name, p.category
    ORDER BY total_revenue DESC, p.id ASC
    LIMIT 3
)
SELECT r.product_id, r.sku, r.product, r.category, r.total_revenue,
       s.sale_date,
       COUNT(*) AS orders,
       SUM(s.quantity) AS units,
       SUM(s.revenue) AS revenue
FROM ranked r
JOIN sales s ON s.product_id = r.product_id AND s.dataset_id = %(dataset_id)s
GROUP BY r.product_id, r.sku, r.product, r.category, r.total_revenue, s.sale_date
ORDER BY r.total_revenue DESC, r.product_id ASC, s.sale_date ASC;
