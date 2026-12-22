-- Daily revenue trend: gross revenue, order count and units grouped by calendar day.
-- Only days with recorded sales appear; missing dates are not fabricated as zero.
SELECT TO_CHAR(sale_date, 'YYYY-MM-DD') AS period,
       COUNT(*) AS orders,
       SUM(quantity) AS units,
       SUM(revenue) AS revenue
FROM sales
WHERE dataset_id = %(dataset_id)s
  AND (%(start_date)s::date IS NULL OR sale_date >= %(start_date)s::date)
  AND (%(end_date)s::date IS NULL OR sale_date <= %(end_date)s::date)
GROUP BY sale_date
ORDER BY sale_date ASC;
