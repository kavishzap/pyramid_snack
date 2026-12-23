export type OrderStatus = 'New' | 'Completed' | 'Cancelled'
export type OrderLineStatus = 'sent' | 'served' | 'cancelled'
export type PayMethod = 'cash' | 'bank' | 'credit'

export type MenuItem = {
  id: string
  name: string
  description: string
  category: string
  allowAddOn: boolean
  targetCategories?: string[]
  sellingPrice: number
  manufacturedPrice: number
  day: boolean
  night: boolean
  happyHour: boolean
}

export const isAddOnCategory = (name: string) => {
  const n = name.trim().toLowerCase().replace(/[\s_\-]+/g, '')
  return n === 'adons' || n === 'addons' || n === 'addon'
}

export type DiningTable = { id: string; number: number; capacity: number }
export type ExpenseLine = { id: string; description: string; qty: number; amount: number }
export type Expense = {
  id: string
  date: string
  category: string
  lines: ExpenseLine[]
  categoryId?: string
  paymentMethod?: 'cash' | 'bank'
  vatInclusive?: boolean
  vatClaimable?: boolean
}
export type OrderAddOn = { id: string; name: string; price: number; menuItemId?: string | null }
export type OrderLine = {
  id: string
  menuItemId: string | null
  name: string
  qty: number
  unitPrice: number
  addOns: OrderAddOn[]
  /** POS kitchen/bill state. Missing values are treated as `sent`. */
  status?: OrderLineStatus
}
export type Order = {
  id: string
  clientName: string
  tableNumber: number
  status: OrderStatus
  paymentMethod?: PayMethod
  lines: OrderLine[]
  /** Line items before discount (VAT-inclusive). Maps to `subtotal_amount`. */
  subtotal?: number
  /** Checkout discount (VAT-inclusive). Maps to `discount_amount`. */
  discount?: number
  /** Amount collected = subtotal − discount. Maps to `total_amount`. */
  total: number
  time: string
  date: string
  /** Kitchen finished remaining sent lines. The bill stays open until Complete Bill. */
  kitchenDone?: boolean
}
export type Category = { id: string; name: string; description: string }
export type CompanySettings = {
  logo: string
  name: string
  address: string
  phone: string
  email: string
  brn: string
  vatRegistered: boolean
  vatNumber: string
}

export const orderStatusToDb = (status: OrderStatus): 'new' | 'completed' | 'cancelled' => {
  if (status === 'Completed') return 'completed'
  if (status === 'Cancelled') return 'cancelled'
  return 'new'
}

export const orderStatusFromDb = (status: string): OrderStatus => {
  if (status === 'completed') return 'Completed'
  if (status === 'cancelled') return 'Cancelled'
  return 'New'
}

export const orderLineStatusFromDb = (status: unknown): OrderLineStatus => {
  const value = String(status ?? '').trim().toLowerCase()
  if (value === 'served' || value === 'cancelled') return value
  return 'sent'
}

export const isCancelledOrderLine = (line: Pick<OrderLine, 'status'>) =>
  orderLineStatusFromDb(line.status) === 'cancelled'

export const isBillableOrderLine = (line: Pick<OrderLine, 'status'>) =>
  !isCancelledOrderLine(line)

export const billableOrderLines = <T extends Pick<OrderLine, 'status'>>(lines: T[]) =>
  lines.filter(isBillableOrderLine)

export const cancelledOrderLines = <T extends Pick<OrderLine, 'status'>>(lines: T[]) =>
  lines.filter(isCancelledOrderLine)

