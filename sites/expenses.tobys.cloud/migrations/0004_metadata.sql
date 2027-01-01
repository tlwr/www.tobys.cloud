-- Flat string-to-string metadata, in the style of Kubernetes labels.
-- Existing rows read as {}. No data backfill.

ALTER TABLE expenses ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}'
  CHECK (json_valid(metadata) AND json_type(metadata) = 'object');

-- Deduplicate imported source transactions. Rows without a transaction id stay unconstrained.
-- SQLite unique indexes treat NULL as distinct, so the WHERE clause keeps unlabeled rows out.
CREATE UNIQUE INDEX expenses_source_synci_txn
ON expenses (
  json_extract(metadata, '$.source'),
  json_extract(metadata, '$."synci.io/transaction-id"')
)
WHERE json_extract(metadata, '$."synci.io/transaction-id"') IS NOT NULL;
