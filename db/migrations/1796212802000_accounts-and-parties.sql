-- Up Migration

CREATE TABLE accounts (
  id         uuid        PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id    uuid        NOT NULL REFERENCES shops (id),
  code       text        NOT NULL CHECK (code ~ '^[a-z][a-z_]{0,31}$'),
  name       text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  type       text        NOT NULL CHECK (type IN ('asset', 'liability', 'income', 'expense')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, code),
  -- Target of composite foreign keys, so a row can only reference accounts of its own shop.
  UNIQUE (shop_id, id)
);

CREATE TABLE parties (
  id         uuid        PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id    uuid        NOT NULL REFERENCES shops (id),
  kind       text        NOT NULL CHECK (kind IN ('customer', 'supplier')),
  name       text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  phone      text        CHECK (phone IS NULL OR length(btrim(phone)) BETWEEN 3 AND 32),
  notes      text        CHECK (notes IS NULL OR length(notes) <= 2000),
  archived   boolean     NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, id)
);

CREATE INDEX parties_shop_kind_name_idx ON parties (shop_id, kind, lower(name));

-- Down Migration

DROP TABLE parties;
DROP TABLE accounts;
