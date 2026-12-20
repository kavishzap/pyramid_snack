import type { AccountingBooks } from '@/lib/accounting'
import type { Category, CompanySettings, DiningTable, Expense, MenuItem, Order } from '@/lib/domain'

export type WorkspaceSnapshot = {
  auth: boolean
  tenantId: string | null
  menu: MenuItem[]
  tables: DiningTable[]
  orders: Order[]
  expenses: Expense[]
  categories: Category[]
  company: CompanySettings
  books: AccountingBooks
  expenseCategoryMap: Map<string, string>
}

let snapshot: WorkspaceSnapshot | null = null
let lastFetchedAt = 0

export const getWorkspaceSnapshot = () => snapshot

export const setWorkspaceSnapshot = (next: WorkspaceSnapshot | null) => {
  snapshot = next
  if (!next) lastFetchedAt = 0
}

export const markWorkspaceFetched = (_pathname?: string) => {
  lastFetchedAt = Date.now()
}

export const workspaceFetchedRecently = (maxAgeMs = 20000) =>
  lastFetchedAt > 0 && Date.now() - lastFetchedAt < maxAgeMs

export const clearWorkspaceFetchMark = () => {
  lastFetchedAt = 0
}
