-- Summary KPIs for one dataset within an optional inclusive date range:
-- * total_revenue: sum of exact stored line revenues (NUMERIC, never floating point).
-- * total_orders: count of sales records matching the filter (each row is one order line).
-- * total_units: total item quantity sold across matching records.
-- * average_order_value (AOV): total_revenue / total_orders rounded to 2 decimals (0.00 when empty).
SELECT COUNT(*) AS total_orders,
       COALESCE(SUM(quantity), 0) AS total_units,
       COALESCE(SUM(revenue), 0.00) AS total_revenue,
       CASE WHEN COUNT(*) = 0 THEN 0.00
            ELSE ROUND(SUM(revenue) / COUNT(*), 2)
       END AS average_order_value
FROM sales
WHERE dataset_id = %(dataset_id)s
  AND (%(start_date)s::date IS NULL OR sale_date >= %(start_date)s::date)
  AND (%(end_date)s::date IS NULL OR sale_date <= %(end_date)s::date);
