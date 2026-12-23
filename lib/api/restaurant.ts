import { getSupabase } from '@/lib/supabase/client'
import {
  type Category,
  type CompanySettings,
  type DiningTable,
  type Expense,
  type MenuItem,
  type Order,
  type OrderLine,
  isAddOnCategory,
  baseUnitPriceFromStoredLine,
  isCancelledOrderLine,
  billableOrderLines,
  normalizeLoadedOrderLines,
  orderLineGrossAmount,
  orderLineStatusFromDb,
  settleOrderAmounts,
  orderStatusFromDb,
  orderStatusToDb,
} from '@/lib/domain'

type TenantRow = {
  id: string
  slug: string
  name: string
  address: string
  phone: string
  email: string
  brn: string
  vat_registered: boolean
  vat_number: string
  logo_url: string
  is_active?: boolean
}

export async function signIn(email: string, password: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  })
  if (error) {
    if (error.message.toLowerCase().includes('invalid login')) {
      throw new Error('Invalid email or password')
    }
    throw error
  }
  if (!data.user) throw new Error('Sign-in failed')
  return data
}

export async function signOut() {
  const supabase = getSupabase()
  const { error } = await supabase.auth.signOut()
  if (error) throw error
}

export async function getSession() {
  const supabase = getSupabase()
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  return data.session
}

/** Resolve restaurant from the signed-in Auth user. Creates one on first login (1 login = 1 restaurant). */
export async function resolveTenantId(_userId: string): Promise<{ tenantId: string; tenant: TenantRow }> {
  const supabase = getSupabase()

  const { data, error } = await supabase.rpc('ensure_my_restaurant')
  if (error) throw error

  const tenant = data as TenantRow | null
  if (!tenant?.id) {
    throw new Error('Could not create or load a restaurant. Run supabase/01-reset.sql then supabase/02-setup.sql.')
  }

  if (tenant.is_active === false) throw new Error('This restaurant workspace is inactive')
  return { tenantId: tenant.id, tenant }
}

export function companyFromTenant(tenant: TenantRow): CompanySettings {
  return {
    logo: tenant.logo_url || '',
    name: tenant.name || '',
    address: tenant.address || '',
    phone: tenant.phone || '',
    email: tenant.email || '',
    brn: tenant.brn || '',
    vatRegistered: Boolean(tenant.vat_registered),
    vatNumber: tenant.vat_number || '',
  }
}

export async function updateCompany(tenantId: string, company: CompanySettings) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('tenants')
    .update({
      name: company.name,
      address: company.address,
      phone: company.phone,
      email: company.email,
      brn: company.brn,
      vat_registered: company.vatRegistered,
      vat_number: company.vatNumber,
      logo_url: company.logo,
    })
    .eq('id', tenantId)
    .select('*')
    .single()
  if (error) throw error
  return companyFromTenant(data)
}

export async function fetchCategories(tenantId: string): Promise<Category[]> {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('categories')
    .select('*')
    .eq('tenant_id', tenantId)
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true })
  if (error) throw error
  return (data || []).map(row => ({
    id: row.id,
    name: row.name,
    description: row.description || '',
  }))
}

export async function saveCategory(tenantId: string, category: Category): Promise<Category> {
  const supabase = getSupabase()
  const payload = {
    tenant_id: tenantId,
    name: category.name,
    description: category.description,
  }
  if (category.id) {
    const { data, error } = await supabase.from('categories').update(payload).eq('id', category.id).eq('tenant_id', tenantId).select('*').single()
    if (error) throw error
    return { id: data.id, name: data.name, description: data.description || '' }
  }
  const { data, error } = await supabase.from('categories').insert(payload).select('*').single()
  if (error) throw error
  return { id: data.id, name: data.name, description: data.description || '' }
}

export async function deleteCategory(tenantId: string, id: string) {
  const supabase = getSupabase()
  const { error } = await supabase.from('categories').delete().eq('id', id).eq('tenant_id', tenantId)
  if (error) throw error
}

const MENU_ITEM_SELECT = '*, category:categories!category_id(name), menu_item_target_categories(categories!category_id(name))'

