-- Up Migration

CREATE TABLE transactions (
  id          uuid        PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id     uuid        NOT NULL REFERENCES shops (id),
  kind        text        NOT NULL CHECK (kind IN (
                'credit_given', 'sale_cash', 'payment_received',
                'purchase_credit', 'purchase_cash', 'payment_to_supplier',
                'expense', 'reversal'
              )),
  occurred_on date        NOT NULL,
  memo        text        CHECK (memo IS NULL OR length(memo) <= 500),
  reverses_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, id),
  -- A reversal points at a transaction of the same shop.
  FOREIGN KEY (shop_id, reverses_id) REFERENCES transactions (shop_id, id),
  -- Only reversals reference another transaction, and never themselves.
  CHECK ((kind = 'reversal') = (reverses_id IS NOT NULL)),
  CHECK (reverses_id IS NULL OR reverses_id <> id)
);

-- A transaction can be reversed at most once: a second reversal violates this index.
CREATE UNIQUE INDEX transactions_reverses_id_key ON transactions (reverses_id) WHERE reverses_id IS NOT NULL;
CREATE INDEX transactions_shop_occurred_idx ON transactions (shop_id, occurred_on DESC, id DESC);

CREATE TABLE postings (
  id             uuid   PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id        uuid   NOT NULL REFERENCES shops (id),
  transaction_id uuid   NOT NULL,
  account_id     uuid   NOT NULL,
  party_id       uuid,
  -- Signed minor units (paisa): positive is a debit, negative is a credit.
  amount_minor   bigint NOT NULL CHECK (amount_minor <> 0),
  currency       text   NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- Composite keys keep a posting, its transaction, account and party inside one shop.
  FOREIGN KEY (shop_id, transaction_id) REFERENCES transactions (shop_id, id),
  FOREIGN KEY (shop_id, account_id) REFERENCES accounts (shop_id, id),
  -- With party_id NULL this key is not checked (MATCH SIMPLE), so party-less postings are allowed.
  FOREIGN KEY (shop_id, party_id) REFERENCES parties (shop_id, id)
);

CREATE INDEX postings_transaction_idx ON postings (transaction_id);
CREATE INDEX postings_account_idx ON postings (shop_id, account_id, id);
CREATE INDEX postings_party_idx ON postings (shop_id, party_id, id) WHERE party_id IS NOT NULL;

-- Down Migration

DROP TABLE postings;
DROP TABLE transactions;
