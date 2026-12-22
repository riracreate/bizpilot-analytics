-- Phase 2, initial schema. Apply to an empty database; safe to repeat.
-- Future structural changes need a new migration, not edits to existing tables here.
CREATE TABLE IF NOT EXISTS users (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    local_key TEXT NOT NULL UNIQUE CHECK (btrim(local_key) <> ''),
    display_name TEXT NOT NULL CHECK (btrim(display_name) <> ''),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS datasets (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id),
    source_key TEXT NOT NULL CHECK (btrim(source_key) <> ''),
    name TEXT NOT NULL CHECK (btrim(name) <> ''),
    currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, source_key),
    UNIQUE (id, user_id)
);

CREATE TABLE IF NOT EXISTS products (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id),
    sku TEXT NOT NULL CHECK (btrim(sku) <> ''),
    name TEXT NOT NULL CHECK (btrim(name) <> ''),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, sku),
    UNIQUE (id, user_id)
);

-- Grain: one product line in one dataset, identified by its source row number.
CREATE TABLE IF NOT EXISTS sales (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id),
    dataset_id BIGINT NOT NULL,
    product_id BIGINT NOT NULL,
    source_row INTEGER NOT NULL CHECK (source_row > 0),
    sale_date DATE NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price NUMERIC(12, 2) NOT NULL
        CHECK (unit_price >= 0 AND unit_price <> 'NaN'::numeric),
    revenue NUMERIC(24, 2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (dataset_id, source_row),
    FOREIGN KEY (dataset_id, user_id) REFERENCES datasets(id, user_id),
    FOREIGN KEY (product_id, user_id) REFERENCES products(id, user_id)
);

CREATE INDEX IF NOT EXISTS sales_dataset_date_idx ON sales(dataset_id, sale_date, id);
CREATE INDEX IF NOT EXISTS sales_product_idx ON sales(product_id);
