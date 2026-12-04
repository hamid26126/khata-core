-- Up Migration

CREATE TABLE shops (
  id         uuid        PRIMARY KEY DEFAULT uuid_generate_v7(),
  name       text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  currency   text        NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            uuid        PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id       uuid        NOT NULL REFERENCES shops (id),
  email         text        NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  password_hash text        NOT NULL,
  role          text        NOT NULL CHECK (role IN ('owner', 'staff')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Login looks a user up by email before the shop is known, so email is unique across all shops.
CREATE UNIQUE INDEX users_email_key ON users (email);
CREATE INDEX users_shop_id_idx ON users (shop_id);

-- Down Migration

DROP TABLE users;
DROP TABLE shops;
