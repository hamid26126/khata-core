# 0004. Immutable ledger, corrected by reversals

Status: accepted

## Context

A khata is a record people argue about: "you wrote 5,000, I paid 3,000". If a posted entry can be edited or deleted, nobody can tell what was believed at the time, a balance can change without a trace, and a bug or a dishonest user can rewrite history. Accountants solved this long ago: never erase, only add a new entry that cancels the old one. Shopkeepers still make mistakes, so the model needs a first-class way to correct them.

## Decision

- **Posted rows never change.** `UPDATE`, `DELETE` and `TRUNCATE` on `transactions` and `postings` are rejected by triggers (S7). The rule binds every role, superusers included, unless triggers are disabled on purpose.
- **A transaction's postings are fixed when it is created.** A posting can only be inserted in the database transaction that creates its transaction. Without that rule a later balanced pair would pass the zero-sum check and still change what the transaction meant.
- **A mistake is undone by a reversal.** A reversal is a transaction of kind `reversal` with `reverses_id` pointing at the original, whose postings are the original's with every amount negated: same accounts, same parties, same currency. After both are posted, every balance is exactly what it was before the mistake. `reverseTransaction` builds one in the domain layer.
- **The database enforces that a reversal is a mirror**, not just the application. A deferred trigger compares the reversal's postings with the original's as multisets, so a reversal that is short, long or differently signed is rejected at COMMIT, however it was written.
- **A transaction is reversed at most once**, by a unique index on `reverses_id`. Two concurrent attempts leave exactly one reversal, because the second waits on the index and then fails.
- **A reversal cannot be reversed.** Reversing it would quietly re-apply the original. To redo something, post a new transaction.
- **A correction is a reversal plus a replacement**, posted in one database transaction (`LedgerRepository.correct`). Either both exist or neither does, so the books never lose the original effect or count it twice.
- The original's date is not changed. The reversal carries the date the correction was made, so reports for a past day stay as they were and the correction shows up on the day it happened.

## Consequences

- Full history is kept. A reader can always reconstruct what the books said at any time, and every correction names the transaction it cancels.
- Balances need no special handling for corrected entries: they are simply sums over postings.
- Staff permissions can treat reversal as its own action (S15: staff cannot reverse), because it is a distinct kind of transaction rather than an edit.
- A replacement is not linked to the transaction it replaces. The link from the reversal to the original is the audit trail; a `corrects_id` column can be added if a UI needs "replaced by" navigation.
- Anything that is not money, such as a party's phone number or name, stays editable. Those changes are not financial facts.
- Rows can only be removed by someone who disables triggers or drops the table, which is a deliberate act outside the application. The application role is restricted further in S14.
- The smallest 64-bit amount has no positive counterpart, so a transaction containing it cannot be reversed. No real amount comes near it.
