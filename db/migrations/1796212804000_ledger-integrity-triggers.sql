-- Up Migration

-- Balance and immutability rules that no application code path can bypass.
-- They apply to every role, superusers included, unless a superuser disables triggers explicitly.

-- Posted rows are history. Corrections are new reversal transactions (S9), never edits.
CREATE FUNCTION ledger_reject_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: posted ledger rows are immutable', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation',
          HINT = 'Post a reversal transaction instead.';
END
$$;

CREATE TRIGGER transactions_immutable
  BEFORE UPDATE OR DELETE ON transactions
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();

CREATE TRIGGER postings_immutable
  BEFORE UPDATE OR DELETE ON postings
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();
-- TRUNCATE needs its own trigger because row triggers do not fire for it. Only postings has one:
-- TRUNCATE transactions is refused by the foreign key from postings, and with CASCADE it reaches
-- the postings trigger.
CREATE TRIGGER postings_no_truncate
  BEFORE TRUNCATE ON postings
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change();

-- created_at is the proof that a transaction row belongs to the current database transaction:
-- now() is fixed for the whole transaction, so the column is forced to it and cannot be chosen.
CREATE FUNCTION ledger_stamp_transaction() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.created_at := now();
  RETURN NEW;
END
$$;

CREATE TRIGGER transactions_stamp
  BEFORE INSERT ON transactions
  FOR EACH ROW EXECUTE FUNCTION ledger_stamp_transaction();

-- A transaction's postings are fixed in the database transaction that creates it. Without this,
-- a later balanced pair of postings would pass the zero-sum check and still rewrite history.
CREATE FUNCTION ledger_guard_posting_insert() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  posted_at timestamptz;
BEGIN
  SELECT created_at INTO posted_at
  FROM transactions
  WHERE shop_id = NEW.shop_id AND id = NEW.transaction_id;

  -- An unknown transaction is reported by the foreign key, with the right error code.
  IF FOUND AND posted_at <> now() THEN
    RAISE EXCEPTION 'transaction % is already posted and cannot receive more postings', NEW.transaction_id
      USING ERRCODE = 'restrict_violation',
            HINT = 'Post a reversal transaction instead.';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER postings_guard_insert
  BEFORE INSERT ON postings
  FOR EACH ROW EXECUTE FUNCTION ledger_guard_posting_insert();

-- Checked at COMMIT, so postings can be inserted one by one in any order. The sum is a numeric,
-- so it cannot overflow however large the postings are.
CREATE FUNCTION ledger_check_transaction_balanced() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  posting_count bigint;
  currency_count bigint;
  total numeric;
BEGIN
  SELECT count(*), count(DISTINCT currency), coalesce(sum(amount_minor), 0)
  INTO posting_count, currency_count, total
  FROM postings
  WHERE shop_id = NEW.shop_id AND transaction_id = NEW.id;

  IF posting_count < 2 THEN
    RAISE EXCEPTION 'transaction % has % posting(s), at least 2 are required', NEW.id, posting_count
      USING ERRCODE = 'check_violation';
  END IF;
  IF currency_count <> 1 THEN
    RAISE EXCEPTION 'transaction % mixes % currencies, exactly 1 is allowed', NEW.id, currency_count
      USING ERRCODE = 'check_violation';
  END IF;
  IF total <> 0 THEN
    RAISE EXCEPTION 'transaction % does not balance: postings sum to %', NEW.id, total
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER transactions_balanced
  AFTER INSERT ON transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_check_transaction_balanced();

-- Down Migration

DROP TRIGGER transactions_balanced ON transactions;
DROP FUNCTION ledger_check_transaction_balanced();
DROP TRIGGER postings_guard_insert ON postings;
DROP FUNCTION ledger_guard_posting_insert();
DROP TRIGGER transactions_stamp ON transactions;
DROP FUNCTION ledger_stamp_transaction();
DROP TRIGGER postings_no_truncate ON postings;
DROP TRIGGER postings_immutable ON postings;
DROP TRIGGER transactions_immutable ON transactions;
DROP FUNCTION ledger_reject_change();
