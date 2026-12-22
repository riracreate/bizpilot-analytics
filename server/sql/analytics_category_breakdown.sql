-- Category breakdown: gross revenue, orders, units and server-computed share (percent)
-- grouped by product category within the optional date range.
WITH totals AS (
    SELECT p.category,
           COUNT(*) AS orders,
           SUM(s.quantity) AS units,
           SUM(s.revenue) AS revenue
    FROM sales s
    JOIN products p ON p.id = s.product_id
    WHERE s.dataset_id = %(dataset_id)s
      AND (%(start_date)s::date IS NULL OR s.sale_date >= %(start_date)s::date)
      AND (%(end_date)s::date IS NULL OR s.sale_date <= %(end_date)s::date)
    GROUP BY p.category
),
grand AS (
    SELECT COALESCE(SUM(revenue), 0.00) AS total_revenue FROM totals
)
SELECT t.category,
       t.orders,
       t.units,
       t.revenue,
       CASE WHEN g.total_revenue = 0 THEN 0.0
            ELSE ROUND((t.revenue / g.total_revenue) * 100, 1)
       END AS revenue_share_pct
FROM totals t
CROSS JOIN grand g
ORDER BY t.revenue DESC, t.category ASC;