function throwQueryError(error: { message?: string } | null) {
  if (!error) return
  throw new Error(error.message || 'Could not load data')
}

async function fetchAllRows<T>(
  load: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message?: string } | null }>,
): Promise<T[]> {
  const size = 1000
  const rows: T[] = []
  for (let from = 0; ; from += size) {
    const { data, error } = await load(from, from + size - 1)
    throwQueryError(error)
    const page = data ?? []
    rows.push(...page)
    if (page.length < size) return rows
  }
}

function mapMenuItem(row: Record<string, unknown>, fallbackCategory = ''): MenuItem {
  const cat = row.category as { name?: string } | null
  const links = Array.isArray(row.menu_item_target_categories) ? row.menu_item_target_categories as Array<Record<string, unknown>> : []
  const category = String(cat?.name ?? fallbackCategory)
  const targetCategories = links
    .map(link => {
      const target = (link.categories ?? link.category) as { name?: string } | null
      return target?.name?.trim() || ''
    })
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b))
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    description: String(row.description ?? ''),
    category,
    allowAddOn: Boolean(row.allow_add_on),
    targetCategories: isAddOnCategory(category) && targetCategories.length ? targetCategories : undefined,
    sellingPrice: Number(row.selling_price ?? 0),
    manufacturedPrice: Number(row.manufactured_price ?? 0),
    day: Boolean(row.available_day),
    night: Boolean(row.available_night),
    happyHour: Boolean(row.available_happy_hour),
  }
}

async function replaceTargetCategories(tenantId: string, menuItemId: string, categoryIds: string[]) {
  const supabase = getSupabase()
  const { error: deleteError } = await supabase
    .from('menu_item_target_categories')
    .delete()
    .eq('tenant_id', tenantId)
    .eq('menu_item_id', menuItemId)
  throwQueryError(deleteError)
  if (!categoryIds.length) return
  const { error } = await supabase.from('menu_item_target_categories').insert(
    categoryIds.map(category_id => ({
      tenant_id: tenantId,
      menu_item_id: menuItemId,
      category_id,
    }))
  )
  throwQueryError(error)
}

export async function fetchMenu(tenantId: string): Promise<MenuItem[]> {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('menu_items')
    .select(MENU_ITEM_SELECT)
    .eq('tenant_id', tenantId)
    .eq('is_active', true)
    .order('name', { ascending: true })
  throwQueryError(error)
  return (data || []).map((row: Record<string, unknown>) => mapMenuItem(row))
}

export async function saveMenuItem(tenantId: string, item: MenuItem, categoryId: string | null, targetCategoryIds: string[] = []): Promise<MenuItem> {
  const supabase = getSupabase()
  const addon = isAddOnCategory(item.category)
  const payload = {
    tenant_id: tenantId,
    category_id: categoryId,
    name: item.name,
    description: item.description,
    allow_add_on: addon ? false : item.allowAddOn,
    selling_price: item.sellingPrice,
    manufactured_price: item.manufacturedPrice,
    available_day: item.day,
    available_night: item.night,
    available_happy_hour: item.happyHour,
    is_active: true,
  }
  const saved = item.id
    ? await supabase.from('menu_items').update(payload).eq('id', item.id).eq('tenant_id', tenantId).select('id').single()
    : await supabase.from('menu_items').insert(payload).select('id').single()
  throwQueryError(saved.error)
  const id = String((saved.data as { id: string }).id)
  await replaceTargetCategories(tenantId, id, addon ? targetCategoryIds : [])
  const { data: fresh, error: reloadError } = await supabase
    .from('menu_items')
    .select(MENU_ITEM_SELECT)
    .eq('id', id)
    .eq('tenant_id', tenantId)
    .single()
  if (!reloadError && fresh) return mapMenuItem(fresh as Record<string, unknown>, item.category)
  return {
    ...item,
    id,
    targetCategories: addon ? item.targetCategories : undefined,
  }
}

export async function deleteMenuItem(tenantId: string, id: string) {
  const supabase = getSupabase()
  const { error } = await supabase.from('menu_items').update({ is_active: false }).eq('id', id).eq('tenant_id', tenantId)
  if (error) throw error
}

