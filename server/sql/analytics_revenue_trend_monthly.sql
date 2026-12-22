-- Monthly revenue trend: gross revenue, order count and units grouped by calendar month (YYYY-MM).
SELECT TO_CHAR(DATE_TRUNC('month', sale_date), 'YYYY-MM') AS period,
       COUNT(*) AS orders,
       SUM(quantity) AS units,
       SUM(revenue) AS revenue
FROM sales
WHERE dataset_id = %(dataset_id)s
  AND (%(start_date)s::date IS NULL OR sale_date >= %(start_date)s::date)
  AND (%(end_date)s::date IS NULL OR sale_date <= %(end_date)s::date)
GROUP BY DATE_TRUNC('month', sale_date)
ORDER BY DATE_TRUNC('month', sale_date) ASC;
