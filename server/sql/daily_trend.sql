-- Only days with sales are included; missing dates do not imply zero revenue.
SELECT sale_date, SUM(quantity) AS units, SUM(revenue) AS revenue
FROM sales
WHERE dataset_id = %(dataset_id)s
GROUP BY sale_date
ORDER BY sale_date;