export async function fetchTables(tenantId: string): Promise<DiningTable[]> {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('dining_tables')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('is_active', true)
    .order('table_number', { ascending: true })
  if (error) throw error
  return (data || []).map(row => ({
    id: row.id,
    number: row.table_number,
    capacity: row.capacity,
  }))
}

export async function saveTable(tenantId: string, table: DiningTable): Promise<DiningTable> {
  const supabase = getSupabase()
  const payload = {
    tenant_id: tenantId,
    table_number: table.number,
    capacity: table.capacity,
    is_active: true,
  }
  if (table.id) {
    const { data, error } = await supabase.from('dining_tables').update(payload).eq('id', table.id).eq('tenant_id', tenantId).select('*').single()
    if (error) throw error
    return { id: data.id, number: data.table_number, capacity: data.capacity }
  }
  const { data, error } = await supabase.from('dining_tables').insert(payload).select('*').single()
  if (error) throw error
  return { id: data.id, number: data.table_number, capacity: data.capacity }
}

export async function deleteTable(tenantId: string, id: string) {
  const supabase = getSupabase()
  const { error } = await supabase.from('dining_tables').update({ is_active: false }).eq('id', id).eq('tenant_id', tenantId)
  if (error) throw error
}

export async function fetchOrders(tenantId: string): Promise<Order[]> {
  const supabase = getSupabase()
  const [orderRows, lineRows, addOnRows] = await Promise.all([
    fetchAllRows<Record<string, unknown>>(async (from, to) => {
      const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('order_date', { ascending: false })
        .order('created_at', { ascending: false })
        .range(from, to)
      return { data: (data || []) as Record<string, unknown>[], error }
    }),
    fetchAllRows<Record<string, unknown>>(async (from, to) => {
      const { data, error } = await supabase
        .from('order_lines')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('order_id', { ascending: true })
        .order('sort_order', { ascending: true })
        .range(from, to)
      return { data: (data || []) as Record<string, unknown>[], error }
    }),
    fetchAllRows<Record<string, unknown>>(async (from, to) => {
      const { data, error } = await supabase
        .from('order_line_addons')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('order_line_id', { ascending: true })
        .range(from, to)
      return { data: (data || []) as Record<string, unknown>[], error }
    }),
  ])

  const addOnsByLine = new Map<string, OrderLine['addOns']>()
  for (const addOn of addOnRows) {
    const lineId = String(addOn.order_line_id ?? '')
    const list = addOnsByLine.get(lineId) || []
    list.push({
      id: String(addOn.id),
      name: String(addOn.name ?? ''),
      price: Number(addOn.price ?? 0),
      menuItemId: addOn.menu_item_id ? String(addOn.menu_item_id) : null,
    })
    addOnsByLine.set(lineId, list)
  }

  const linesByOrder = new Map<string, OrderLine[]>()
  for (const line of lineRows) {
    const orderId = String(line.order_id ?? '')
    const list = linesByOrder.get(orderId) || []
    const addOns = addOnsByLine.get(String(line.id)) || []
    const qty = Number(line.qty ?? 1)
    list.push({
      id: String(line.id),
      menuItemId: line.menu_item_id ? String(line.menu_item_id) : null,
      name: String(line.name ?? ''),
      qty,
      unitPrice: baseUnitPriceFromStoredLine({
        unitPrice: Number(line.unit_price ?? 0),
        qty,
        addOns,
        lineTotal: line.line_total == null ? null : Number(line.line_total),
      }),
      addOns,
      status: orderLineStatusFromDb(line.status),
    })
    linesByOrder.set(orderId, list)
  }

  return orderRows.map(row => {
    const time = String(row.order_time ?? '').slice(0, 5)
    const discount = Number(row.discount_amount ?? 0)
    const total = Number(row.total_amount ?? 0)
    const storedSubtotal = row.subtotal_amount == null ? null : Number(row.subtotal_amount)
    const lines = normalizeLoadedOrderLines(linesByOrder.get(String(row.id)) || [], storedSubtotal)
    const subtotal =
      storedSubtotal != null && Number.isFinite(storedSubtotal) && (storedSubtotal > 0 || !billableOrderLines(lines).length)
        ? storedSubtotal
        : settleOrderAmounts({ lines, discount, total }).subtotal
    return {
      id: String(row.order_number ?? row.id),
      clientName: String(row.client_name ?? 'Walk-in guest'),
      tableNumber: Number(row.table_number ?? 1),
      status: orderStatusFromDb(String(row.status ?? 'new')),
      lines,
      subtotal,
      discount,
      total,
      time,
      date: String(row.order_date ?? ''),
      paymentMethod: row.payment_method === 'bank' || row.payment_method === 'credit' ? row.payment_method : 'cash',
      kitchenDone: row.kitchen_done === true,
      _dbId: String(row.id),
    } as Order & { _dbId?: string }
  })
}

