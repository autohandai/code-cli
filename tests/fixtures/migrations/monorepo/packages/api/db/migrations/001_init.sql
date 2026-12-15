-- initial schema
CREATE TABLE customers (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  name TEXT
);

CREATE TABLE IF NOT EXISTS "audit_log" (
  id BIGINT NOT NULL,
  customer_id INTEGER REFERENCES customers(id),
  amount NUMERIC(10, 2) DEFAULT 0,
  created_at TIMESTAMP NOT NULL,
  PRIMARY KEY (id)
);