export const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(16).slice(2)}`

const money2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100
const nearlyEqual = (a: number, b: number) => Math.abs(money2(a) - money2(b)) <= 0.02

const addOnQtySuffix = /^(.*?)\s*[×x]\s*(\d+)\s*$/i

/** POS stores extra add-on servings in the name, e.g. "boeuf ×2". */
export const addOnServings = (addOn: Pick<OrderAddOn, 'name'>) => {
  const match = String(addOn.name ?? '').trim().match(addOnQtySuffix)
  if (!match) return 1
  const servings = Number(match[2])
  return Number.isFinite(servings) && servings > 0 ? servings : 1
}

export const addOnCharge = (addOn: Pick<OrderAddOn, 'name' | 'price'>) =>
  money2((Number(addOn.price) || 0) * addOnServings(addOn))

export const addOnChargeTotal = (addOns: Array<Pick<OrderAddOn, 'name' | 'price'>>) =>
  money2(addOns.reduce((sum, addOn) => sum + addOnCharge(addOn), 0))

export const orderLineGrossAmount = (line: OrderLine) => {
  const addOns = addOnChargeTotal(line.addOns)
  return money2((Number(line.qty) || 0) * ((Number(line.unitPrice) || 0) + addOns))
}

export const orderLineAmount = (line: OrderLine) => {
  if (isCancelledOrderLine(line)) return 0
  return orderLineGrossAmount(line)
}

/**
 * The till saves `unit_price` as item + add-ons, while the back office saves the
 * item price only. Use stored `line_total` to recover the base unit price.
 */
export const baseUnitPriceFromStoredLine = ({
  unitPrice,
  qty,
  addOns,
  lineTotal,
}: {
  unitPrice: number
  qty: number
  addOns: Array<Pick<OrderAddOn, 'name' | 'price'>>
  lineTotal?: number | null
}) => {
  const storedUnit = money2(Math.max(Number(unitPrice) || 0, 0))
  const quantity = Number(qty) || 0
  const addOnPerUnit = addOnChargeTotal(addOns)
  if (!addOns.length || addOnPerUnit <= 0 || quantity <= 0) return storedUnit
  if (lineTotal == null || !Number.isFinite(Number(lineTotal))) return storedUnit

  const storedTotal = money2(Number(lineTotal))
  if (storedTotal <= 0) return storedUnit

  const inclusiveAmount = money2(quantity * storedUnit)
  const baseAmount = money2(quantity * (storedUnit + addOnPerUnit))
  if (!nearlyEqual(storedTotal, inclusiveAmount) || nearlyEqual(storedTotal, baseAmount)) {
    return storedUnit
  }

  const baseUnit = money2(Math.max(storedUnit - addOnPerUnit, 0))
  const recovered = money2(quantity * (baseUnit + addOnPerUnit))
  return nearlyEqual(recovered, storedTotal) ? baseUnit : storedUnit
}

/** If stored subtotal matches item+add-on unit prices, strip add-ons from unit prices. */
export const normalizeLoadedOrderLines = (lines: OrderLine[], storedSubtotal?: number | null) => {
  if (storedSubtotal == null || !Number.isFinite(Number(storedSubtotal))) return lines
  const stored = money2(Number(storedSubtotal))
  const billable = billableOrderLines(lines)
  if (stored <= 0 || !billable.some(line => line.addOns.length)) return lines

  const inclusive = money2(billable.reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.unitPrice) || 0), 0))
  const withAddOns = money2(billable.reduce((sum, line) => sum + orderLineGrossAmount(line), 0))
  if (!nearlyEqual(stored, inclusive) || nearlyEqual(stored, withAddOns)) return lines

  return lines.map(line => {
    const addOnPerUnit = addOnChargeTotal(line.addOns)
    if (!line.addOns.length || addOnPerUnit <= 0) return line
    return { ...line, unitPrice: money2(Math.max((Number(line.unitPrice) || 0) - addOnPerUnit, 0)) }
  })
}

export const orderSubtotal = (order: Pick<Order, 'lines' | 'subtotal'>) => {
  if (order.lines.length) {
    return money2(billableOrderLines(order.lines).reduce((sum, line) => sum + orderLineGrossAmount(line), 0))
  }
  return money2(Math.max(Number(order.subtotal) || 0, 0))
}

export const settleOrderAmounts = (order: Pick<Order, 'lines' | 'subtotal' | 'discount'> & { total?: number }) => {
  const subtotal = orderSubtotal(order)
  const discount = money2(Math.min(Math.max(Number(order.discount) || 0, 0), subtotal))
  return { subtotal, discount, total: money2(subtotal - discount) }
}

/** POS already stored billable totals. Prefer those for payable amounts. */
export const orderMoneyTotals = (order: Pick<Order, 'lines' | 'subtotal' | 'discount'> & { total?: number }) => {
  if (order.subtotal != null && Number.isFinite(Number(order.subtotal))) {
    const subtotal = money2(Math.max(Number(order.subtotal) || 0, 0))
    const discount = money2(Math.min(Math.max(Number(order.discount) || 0, 0), subtotal))
    const storedTotal = order.total == null ? null : Number(order.total)
    const total = storedTotal != null && Number.isFinite(storedTotal)
      ? money2(Math.max(storedTotal, 0))
      : money2(subtotal - discount)
    return { subtotal, discount, total }
  }
  return settleOrderAmounts(order)
}

export const orderDiscountAmount = (order: Pick<Order, 'lines' | 'subtotal' | 'discount'> & { total?: number }) =>
  orderMoneyTotals(order).discount

export const orderPayable = (order: Pick<Order, 'lines' | 'subtotal' | 'discount'> & { total?: number }) =>
  orderMoneyTotals(order).total

export const orderDiscountFactor = (order: Pick<Order, 'lines' | 'subtotal' | 'discount'> & { total?: number }) => {
  const { subtotal, total } = orderMoneyTotals(order)
  return subtotal > 0 ? total / subtotal : 1
}
