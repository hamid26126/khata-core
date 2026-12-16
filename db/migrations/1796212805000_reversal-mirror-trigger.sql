-- Up Migration

-- A reversal exists to cancel exactly one earlier transaction. The unique index on reverses_id
-- already allows one reversal per transaction; this trigger makes sure the reversal really
-- cancels it, whoever wrote it: every posting mirrored (same account, party and currency,
-- opposite amount), nothing added and nothing left out. It also stops reversals of reversals,
-- which would quietly re-apply the original. Checked at COMMIT, like the balance rule.
CREATE FUNCTION ledger_check_reversal() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_kind text;
  mismatches bigint;
BEGIN
  SELECT kind INTO target_kind
  FROM transactions
  WHERE shop_id = NEW.shop_id AND id = NEW.reverses_id;

  IF target_kind = 'reversal' THEN
    RAISE EXCEPTION 'transaction % is itself a reversal and cannot be reversed', NEW.reverses_id
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'reversal_target_is_original',
            HINT = 'Post a new transaction instead.';
  END IF;

  -- Postings are compared as multisets, so a repeated posting must be repeated exactly.
  -- Amounts are numeric so that negating the smallest bigint cannot overflow.
  WITH expected AS (
    SELECT account_id, party_id, -(amount_minor::numeric) AS amount, currency
    FROM postings
    WHERE shop_id = NEW.shop_id AND transaction_id = NEW.reverses_id
  ), actual AS (
    SELECT account_id, party_id, amount_minor::numeric AS amount, currency
    FROM postings
    WHERE shop_id = NEW.shop_id AND transaction_id = NEW.id
  )
  SELECT
    (SELECT count(*) FROM (SELECT * FROM expected EXCEPT ALL SELECT * FROM actual) AS missing) +
    (SELECT count(*) FROM (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected) AS extra)
  INTO mismatches;

  IF mismatches > 0 THEN
    RAISE EXCEPTION 'reversal % does not mirror transaction %', NEW.id, NEW.reverses_id
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'reversal_mirrors_original';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER transactions_reversal_mirrors
  AFTER INSERT ON transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.kind = 'reversal')
  EXECUTE FUNCTION ledger_check_reversal();

-- Down Migration

DROP TRIGGER transactions_reversal_mirrors ON transactions;
DROP FUNCTION ledger_check_reversal();