const missingColumn = (message: string, column: string) =>
  message.toLowerCase().includes(column.toLowerCase())

async function replaceLineAddOns(tenantId: string, lineId: string, addOns: OrderLine['addOns']) {
  const supabase = getSupabase()
  const { error: deleteError } = await supabase.from('order_line_addons').delete().eq('order_line_id', lineId).eq('tenant_id', tenantId)
  if (deleteError) throw deleteError
  if (!addOns.length) return
  const { error: addOnError } = await supabase.from('order_line_addons').insert(
    addOns.map(a => ({
      tenant_id: tenantId,
      order_line_id: lineId,
      menu_item_id: a.menuItemId ?? null,
      name: a.name,
      price: a.price,
    })),
  )
  if (addOnError) throw addOnError
}

async function insertOrderLine(
  tenantId: string,
  orderDbId: string,
  line: OrderLine,
  index: number,
) {
  const supabase = getSupabase()
  const payload = {
    ...( /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(line.id) ? { id: line.id } : {}),
    tenant_id: tenantId,
    order_id: orderDbId,
    menu_item_id: line.menuItemId,
    name: line.name,
    qty: line.qty,
    unit_price: line.unitPrice,
    line_total: orderLineGrossAmount(line),
    sort_order: index,
    status: isCancelledOrderLine(line) ? 'cancelled' as const : orderLineStatusFromDb(line.status) === 'served' ? 'served' as const : 'sent' as const,
  }
  const withStatus = await supabase.from('order_lines').insert(payload).select('id').single()
  if (!withStatus.error) return String(withStatus.data.id)
  if (!missingColumn(withStatus.error.message, 'status')) throw withStatus.error
  const { status: _status, ...legacy } = payload
  const fallback = await supabase.from('order_lines').insert(legacy).select('id').single()
  if (fallback.error) throw fallback.error
  return String(fallback.data.id)
}

async function syncExistingOrderLines(tenantId: string, orderDbId: string, lines: OrderLine[]) {
  const supabase = getSupabase()
  const withStatus = await supabase
    .from('order_lines')
    .select('id, status')
    .eq('tenant_id', tenantId)
    .eq('order_id', orderDbId)
  let existingRows = (withStatus.data || []) as Array<{ id: string; status?: string | null }>
  let hasStatusColumn = !withStatus.error
  if (withStatus.error) {
    if (!missingColumn(withStatus.error.message, 'status')) throw withStatus.error
    const fallback = await supabase
      .from('order_lines')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('order_id', orderDbId)
    if (fallback.error) throw fallback.error
    existingRows = (fallback.data || []) as Array<{ id: string; status?: string | null }>
    hasStatusColumn = false
  }

  const existingById = new Map(existingRows.map(row => [String(row.id), row]))
  const keptIds = new Set<string>()

  for (const [index, line] of lines.entries()) {
    const existing = existingById.get(line.id)
    const status = isCancelledOrderLine(line)
      ? 'cancelled'
      : orderLineStatusFromDb(existing?.status ?? line.status)
    if (existing) {
      const payload = {
        menu_item_id: line.menuItemId,
        name: line.name,
        qty: line.qty,
        unit_price: line.unitPrice,
        line_total: orderLineGrossAmount(line),
        sort_order: index,
        ...(hasStatusColumn ? { status } : {}),
      }
      const { error } = await supabase.from('order_lines').update(payload).eq('id', existing.id).eq('tenant_id', tenantId)
      if (error) throw error
      await replaceLineAddOns(tenantId, existing.id, line.addOns)
      keptIds.add(existing.id)
      continue
    }

    const lineId = await insertOrderLine(tenantId, orderDbId, { ...line, status: isCancelledOrderLine(line) ? 'cancelled' : 'sent' }, index)
    await replaceLineAddOns(tenantId, lineId, line.addOns)
    keptIds.add(lineId)
  }

  for (const row of existingRows) {
    if (keptIds.has(String(row.id))) continue
    if (hasStatusColumn) {
      const { error } = await supabase
        .from('order_lines')
        .update({ status: 'cancelled' })
        .eq('id', row.id)
        .eq('tenant_id', tenantId)
      if (error) throw error
    } else {
      const { error } = await supabase.from('order_lines').delete().eq('id', row.id).eq('tenant_id', tenantId)
      if (error) throw error
    }
  }
}

