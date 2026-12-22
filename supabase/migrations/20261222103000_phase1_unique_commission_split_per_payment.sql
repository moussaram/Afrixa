-- A payment transaction has exactly one commission split record.
-- This database constraint makes webhook and verification retries race-safe.
CREATE UNIQUE INDEX IF NOT EXISTS commission_splits_transaction_id_unique
  ON public.commission_splits (transaction_id);
