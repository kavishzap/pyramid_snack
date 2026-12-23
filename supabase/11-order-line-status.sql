-- POS open-order modifications: keep cancelled lines, track kitchen progress.
-- Safe to re-run. The back office still works if these columns are missing.

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS kitchen_done BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE order_lines
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'sent';

ALTER TABLE order_lines
  DROP CONSTRAINT IF EXISTS order_lines_status_check;

ALTER TABLE order_lines
  ADD CONSTRAINT order_lines_status_check
  CHECK (status IN ('sent', 'served', 'cancelled'));