/** Map display order id (#1048) back to DB uuid via fetch cache helper */
export async function saveOrder(tenantId: string, order: Order, dbId?: string | null): Promise<Order> {
  const supabase = getSupabase()
  const { subtotal, discount, total } = settleOrderAmounts(order)
  const orderNumber = order.id || `#${Date.now().toString().slice(-4)}`
  const time = order.time.includes(':') ? (order.time.length === 5 ? `${order.time}:00` : order.time) : '12:00:00'

  let orderDbId = dbId || null
  if (!orderDbId && order.id) {
    const { data: existing } = await supabase
      .from('orders')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('order_number', order.id)
      .maybeSingle()
    orderDbId = existing?.id ?? null
  }

  const orderPayload = {
    tenant_id: tenantId,
    order_number: orderNumber,
    client_name: order.clientName || 'Walk-in guest',
    table_number: order.tableNumber,
    status: orderStatusToDb(order.status),
    order_date: order.date,
    order_time: time,
    total_amount: total,
    subtotal_amount: subtotal,
    discount_amount: discount,
    payment_method: order.paymentMethod === 'bank' || order.paymentMethod === 'credit' ? order.paymentMethod : 'cash',
  }

  const missingDiscountColumn = (message: string) =>
    message.includes('discount_amount') || message.includes('subtotal_amount')
      ? new Error('Run supabase/09-order-discount.sql to add order subtotal and discount columns, then try again.')
      : null

  if (orderDbId) {
    const { error } = await supabase.from('orders').update(orderPayload).eq('id', orderDbId).eq('tenant_id', tenantId)
    if (error) throw missingDiscountColumn(error.message) ?? error
    await syncExistingOrderLines(tenantId, orderDbId, order.lines)
  } else {
    const { data, error } = await supabase.from('orders').insert(orderPayload).select('id').single()
    if (error) throw missingDiscountColumn(error.message) ?? error
    const createdId = String(data.id)
    orderDbId = createdId
    for (const [index, line] of order.lines.entries()) {
      const lineId = await insertOrderLine(tenantId, createdId, line, index)
      await replaceLineAddOns(tenantId, lineId, line.addOns)
    }
  }

  return { ...order, id: orderNumber, subtotal, discount, total }
}

export async function updateOrderStatus(tenantId: string, orderNumber: string, status: Order['status']) {
  const supabase = getSupabase()
  const { error } = await supabase
    .from('orders')
    .update({ status: orderStatusToDb(status) })
    .eq('tenant_id', tenantId)
    .eq('order_number', orderNumber)
  if (error) throw error
}

export async function deleteOrder(tenantId: string, orderNumber: string) {
  const supabase = getSupabase()
  const { error } = await supabase.from('orders').delete().eq('tenant_id', tenantId).eq('order_number', orderNumber)
  if (error) throw error
}

export async function fetchExpenseCategoryMap(tenantId: string) {
  const supabase = getSupabase()
  const { data, error } = await supabase
    .from('expense_categories')
    .select('id, name, tenant_id')
    .or(`tenant_id.is.null,tenant_id.eq.${tenantId}`)
  if (error) throw error
  const byName = new Map<string, string>()
  for (const row of data || []) {
    if (!byName.has(row.name) || row.tenant_id === tenantId) byName.set(row.name, row.id)
  }
  return byName
}

