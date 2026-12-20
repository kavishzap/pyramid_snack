-- Speed up login and workspace loads. Safe to re-run.
-- Additive indexes only: tables, columns, RLS, and RPCs stay unchanged,
-- so the existing POS mobile app can keep using the same database calls.
-- Run this in the Supabase SQL editor on the live database.

CREATE INDEX IF NOT EXISTS idx_categories_tenant ON categories(tenant_id, sort_order, name);
CREATE INDEX IF NOT EXISTS idx_dining_tables_tenant ON dining_tables(tenant_id, table_number);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_date ON orders(tenant_id, order_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_lines_tenant_order ON order_lines(tenant_id, order_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_order_lines_order ON order_lines(order_id);
CREATE INDEX IF NOT EXISTS idx_order_line_addons_tenant_line ON order_line_addons(tenant_id, order_line_id);
CREATE INDEX IF NOT EXISTS idx_order_line_addons_line ON order_line_addons(order_line_id);
CREATE INDEX IF NOT EXISTS idx_expenses_tenant_date ON expenses(tenant_id, expense_date DESC);
CREATE INDEX IF NOT EXISTS idx_expense_lines_tenant_expense ON expense_lines(tenant_id, expense_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_expense_lines_expense ON expense_lines(expense_id);

CREATE INDEX IF NOT EXISTS idx_journal_entries_tenant_source ON journal_entries(tenant_id, source);
CREATE INDEX IF NOT EXISTS idx_journal_lines_tenant ON journal_lines(tenant_id, journal_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_purchases_tenant_date ON purchases(tenant_id, purchase_date DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_lines_purchase ON purchase_lines(purchase_id);
CREATE INDEX IF NOT EXISTS idx_purchase_lines_tenant ON purchase_lines(tenant_id, purchase_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_tenant ON suppliers(tenant_id, name);
CREATE INDEX IF NOT EXISTS idx_money_receipts_tenant_date ON money_receipts(tenant_id, receipt_date DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_tenant_date ON supplier_payments(tenant_id, payment_date DESC);
