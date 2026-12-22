-- Chronological daily revenue series for one dataset, used to calibrate sales forecasts.
SELECT sale_date,
       COUNT(*) AS orders,
       SUM(quantity) AS units,
       SUM(revenue) AS revenue
FROM sales
WHERE dataset_id = %(dataset_id)s
GROUP BY sale_date
ORDER BY sale_date ASC;