export async function fetchExpenses(tenantId: string): Promise<Expense[]> {
  const supabase = getSupabase()
  const [expenseRows, lineRows] = await Promise.all([
    fetchAllRows<Record<string, unknown>>(async (from, to) => {
      const { data, error } = await supabase
        .from('expenses')
        .select('*, expense_categories(name)')
        .eq('tenant_id', tenantId)
        .order('expense_date', { ascending: false })
        .range(from, to)
      return { data: (data || []) as Record<string, unknown>[], error }
    }),
    fetchAllRows<Record<string, unknown>>(async (from, to) => {
      const { data, error } = await supabase
        .from('expense_lines')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('expense_id', { ascending: true })
        .order('sort_order', { ascending: true })
        .range(from, to)
      return { data: (data || []) as Record<string, unknown>[], error }
    }),
  ])

  const linesByExpense = new Map<string, Expense['lines']>()
  for (const line of lineRows) {
    const expenseId = String(line.expense_id ?? '')
    const list = linesByExpense.get(expenseId) || []
    list.push({
      id: String(line.id),
      description: String(line.description ?? ''),
      qty: Number(line.qty ?? 1),
      amount: Number(line.unit_amount ?? 0),
    })
    linesByExpense.set(expenseId, list)
  }

  return expenseRows.map(row => {
    const cat = row.expense_categories as { name?: string } | null
    return {
      id: String(row.id),
      date: String(row.expense_date ?? ''),
      category: String(cat?.name ?? ''),
      categoryId: String(row.category_id ?? ''),
      vatInclusive: row.vat_inclusive !== false,
      vatClaimable: row.vat_claimable !== false,
      paymentMethod: row.payment_method === 'bank' ? 'bank' : 'cash',
      lines: linesByExpense.get(String(row.id)) || [],
    }
  })
}

export async function saveExpense(tenantId: string, expense: Expense, categoryId: string): Promise<Expense> {
  const supabase = getSupabase()
  const total = expense.lines.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.amount) || 0), 0)
  const payload = {
    tenant_id: tenantId,
    expense_date: expense.date,
    category_id: categoryId,
    total_amount: total,
    vat_inclusive: expense.vatInclusive !== false,
    vat_claimable: expense.vatClaimable !== false,
    payment_method: expense.paymentMethod === 'bank' ? 'bank' : 'cash',
  }

  let expenseId = expense.id || null
  if (expenseId) {
    const { error } = await supabase.from('expenses').update(payload).eq('id', expenseId).eq('tenant_id', tenantId)
    if (error) throw error
    await supabase.from('expense_lines').delete().eq('expense_id', expenseId)
  } else {
    const { data, error } = await supabase.from('expenses').insert(payload).select('id').single()
    if (error) throw error
    expenseId = data.id
  }

  if (expense.lines.length) {
    const { error } = await supabase.from('expense_lines').insert(
      expense.lines.map((line, index) => ({
        tenant_id: tenantId,
        expense_id: expenseId!,
        description: line.description,
        qty: line.qty,
        unit_amount: line.amount,
        sort_order: index,
      })),
    )
    if (error) throw error
  }

  return { ...expense, id: expenseId!, categoryId }
}

export async function deleteExpense(tenantId: string, id: string) {
  const supabase = getSupabase()
  const { error } = await supabase.from('expenses').delete().eq('id', id).eq('tenant_id', tenantId)
  if (error) throw error
}

export async function loadWorkspace(userId: string) {
  const { tenantId, tenant } = await resolveTenantId(userId)
  const [categories, menu, tables, orders, expenses, expenseCategories] = await Promise.all([
    fetchCategories(tenantId),
    fetchMenu(tenantId),
    fetchTables(tenantId),
    fetchOrders(tenantId),
    fetchExpenses(tenantId),
    fetchExpenseCategoryMap(tenantId),
  ])
  return {
    tenantId,
    company: companyFromTenant(tenant),
    categories,
    menu,
    tables,
    orders,
    expenses,
    expenseCategories,
  }
}
