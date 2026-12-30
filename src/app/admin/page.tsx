'use client'
import { useEffect, useState, useMemo, useCallback } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { getCurrentProfile } from '@/lib/auth'
import { supabase } from '@/lib/supabase'
import { fetchAll } from '@/lib/fetchAll'
import { loadPresaleHeld } from '@/lib/presaleHeld'

type Store = { id: number; name: string }
type Category = { id: number; name: string; sort_order: number }
type Product = { id: number; category_id: number; brand: string | null; name: string; required_qty: number; dealer: string | null; manufacturer: string | null }
type SessionSummary = { id: string; store_id: number; entry_date: string; status: 'draft' | 'completed'; completed_at: string | null }
type StoreProductSummary = {
  store_id: number
  product_id: number
  opening_stock: number
  required_qty: number
  sort_order: number
  product: { id: number; category_id: number; brand: string | null; name: string; dealer: string | null; manufacturer: string | null; usage_only: boolean }
}
type MovementSummary = { store_id: number; product_id: number; quantity: number; occurred_on: string; movement_type: string }
type StoreAssignment = { store_id: number; product_id: number; sort_order: number; opening_stock: number }
type InventoryMovement = {
  id: string
  store_id: number
  product_id: number
  occurred_on: string
  quantity: number
  movement_type: string
}
type UsageLog = { id: number; store_id: number; product_id: number; date: string; quantity: number; type: string }
type Receipt = { id: number; product_id: number; date: string; quantity: number }
type Balance = { product_id: number; year_month: string; carry_over: number }
const MOVEMENT_META: Record<string, { short: string; label: string; className: string }> = {
  purchase_order: { short: '入', label: '入荷・発注', className: 'bg-orange-100 text-orange-700 font-bold' },
  transfer_in: { short: '移', label: '店舗移動（入）', className: 'bg-purple-50 text-purple-700' },
  transfer_out: { short: '移', label: '店舗移動（出）', className: 'bg-purple-50 text-purple-700' },
  usage: { short: '業', label: '業務利用', className: 'bg-blue-50 text-blue-700' },
  retail_sale: { short: '販', label: '店販販売', className: 'bg-green-50 text-green-700' },
  personal_sale: { short: '個', label: '個人販売', className: 'bg-amber-50 text-amber-700' },
  adjustment: { short: '調', label: '誤差調整', className: 'bg-gray-100 text-gray-700' },
}

const SHARED_CATEGORY_NAME = '全店在庫'
const MOVEMENT_ORDER = ['purchase_order', 'transfer_in', 'transfer_out', 'usage', 'retail_sale', 'personal_sale', 'adjustment']
const TYPE_CYCLE: Record<string, string> = { '業務': '店販', '店販': '個人', '個人': '業務' }
const TYPE_COLOR: Record<string, string> = {
  '業務': 'bg-blue-50 text-blue-700',
  '店販': 'bg-green-50 text-green-700',
  '個人': 'bg-amber-50 text-amber-700',
}

function getDays(year: number, month: number) {
  const n = new Date(year, month, 0).getDate()
  return Array.from({ length: n }, (_, i) => i + 1)
}
function toDate(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`
}
function toYM(year: number, month: number) {
  return `${year}-${String(month).padStart(2,'0')}`
}
function dow(year: number, month: number, d: number) {
  return ['日','月','火','水','木','金','土'][new Date(year, month-1, d).getDay()]
}

function normalizeSearch(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, '')
}

function signedQuantity(quantity: number) {
  return quantity > 0 ? `+${quantity}` : String(quantity)
}

function supplierName(row: Pick<StoreProductSummary, 'product'>) {
  return row.product.dealer || row.product.manufacturer || '発注先未設定'
}

function sortBySheetGroups<T>(items: T[], getSupplier: (item: T) => string, getCategoryId: (item: T) => number, getSortOrder: (item: T) => number) {
  const originalOrder = [...items].sort((a, b) => getSortOrder(a) - getSortOrder(b))
  const supplierOrder = new Map<string, number>()
  const categoryOrder = new Map<string, number>()
  originalOrder.forEach((item, index) => {
    const supplier = getSupplier(item)
    const categoryKey = `${supplier}_${getCategoryId(item)}`
    if (!supplierOrder.has(supplier)) supplierOrder.set(supplier, index)
    if (!categoryOrder.has(categoryKey)) categoryOrder.set(categoryKey, index)
  })
  return originalOrder.sort((a, b) => {
    const aSupplier = getSupplier(a)
    const bSupplier = getSupplier(b)
    return (supplierOrder.get(aSupplier) ?? 0) - (supplierOrder.get(bSupplier) ?? 0)
      || (categoryOrder.get(`${aSupplier}_${getCategoryId(a)}`) ?? 0) - (categoryOrder.get(`${bSupplier}_${getCategoryId(b)}`) ?? 0)
      || getSortOrder(a) - getSortOrder(b)
  })
}

function MovementCell({ movements }: { movements: InventoryMovement[] }) {
  const summaries = useMemo(() => {
    const totals = new Map<string, number>()
    movements.forEach((movement) => {
      totals.set(movement.movement_type, (totals.get(movement.movement_type) ?? 0) + movement.quantity)
    })
    return Array.from(totals.entries())
      .filter(([, quantity]) => quantity !== 0)
      .sort(([a], [b]) => {
        const aIndex = MOVEMENT_ORDER.indexOf(a)
        const bIndex = MOVEMENT_ORDER.indexOf(b)
        return (aIndex < 0 ? MOVEMENT_ORDER.length : aIndex) - (bIndex < 0 ? MOVEMENT_ORDER.length : bIndex)
      })
  }, [movements])

  if (summaries.length === 0) return null

  return (
    <div className="flex min-h-7 flex-col justify-center gap-0.5 px-0.5 py-0.5">
      {summaries.map(([type, quantity]) => {
        const meta = MOVEMENT_META[type] ?? { short: '他', label: type, className: 'bg-gray-100 text-gray-700' }
        return (
          <span key={type} title={`${meta.label} ${signedQuantity(quantity)}`} className={`whitespace-nowrap rounded px-0.5 text-[9px] font-bold leading-4 ${meta.className}`}>
            {type === 'usage' ? '' : meta.short}{signedQuantity(quantity)}
          </span>
        )
      })}
    </div>
  )
}

function InventoryHistoryTable({ stores, products, year, month, categories, selectedCat, onSelectCat, onPrevMonth, onNextMonth }: {
  stores: Store[]
  products: Product[]
  year: number
  month: number
  categories: Category[]
  selectedCat: number | null
  onSelectCat: (categoryId: number) => void
  onPrevMonth: () => void
  onNextMonth: () => void
}) {
  const [movements, setMovements] = useState<InventoryMovement[]>([])
  const [assignments, setAssignments] = useState<StoreAssignment[]>([])
  const [priorNet, setPriorNet] = useState<Map<string, number>>(new Map())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selectedStoreId, setSelectedStoreId] = useState<number | 'all'>('all')
  // 期間を指定して見る（null のときは今までどおり月ごと）。見終わったら「月ごとに戻す」で元の表示に戻る
  const [range, setRange] = useState<{ from: string; to: string } | null>(null)
  const [rangeDraft, setRangeDraft] = useState<{ from: string; to: string } | null>(null)
  const from = range?.from ?? toDate(year, month, 1)
  const to = range?.to ?? toDate(year, month, getDays(year, month).length)

  function applyRange() {
    if (!rangeDraft?.from || !rangeDraft.to) { setError('いつから・いつまでを入れてください。'); return }
    if (rangeDraft.from > rangeDraft.to) { setError('「いつから」は「いつまで」より前の日にしてください。'); return }
    const dayCount = (Date.parse(rangeDraft.to) - Date.parse(rangeDraft.from)) / 86_400_000 + 1
    if (dayCount > 93) { setError('期間は3か月（93日）までにしてください。'); return }
    setError('')
    setRange({ from: rangeDraft.from, to: rangeDraft.to })
  }

  function clearRange() {
    setRange(null)
    setRangeDraft(null)
    setError('')
  }

  const loadHistory = useCallback(async () => {
    if (products.length === 0) {
      setMovements([])
      setAssignments([])
      return
    }
    setLoading(true)
    setError('')
    const productIds = products.map((product) => product.id)
    const [movementResult, assignmentResult, priorResult] = await Promise.all([
      fetchAll((start, end) => supabase.from('inventory_movements')
        .select('id, store_id, product_id, occurred_on, quantity, movement_type')
        .in('product_id', productIds)
        .gte('occurred_on', from)
        .lte('occurred_on', to)
        .order('occurred_on')
        .order('created_at')
        .order('id')
        .range(start, end)),
      fetchAll((start, end) => supabase.from('store_products').select('store_id, product_id, sort_order, opening_stock').in('product_id', productIds)
        .order('store_id').order('product_id').range(start, end)),
      // 繰越の計算用：この月より前の入出庫
      fetchAll((start, end) => supabase.from('inventory_movements')
        .select('id, store_id, product_id, quantity')
        .in('product_id', productIds)
        .lt('occurred_on', from)
        .order('id')
        .range(start, end)),
    ])
    if (movementResult.error || assignmentResult.error || priorResult.error) {
      setError('入出庫履歴を読み込めませんでした。')
    }
    setMovements((movementResult.data ?? []) as InventoryMovement[])
    setAssignments((assignmentResult.data ?? []) as StoreAssignment[])
    const prior = new Map<string, number>()
    ;((priorResult.data ?? []) as { store_id: number; product_id: number; quantity: number }[]).forEach((row) => {
      const key = `${row.store_id}_${row.product_id}`
      prior.set(key, (prior.get(key) ?? 0) + row.quantity)
    })
    setPriorNet(prior)
    setLoading(false)
  }, [from, products, to])

  useEffect(() => { void loadHistory() }, [loadHistory])

  // 表に並べる日付（月ごとならその月の1日〜末日、期間を指定したらその間）
  const dates = useMemo(() => {
    const list: string[] = []
    for (let time = Date.parse(`${from}T00:00:00Z`); time <= Date.parse(`${to}T00:00:00Z`); time += 86_400_000) {
      list.push(new Date(time).toISOString().slice(0, 10))
    }
    return list
  }, [from, to])
  const movementCellMap = useMemo(() => {
    const map = new Map<string, InventoryMovement[]>()
    movements.forEach((movement) => {
      const key = `${movement.store_id}_${movement.product_id}_${movement.occurred_on}`
      const rows = map.get(key) ?? []
      rows.push(movement)
      map.set(key, rows)
    })
    return map
  }, [movements])
  // 「増減」「月末在庫」列は非表示中（本部の希望）。戻すときにこの集計を使う（月末在庫 ＝ 繰越 ＋ これ）
  const monthlyNetMap = useMemo(() => {
    const map = new Map<string, number>()
    movements.forEach((movement) => {
      const key = `${movement.store_id}_${movement.product_id}`
      map.set(key, (map.get(key) ?? 0) + movement.quantity)
    })
    return map
  }, [movements])
  const monthlyTypeMap = useMemo(() => {
    const map = new Map<string, number>()
    movements.forEach((movement) => {
      const key = `${movement.store_id}_${movement.product_id}_${movement.movement_type}`
      map.set(key, (map.get(key) ?? 0) + movement.quantity)
    })
    return map
  }, [movements])
  const storeIdsByProduct = useMemo(() => {
    const map = new Map<number, Set<number>>()
    assignments.forEach((assignment) => {
      const storeIds = map.get(assignment.product_id) ?? new Set<number>()
      storeIds.add(assignment.store_id)
      map.set(assignment.product_id, storeIds)
    })
    movements.forEach((movement) => {
      const storeIds = map.get(movement.product_id) ?? new Set<number>()
      storeIds.add(movement.store_id)
      map.set(movement.product_id, storeIds)
    })
    return map
  }, [assignments, movements])
  const visibleStores = selectedStoreId === 'all'
    ? stores
    : stores.filter((store) => store.id === selectedStoreId)
  // 繰越 ＝ 8月末の在庫（opening_stock）＋ この月より前の入出庫
  const carryMap = useMemo(() => new Map(
    assignments.map((assignment) => {
      const key = `${assignment.store_id}_${assignment.product_id}`
      return [key, (assignment.opening_stock ?? 0) + (priorNet.get(key) ?? 0)]
    })
  ), [assignments, priorNet])
  const assignmentOrderMap = useMemo(() => new Map(
    assignments.map((assignment) => [`${assignment.store_id}_${assignment.product_id}`, assignment.sort_order])
  ), [assignments])
  const historyProducts = useMemo(() => {
    // 全店表示は本店（LABO）の並び順、店舗を選んだときはその店の並び順。LABOに無い商品は他の店の並び順で後ろに
    const ranked = stores.map((store) => store.id)
    const baseId = selectedStoreId === 'all'
      ? (stores.find((store) => store.name === 'LABO')?.id ?? ranked[0])
      : selectedStoreId
    const order = selectedStoreId === 'all' ? [baseId, ...ranked.filter((id) => id !== baseId)] : [baseId]
    const list = selectedStoreId === 'all'
      ? products
      : products.filter((product) => storeIdsByProduct.get(product.id)?.has(selectedStoreId))
    const keyOf = (product: Product): [number, number] => {
      for (let i = 0; i < order.length; i++) {
        const value = assignmentOrderMap.get(`${order[i]}_${product.id}`)
        if (value !== undefined && value !== null) return [i, value]
      }
      return [order.length, Number.MAX_SAFE_INTEGER]
    }
    const compare = (a: Product, b: Product) => {
      const ka = keyOf(a)
      const kb = keyOf(b)
      return ka[0] - kb[0] || ka[1] - kb[1] || a.name.localeCompare(b.name, 'ja', { numeric: true })
    }
    const sorted = [...list].sort(compare)
    // ブランドごとにまとめる（ブランドの順番は、そのブランドの商品が最初に出てくる位置）
    const brandKey = (product: Product) => {
      const brand = (product.brand ?? '').replace(/\s+/g, '')
      return brand ? `b:${brand}` : `p:${product.id}`
    }
    const firstIndex = new Map<string, number>()
    sorted.forEach((product, index) => {
      const key = brandKey(product)
      if (!firstIndex.has(key)) firstIndex.set(key, index)
    })
    const position = new Map(sorted.map((product, index) => [product.id, index]))
    return sorted.sort((a, b) => (
      (firstIndex.get(brandKey(a)) ?? 0) - (firstIndex.get(brandKey(b)) ?? 0)
      || (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0)
    ))
  }, [assignmentOrderMap, products, selectedStoreId, storeIdsByProduct, stores])
  const hasVisibleProducts = historyProducts.some((product) => (
    visibleStores.some((store) => storeIdsByProduct.get(product.id)?.has(store.id))
  ))

  return (
    <section>
      <div className="mx-3 mb-2 mt-5 flex items-end justify-between gap-3">
        <div>
          <h2 className="font-bold text-gray-800">{range ? '期間の入出庫履歴' : '月別の入出庫履歴'}</h2>
          <p className="text-xs text-gray-400">店舗入力・入荷・店舗移動・販売をすべて同じ表に反映</p>
        </div>
        <button onClick={() => void loadHistory()} className="shrink-0 rounded-lg bg-gray-100 px-3 py-1.5 text-xs text-gray-600">更新</button>
      </div>
      <div className="mx-3 mb-2 flex flex-wrap items-center gap-1">
        {range ? (
          <>
            <span className="rounded-lg bg-amber-100 px-2 py-1 text-sm font-bold text-amber-900">{range.from.replaceAll('-', '/')} 〜 {range.to.replaceAll('-', '/')}</span>
            <button onClick={clearRange} className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-bold text-white">月ごとの表示に戻す</button>
          </>
        ) : (
          <>
            <button onClick={onPrevMonth} className="rounded border border-gray-200 px-2 py-1 text-sm">‹</button>
            <span className="px-1 text-sm font-medium">{year}年{month}月</span>
            <button onClick={onNextMonth} className="rounded border border-gray-200 px-2 py-1 text-sm">›</button>
            {!rangeDraft && <button onClick={() => setRangeDraft({ from: toDate(year, month, 1), to: toDate(year, month, getDays(year, month).length) })} className="ml-2 rounded-lg border border-amber-300 bg-white px-3 py-1 text-xs font-bold text-amber-700">期間を指定して見る</button>}
          </>
        )}
      </div>
      {!range && rangeDraft && (
        <div className="mx-3 mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-gray-700">
          <label className="flex items-center gap-1">いつから
            <input type="date" value={rangeDraft.from} onChange={(event) => setRangeDraft({ ...rangeDraft, from: event.target.value })} className="rounded-lg border border-gray-200 bg-white px-2 py-1 text-base" />
          </label>
          <label className="flex items-center gap-1">いつまで
            <input type="date" value={rangeDraft.to} onChange={(event) => setRangeDraft({ ...rangeDraft, to: event.target.value })} className="rounded-lg border border-gray-200 bg-white px-2 py-1 text-base" />
          </label>
          <button onClick={applyRange} className="rounded-lg bg-amber-500 px-3 py-1.5 font-bold text-white">表示</button>
          <button onClick={() => setRangeDraft(null)} className="rounded-lg bg-white px-3 py-1.5 text-gray-600">やめる</button>
          <span className="w-full text-[11px] text-gray-500">3か月（93日）まで。見終わったら「月ごとの表示に戻す」で元に戻ります。</span>
        </div>
      )}
      <div className="mx-3 mb-2 flex gap-1 overflow-x-auto pb-1">
        {categories.map((cat) => (
          <button key={cat.id} onClick={() => onSelectCat(cat.id)}
            className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${selectedCat === cat.id ? 'bg-blue-500 text-white' : 'bg-gray-100 text-gray-600'}`}>
            {cat.name}
          </button>
        ))}
      </div>
      <div className="mx-3 mb-3 flex gap-1 overflow-x-auto pb-1">
        <button onClick={() => setSelectedStoreId('all')}
          className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium ${selectedStoreId === 'all' ? 'bg-blue-500 text-white' : 'bg-gray-100 text-gray-600'}`}>
          全店
        </button>
        {stores.map((store) => (
          <button key={store.id} onClick={() => setSelectedStoreId(store.id)}
            className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium ${selectedStoreId === store.id ? 'bg-blue-500 text-white' : 'bg-gray-100 text-gray-600'}`}>
            {store.name}
          </button>
        ))}
      </div>
      {error && <p className="mx-3 mb-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
      {loading ? (
        <p className="py-12 text-center text-sm text-gray-400">入出庫履歴を読み込み中...</p>
      ) : (
        <div className="max-h-[75vh] overflow-auto pb-2">
          <table className="w-max table-fixed border-collapse text-xs">
            <thead className="sticky top-0 z-30">
              <tr className="bg-gray-100">
                <th className="sticky left-0 z-30 w-14 min-w-14 border border-gray-200 bg-gray-100 px-1 py-1.5 text-left text-[10px]">ブランド</th>
                <th className="sticky left-[56px] z-30 w-48 min-w-48 border border-gray-200 bg-gray-100 px-1 py-1.5 text-left">商品名</th>
                <th className="sticky left-[248px] z-30 w-10 min-w-10 border border-gray-200 bg-gray-100 px-1 py-1.5 text-center text-[10px] text-gray-500">店舗</th>
                <th className="sticky left-[288px] z-30 w-9 min-w-9 border border-gray-200 bg-white px-0.5 py-1.5 text-center text-[10px] font-bold text-gray-700">繰越</th>
                <th className="sticky left-[324px] z-30 w-9 min-w-9 border border-gray-200 bg-orange-50 px-0.5 py-1.5 text-center text-[10px] font-bold text-orange-700">入荷</th>
                <th className="sticky left-[360px] z-30 w-9 min-w-9 border border-gray-200 bg-blue-50 px-0.5 py-1.5 text-center text-[10px] font-bold text-blue-700">業務</th>
                <th className="sticky left-[396px] z-30 w-9 min-w-9 border border-gray-200 bg-green-50 px-0.5 py-1.5 text-center text-[10px] font-bold text-green-700">店販</th>
                <th className="sticky left-[432px] z-30 w-9 min-w-9 border border-gray-200 bg-amber-50 px-0.5 py-1.5 text-center text-[10px] font-bold text-amber-700">個人</th>
                <th className="sticky left-[468px] z-30 w-9 min-w-9 border border-gray-200 bg-gray-200 px-0.5 py-1.5 text-center text-[10px] font-bold text-gray-700">誤差</th>
                {dates.map((date) => {
                  const [y, m, d] = date.split('-').map(Number)
                  const dayOfWeek = dow(y, m, d)
                  return (
                    <th key={date} className={`w-14 min-w-14 border border-gray-200 px-0 py-1 text-center ${dayOfWeek === '日' ? 'bg-red-50 text-red-500' : dayOfWeek === '土' ? 'bg-blue-50 text-blue-500' : 'bg-gray-100 text-gray-500'}`}>
                      <div>{range ? `${m}/${d}` : d}</div><div className="text-[9px]">{dayOfWeek}</div>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {historyProducts.flatMap((product, productIndex) => {
                const productStoreIds = storeIdsByProduct.get(product.id) ?? new Set<number>()
                const productStores = visibleStores.filter((store) => productStoreIds.has(store.id))
                const rowBackground = productIndex % 2 === 0 ? 'bg-white' : 'bg-gray-50'
                return productStores.map((store, storeIndex) => {
                  const incomingTotal = (monthlyTypeMap.get(`${store.id}_${product.id}_purchase_order`) ?? 0)
                    + (monthlyTypeMap.get(`${store.id}_${product.id}_transfer_in`) ?? 0)
                  const usageTotal = -(monthlyTypeMap.get(`${store.id}_${product.id}_usage`) ?? 0)
                  const retailTotal = -(monthlyTypeMap.get(`${store.id}_${product.id}_retail_sale`) ?? 0)
                  const personalTotal = -(monthlyTypeMap.get(`${store.id}_${product.id}_personal_sale`) ?? 0)
                  const adjustmentTotal = monthlyTypeMap.get(`${store.id}_${product.id}_adjustment`) ?? 0
                  const carryOver = carryMap.get(`${store.id}_${product.id}`) ?? 0
                  return (
                    <tr key={`${product.id}_${store.id}`} className={rowBackground}>
                      <td className={`sticky left-0 z-10 whitespace-normal break-words border border-gray-200 px-1 py-1 text-[9px] leading-snug text-gray-400 ${rowBackground}`}>
                        {storeIndex === 0 ? product.brand ?? '' : ''}
                      </td>
                      <td title={product.name} className={`sticky left-[56px] z-10 w-48 min-w-48 whitespace-normal break-words border border-gray-200 px-1 py-1 font-medium leading-snug text-gray-700 ${rowBackground}`}>
                        {storeIndex === 0 ? product.name : ''}
                      </td>
                      <td className="sticky left-[248px] z-10 border border-gray-200 bg-gray-50 px-1 py-1 text-center text-[10px] font-medium text-gray-500">{store.name}</td>
                      <td className={`sticky left-[288px] z-10 border border-gray-200 bg-white px-0.5 py-1 text-center font-bold ${carryOver < 0 ? 'text-red-600' : 'text-gray-700'}`}>{carryOver}</td>
                      <td className={`sticky left-[324px] z-10 border border-gray-200 bg-orange-50 px-0.5 py-1 text-center font-bold ${incomingTotal === 0 ? 'text-gray-300' : 'text-orange-700'}`}>{incomingTotal === 0 ? '−' : incomingTotal}</td>
                      <td className={`sticky left-[360px] z-10 border border-gray-200 bg-blue-50 px-0.5 py-1 text-center font-bold ${usageTotal === 0 ? 'text-gray-300' : 'text-blue-700'}`}>{usageTotal === 0 ? '−' : usageTotal}</td>
                      <td className={`sticky left-[396px] z-10 border border-gray-200 bg-green-50 px-0.5 py-1 text-center font-bold ${retailTotal === 0 ? 'text-gray-300' : 'text-green-700'}`}>{retailTotal === 0 ? '−' : retailTotal}</td>
                      <td className={`sticky left-[432px] z-10 border border-gray-200 bg-amber-50 px-0.5 py-1 text-center font-bold ${personalTotal === 0 ? 'text-gray-300' : 'text-amber-700'}`}>{personalTotal === 0 ? '−' : personalTotal}</td>
                      <td className={`sticky left-[468px] z-10 border border-gray-200 bg-gray-100 px-0.5 py-1 text-center font-bold ${adjustmentTotal === 0 ? 'text-gray-300' : adjustmentTotal > 0 ? 'text-green-700' : 'text-red-600'}`}>{adjustmentTotal === 0 ? '−' : signedQuantity(adjustmentTotal)}</td>
                      {dates.map((date) => {
                        const cellMovements = movementCellMap.get(`${store.id}_${product.id}_${date}`) ?? []
                        return <td key={date} className="border border-gray-200 p-0 text-center"><MovementCell movements={cellMovements} /></td>
                      })}
                    </tr>
                  )
                })
              })}
            </tbody>
          </table>
          {products.length > 0 && !hasVisibleProducts && (
            <p className="py-10 text-center text-sm text-gray-400">このカテゴリの取扱商品はありません</p>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2 px-4 pb-5 pt-3 text-[10px] text-gray-500">
        {MOVEMENT_ORDER.map((type) => {
          const meta = MOVEMENT_META[type]
          return <span key={type} className={`rounded px-1.5 py-0.5 ${meta.className}`}>{type === 'usage' ? '数字のみ' : meta.short} = {meta.label}</span>
        })}
        <span className="w-full text-gray-400">入出庫の追加は「入出庫」画面から行います。</span>
      </div>
    </section>
  )
}

function HqOverview({ stores, categories }: { stores: Store[]; categories: Category[] }) {
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [activeSessionIds, setActiveSessionIds] = useState<Set<string>>(new Set())
  const [assignments, setAssignments] = useState<StoreProductSummary[]>([])
  const [movements, setMovements] = useState<MovementSummary[]>([])
  // まだお渡ししていない先行予約の数（店舗ID_商品ID → 数）。在庫の横に（予約 〇）で出す
  const [presaleOpen, setPresaleOpen] = useState<Map<string, number>>(new Map())
  const [selectedView, setSelectedView] = useState<string>('retail')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [editRequiredKey, setEditRequiredKey] = useState('')
  const [editRequiredValue, setEditRequiredValue] = useState('')

  const todayText = new Date().toLocaleDateString('sv-SE')

  const loadOverview = useCallback(async () => {
    if (stores.length === 0) return
    setLoading(true)
    const [sessionResult, assignmentResult, usageResult] = await Promise.all([
      supabase.from('inventory_sessions')
        .select('id, store_id, entry_date, status, completed_at')
        .eq('entry_date', todayText),
      fetchAll((start, end) => supabase.from('store_products')
        .select('store_id, product_id, opening_stock, required_qty, sort_order, products!inner(id, category_id, brand, name, dealer, manufacturer, usage_only)')
        .eq('is_active', true)
        .eq('products.is_active', true)
        .order('store_id').order('product_id')
        .range(start, end)),
      fetchAll((start, end) => supabase.from('inventory_movements')
        .select('store_id, product_id, quantity, occurred_on, movement_type')
        .order('id')
        .range(start, end)),
    ])

    const sessionRows = (sessionResult.data ?? []) as SessionSummary[]
    setSessions(sessionRows)
    const sessionIds = sessionRows.map((session) => session.id)
    if (sessionIds.length > 0) {
      const [itemResult, confirmationResult] = await Promise.all([
        supabase.from('inventory_session_items').select('session_id').in('session_id', sessionIds),
        supabase.from('inventory_session_categories').select('session_id').in('session_id', sessionIds),
      ])
      setActiveSessionIds(new Set([
        ...(itemResult.data ?? []).map((item) => item.session_id),
        ...(confirmationResult.data ?? []).map((item) => item.session_id),
      ]))
    } else {
      setActiveSessionIds(new Set())
    }
    const rows = (assignmentResult.data ?? []).flatMap((row) => {
      const product = Array.isArray(row.products) ? row.products[0] : row.products
      return product ? [{
        store_id: row.store_id,
        product_id: row.product_id,
        opening_stock: row.opening_stock,
        required_qty: row.required_qty,
        sort_order: row.sort_order,
        product,
      } as StoreProductSummary] : []
    })
    setAssignments(rows)
    setMovements((usageResult.data ?? []) as MovementSummary[])
    const presale = await loadPresaleHeld(stores, new Map(rows.map((row) => [row.product_id, row.product.dealer])))
    setPresaleOpen(presale.open)
    setLoading(false)
  }, [stores, todayText])

  useEffect(() => { void loadOverview() }, [loadOverview])

  const movementMap = useMemo(() => {
    const map = new Map<string, number>()
    movements.forEach((item) => {
      const key = `${item.store_id}_${item.product_id}`
      map.set(key, (map.get(key) ?? 0) + item.quantity)
    })
    return map
  }, [movements])

  // 発注しない商品用：今月の使用・販売で減った数
  const monthlyUsageMap = useMemo(() => {
    const monthStart = `${todayText.slice(0, 7)}-01`
    const map = new Map<string, number>()
    movements.forEach((item) => {
      if (item.occurred_on < monthStart || !['usage', 'retail_sale', 'personal_sale'].includes(item.movement_type)) return
      const key = `${item.store_id}_${item.product_id}`
      map.set(key, (map.get(key) ?? 0) - item.quantity)
    })
    return map
  }, [movements, todayText])

  const currentStock = useCallback((row: StoreProductSummary) => (
    row.opening_stock + (movementMap.get(`${row.store_id}_${row.product_id}`) ?? 0)
  ), [movementMap])

  async function saveStoreRequired(row: StoreProductSummary) {
    const quantity = Math.max(0, parseInt(editRequiredValue) || 0)
    const { error } = await supabase.from('store_products')
      .update({ required_qty: quantity, updated_at: new Date().toISOString() })
      .eq('store_id', row.store_id).eq('product_id', row.product_id)
    if (!error) {
      setAssignments((previous) => previous.map((item) => (
        item.store_id === row.store_id && item.product_id === row.product_id
          ? { ...item, required_qty: quantity }
          : item
      )))
    }
    setEditRequiredKey('')
  }

  const normalizedSearch = normalizeSearch(search)
  const retailCategoryIds = useMemo(() => new Set(
    categories.filter((category) => /店販|オージュア|aujua/i.test(category.name)).map((category) => category.id)
  ), [categories])
  const categoryNameMap = useMemo(() => new Map(categories.map((category) => [category.id, category.name])), [categories])
  const sharedCategoryId = useMemo(() => (
    categories.find((category) => category.name === SHARED_CATEGORY_NAME)?.id ?? null
  ), [categories])
  const isSharedRow = useCallback((row: StoreProductSummary) => (
    sharedCategoryId !== null && row.product.category_id === sharedCategoryId
  ), [sharedCategoryId])
  const selectedStoreId = selectedView === 'retail' || selectedView === 'shared' ? null : Number(selectedView)
  const storeRowsAll = useMemo(() => {
    if (selectedStoreId === null) return []
    const filtered = assignments
      .filter((row) => row.store_id === selectedStoreId)
      .filter((row) => !isSharedRow(row))
      .filter((row) => !normalizedSearch || normalizeSearch(`${supplierName(row)}${row.product.manufacturer ?? ''}${row.product.brand ?? ''}${row.product.name}`).includes(normalizedSearch))
    return sortBySheetGroups(
      filtered,
      (row) => supplierName(row),
      (row) => row.product.category_id,
      (row) => row.sort_order,
    )
  }, [assignments, isSharedRow, normalizedSearch, selectedStoreId])
  const storeRows = useMemo(() => storeRowsAll.filter((row) => !row.product.usage_only), [storeRowsAll])
  const usageOnlyRows = useMemo(() => storeRowsAll.filter((row) => row.product.usage_only), [storeRowsAll])

  const retailRows = useMemo(() => {
    const grouped = new Map<number, { product: StoreProductSummary['product']; rows: StoreProductSummary[] }>()
    assignments.filter((row) => retailCategoryIds.has(row.product.category_id) && !isSharedRow(row)).forEach((row) => {
      const current = grouped.get(row.product_id) ?? { product: row.product, rows: [] }
      current.rows.push(row)
      grouped.set(row.product_id, current)
    })
    const filtered = Array.from(grouped.values())
      .filter((item) => !normalizedSearch || normalizeSearch(`${item.rows.map((row) => supplierName(row)).join('')}${item.product.manufacturer ?? ''}${item.product.brand ?? ''}${item.product.name}`).includes(normalizedSearch))
    // 並び順は店舗ごとに番号が違うので、混ぜると順番がばらばらになる。
    // 先頭の店舗（LABO）にある商品はその店舗の並び、LABOにない商品は次の店舗の並びを使う
    const storeIndex = new Map(stores.map((store, index) => [store.id, index]))
    const baseRow = (item: { rows: StoreProductSummary[] }) => [...item.rows]
      .sort((a, b) => (storeIndex.get(a.store_id) ?? 99) - (storeIndex.get(b.store_id) ?? 99))[0]
    return sortBySheetGroups(
      filtered,
      (item) => supplierName(baseRow(item)),
      (item) => item.product.category_id,
      (item) => (storeIndex.get(baseRow(item).store_id) ?? 99) * 1_000_000 + baseRow(item).sort_order,
    )
  }, [assignments, isSharedRow, normalizedSearch, retailCategoryIds, stores])

  const sharedRows = useMemo(() => {
    if (sharedCategoryId === null) return []
    const grouped = new Map<number, { product: StoreProductSummary['product']; rows: StoreProductSummary[] }>()
    assignments.filter((row) => row.product.category_id === sharedCategoryId).forEach((row) => {
      const current = grouped.get(row.product_id) ?? { product: row.product, rows: [] }
      current.rows.push(row)
      grouped.set(row.product_id, current)
    })
    return Array.from(grouped.values())
      .filter((item) => !normalizedSearch || normalizeSearch(`${item.product.manufacturer ?? ''}${item.product.brand ?? ''}${item.product.name}`).includes(normalizedSearch))
      .sort((a, b) => (
        Math.min(...a.rows.map((row) => row.sort_order)) - Math.min(...b.rows.map((row) => row.sort_order))
        || a.product.id - b.product.id
      ))
  }, [assignments, normalizedSearch, sharedCategoryId])

  return (
    <section className="mx-3 mt-3 space-y-3">
      <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="font-bold text-gray-800">今日の入力状況</h2>
            <p className="text-xs text-gray-400">{todayText}</p>
          </div>
          <button onClick={() => void loadOverview()} className="rounded-lg bg-gray-100 px-3 py-1.5 text-xs text-gray-600">更新</button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {stores.map((store) => {
            const storeSessions = sessions.filter((session) => session.store_id === store.id)
            const completedSession = storeSessions.find((session) => session.status === 'completed')
            const draftSession = storeSessions.find((session) => session.status === 'draft' && activeSessionIds.has(session.id))
            const status = completedSession ? '完了' : draftSession ? '下書き' : '未入力'
            const style = completedSession
              ? 'border-green-200 bg-green-50 text-green-700'
              : draftSession
                ? 'border-amber-200 bg-amber-50 text-amber-700'
                : 'border-gray-200 bg-gray-50 text-gray-500'
            return (
              <Link key={store.id} href={`/${store.id}/input`} className={`rounded-xl border p-3 text-center ${style}`}>
                <div className="text-sm font-bold">{store.name}</div>
                <div className="mt-1 text-xs font-medium">{status}</div>
              </Link>
            )
          })}
        </div>
      </div>

      <div className="rounded-2xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 p-4">
          <h2 className="font-bold text-gray-800">店舗別在庫</h2>
          <p className="mt-0.5 text-xs text-gray-400">開始在庫に使用・入荷・店舗移動を反映して表示</p>
          <div className="mt-3 flex gap-1 overflow-x-auto pb-1">
            <button onClick={() => setSelectedView('retail')}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium ${selectedView === 'retail' ? 'bg-blue-500 text-white' : 'bg-gray-100 text-gray-600'}`}>
              全店 店販・Aujua
            </button>
            {sharedCategoryId !== null && (
              <button onClick={() => setSelectedView('shared')}
                className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium ${selectedView === 'shared' ? 'bg-blue-500 text-white' : 'bg-gray-100 text-gray-600'}`}>
                全店在庫
              </button>
            )}
            {stores.map((store) => (
              <button key={store.id} onClick={() => setSelectedView(String(store.id))}
                className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium ${selectedView === String(store.id) ? 'bg-blue-500 text-white' : 'bg-gray-100 text-gray-600'}`}>
                {store.name}
              </button>
            ))}
          </div>
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
            placeholder="商品名・ブランドで検索"
            className="mt-2 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-base outline-none focus:border-blue-400" />
        </div>

        {loading ? (
          <p className="py-10 text-center text-sm text-gray-400">読み込み中...</p>
        ) : selectedView === 'retail' ? (
          <div className="max-h-[460px] overflow-auto">
            <table className="w-max text-xs">
              <thead className="sticky top-0 z-20 bg-gray-50 text-gray-500">
                <tr>
                  <th className="w-[320px] px-3 py-2 text-left">商品</th>
                  {stores.map((store) => <th key={store.id} className="w-16 px-2 py-2 text-center">{store.name}</th>)}
                  <th className="w-16 px-3 py-2 text-center">全店計</th>
                </tr>
              </thead>
              <tbody>
                {retailRows.flatMap((item, index) => {
                  const stockByStore = new Map(item.rows.map((row) => [row.store_id, currentStock(row)]))
                  const total = Array.from(stockByStore.values()).reduce((sum, value) => sum + value, 0)
                  const currentSupplier = supplierName([...item.rows].sort((a, b) => a.sort_order - b.sort_order)[0])
                  const previousItem = retailRows[index - 1]
                  const previousSupplier = previousItem ? supplierName([...previousItem.rows].sort((a, b) => a.sort_order - b.sort_order)[0]) : null
                  const isNewSupplier = currentSupplier !== previousSupplier
                  const isNewCategory = isNewSupplier || item.product.category_id !== previousItem?.product.category_id
                  const rows: React.ReactNode[] = []
                  if (isNewSupplier) {
                    rows.push(
                      <tr key={`${item.product.id}_supplier`}>
                        {/* 発注先の見出しはスクロール中も上に残す。top-8 = ヘッダー行の高さ */}
                        <td colSpan={stores.length + 2} className="sticky top-8 z-10 bg-slate-100 px-3 py-2 text-sm font-bold text-slate-700">{currentSupplier}</td>
                      </tr>
                    )
                  }
                  if (isNewCategory) {
                    rows.push(
                      <tr key={`${item.product.id}_category`} className="bg-slate-50">
                        <td colSpan={stores.length + 2} className="px-3 py-1.5 text-xs font-bold text-slate-500">{categoryNameMap.get(item.product.category_id) ?? 'カテゴリ未設定'}</td>
                      </tr>
                    )
                  }
                  rows.push(
                    <tr key={item.product.id} className="border-t border-gray-100">
                      <td className="w-[320px] max-w-[320px] px-3 py-2">
                        <div className="text-[10px] text-gray-400">{item.product.brand}</div>
                        <div className="break-words font-medium text-gray-700">{item.product.name}</div>
                      </td>
                      {stores.map((store) => {
                        const storeStock = stockByStore.get(store.id)
                        return (
                          <td key={store.id} className={`px-2 py-2 text-center font-medium ${storeStock !== undefined && storeStock < 0 ? 'text-red-600' : 'text-gray-700'}`}>
                            {storeStock ?? '−'}
                            {(presaleOpen.get(`${store.id}_${item.product.id}`) ?? 0) > 0 && <div className="whitespace-nowrap text-[10px] font-normal text-pink-600">（予約 {presaleOpen.get(`${store.id}_${item.product.id}`)}）</div>}
                          </td>
                        )
                      })}
                      <td className={`bg-blue-50 px-3 py-2 text-center font-bold ${total < 0 ? 'text-red-600' : 'text-blue-700'}`}>
                        {total}
                        {(() => { const openTotal = stores.reduce((sum, store) => sum + (presaleOpen.get(`${store.id}_${item.product.id}`) ?? 0), 0); return openTotal > 0 && <div className="whitespace-nowrap text-[10px] font-normal text-pink-600">（予約 {openTotal}）</div> })()}
                      </td>
                    </tr>
                  )
                  return rows
                })}
              </tbody>
            </table>
            {retailRows.length === 0 && <p className="py-10 text-center text-sm text-gray-400">該当商品がありません</p>}
          </div>
        ) : selectedView === 'shared' ? (
          <div className="max-h-[460px] overflow-auto">
            <table className="w-max text-xs">
              <thead className="sticky top-0 z-20 bg-gray-50 text-gray-500">
                <tr>
                  <th className="w-[320px] px-3 py-2 text-left">商品</th>
                  {stores.map((store) => <th key={store.id} className="w-16 px-2 py-2 text-center">{store.name}</th>)}
                  <th className="w-16 px-3 py-2 text-center">全店計</th>
                </tr>
              </thead>
              <tbody>
                {sharedRows.map((item) => {
                  // 繰越はLABO、入荷はeluの行に入っているため、店舗別は増減込みの値・合計が全店の実在庫
                  const stockByStore = new Map(item.rows.map((row) => [row.store_id, currentStock(row)]))
                  const total = Array.from(stockByStore.values()).reduce((sum, value) => sum + value, 0)
                  return (
                    <tr key={item.product.id} className="border-t border-gray-100">
                      <td className="w-[320px] max-w-[320px] px-3 py-2">
                        <div className="text-[10px] text-gray-400">{item.product.manufacturer}</div>
                        <div className="break-words font-medium text-gray-700">{item.product.name}</div>
                      </td>
                      {stores.map((store) => {
                        const storeStock = stockByStore.get(store.id)
                        return (
                          <td key={store.id} className={`px-2 py-2 text-center font-medium ${storeStock !== undefined && storeStock < 0 ? 'text-red-600' : 'text-gray-700'}`}>
                            {storeStock ?? '−'}
                            {(presaleOpen.get(`${store.id}_${item.product.id}`) ?? 0) > 0 && <div className="whitespace-nowrap text-[10px] font-normal text-pink-600">（予約 {presaleOpen.get(`${store.id}_${item.product.id}`)}）</div>}
                          </td>
                        )
                      })}
                      <td className={`bg-blue-50 px-3 py-2 text-center font-bold ${total < 0 ? 'text-red-600' : 'text-blue-700'}`}>
                        {total}
                        {(() => { const openTotal = stores.reduce((sum, store) => sum + (presaleOpen.get(`${store.id}_${item.product.id}`) ?? 0), 0); return openTotal > 0 && <div className="whitespace-nowrap text-[10px] font-normal text-pink-600">（予約 {openTotal}）</div> })()}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {sharedRows.length === 0 && <p className="py-10 text-center text-sm text-gray-400">該当商品がありません</p>}
          </div>
        ) : (
          <div className="max-h-[460px] overflow-auto">
            <table className="w-max text-xs">
              <thead className="sticky top-0 z-20 bg-gray-50 text-gray-500">
                <tr><th className="w-[320px] px-3 py-2 text-left">商品</th><th className="w-16 px-2 py-2 text-center">現在庫</th><th className="w-16 px-2 py-2 text-center">必要数</th><th className="w-16 px-3 py-2 text-center">不足</th></tr>
              </thead>
              <tbody>
                {storeRows.flatMap((row, index) => {
                  const stock = currentStock(row)
                  // 先行予約でまだお渡ししていない予約の分は通常販売に使えないので、不足は予約を除いた在庫で計算する（発注の画面と同じ）
                  const held = presaleOpen.get(`${row.store_id}_${row.product_id}`) ?? 0
                  const shortage = Math.max(0, row.required_qty - (stock - held))
                  const editKey = `${row.store_id}_${row.product_id}`
                  const currentSupplier = supplierName(row)
                  const previousRow = storeRows[index - 1]
                  const previousSupplier = previousRow ? supplierName(previousRow) : null
                  const isNewSupplier = currentSupplier !== previousSupplier
                  const isNewCategory = isNewSupplier || row.product.category_id !== previousRow?.product.category_id
                  const rows: React.ReactNode[] = []
                  if (isNewSupplier) {
                    rows.push(
                      <tr key={`${editKey}_supplier`}>
                        {/* 発注先の見出しはスクロール中も上に残す。top-8 = ヘッダー行の高さ */}
                        <td colSpan={4} className="sticky top-8 z-10 bg-slate-100 px-3 py-2 text-sm font-bold text-slate-700">{currentSupplier}</td>
                      </tr>
                    )
                  }
                  if (isNewCategory) {
                    rows.push(
                      <tr key={`${editKey}_category`} className="bg-slate-50">
                        <td colSpan={4} className="px-3 py-1.5 text-xs font-bold text-slate-500">{categoryNameMap.get(row.product.category_id) ?? 'カテゴリ未設定'}</td>
                      </tr>
                    )
                  }
                  rows.push(
                    <tr key={editKey} className="border-t border-gray-100">
                      <td className="w-[320px] max-w-[320px] px-3 py-2"><div className="text-[10px] text-gray-400">{row.product.brand}</div><div className="break-words font-medium text-gray-700">{row.product.name}</div></td>
                      <td className={`px-2 py-2 text-center font-bold ${stock < 0 || stock - held < row.required_qty ? 'text-red-600' : 'text-gray-700'}`}>
                        {stock}
                        {(presaleOpen.get(`${row.store_id}_${row.product_id}`) ?? 0) > 0 && <div className="whitespace-nowrap text-[10px] font-normal text-pink-600">（予約 {presaleOpen.get(`${row.store_id}_${row.product_id}`)}）</div>}
                      </td>
                      <td className="px-2 py-2 text-center">
                        {editRequiredKey === editKey ? (
                          <input type="number" min="0" value={editRequiredValue} onChange={(event) => setEditRequiredValue(event.target.value)}
                            onBlur={() => void saveStoreRequired(row)} onKeyDown={(event) => event.key === 'Enter' && void saveStoreRequired(row)}
                            className="w-14 rounded border border-blue-300 px-1 py-1 text-center text-base outline-none" autoFocus />
                        ) : (
                          <button onClick={() => { setEditRequiredKey(editKey); setEditRequiredValue(String(row.required_qty)) }}
                            className="rounded bg-purple-50 px-3 py-1 font-bold text-purple-700">{row.required_qty}</button>
                        )}
                      </td>
                      <td className={`px-3 py-2 text-center font-bold ${shortage > 0 ? 'text-orange-600' : 'text-gray-300'}`}>{shortage > 0 ? shortage : '−'}</td>
                    </tr>
                  )
                  return rows
                })}
                {usageOnlyRows.length > 0 && (
                  <tr>
                    <td colSpan={4} className="sticky top-8 z-10 bg-slate-600 px-3 py-2 text-sm font-bold text-white">発注しない商品（今月の使用数）</td>
                  </tr>
                )}
                {usageOnlyRows.map((row) => {
                  const used = monthlyUsageMap.get(`${row.store_id}_${row.product_id}`) ?? 0
                  return (
                    <tr key={`${row.store_id}_${row.product_id}_usage`} className="border-t border-gray-100">
                      <td className="w-[320px] max-w-[320px] px-3 py-2"><div className="text-[10px] text-gray-400">{supplierName(row)}・{row.product.brand}</div><div className="break-words font-medium text-gray-700">{row.product.name}</div></td>
                      <td colSpan={3} className="px-3 py-2 text-left text-sm">
                        <span className="text-[10px] text-gray-400">今月使用 </span>
                        <span className={`font-bold ${used > 0 ? 'text-slate-700' : 'text-gray-300'}`}>{used}</span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {storeRows.length === 0 && usageOnlyRows.length === 0 && <p className="py-10 text-center text-sm text-gray-400">該当商品がありません</p>}
          </div>
        )}
      </div>
    </section>
  )
}

export default function AdminPage() {
  const router = useRouter()
  const now = new Date()
  const [authorized, setAuthorized] = useState(false)
  const [stores, setStores] = useState<Store[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [logs, setLogs] = useState<UsageLog[]>([])
  const [receipts, setReceipts] = useState<Receipt[]>([])
  const [balances, setBalances] = useState<Balance[]>([])
  const [selectedCat, setSelectedCat] = useState<number | null>(null)
  const [year, setYear] = useState(now.getFullYear())
  const [month, setMonth] = useState(now.getMonth() + 1)
  const [closing, setClosing] = useState(false)
  const [closeDone, setCloseDone] = useState(false)
  const [editCell, setEditCell] = useState<string | null>(null)
  const [editVal, setEditVal] = useState('')
  // 先行予約の企画が動いている間（お試し企画は除く）は、先行予約ボタンを目立つ位置に出す
  // 受付期間が終わっても、お渡しが続くので企画を終える（受付終了にする）まで出す
  const [presaleOpen, setPresaleOpen] = useState(false)
  const [presaleLabel, setPresaleLabel] = useState('受付中')
  useEffect(() => {
    if (!authorized) return
    void supabase.from('presale_campaigns').select('reception_start, reception_end, is_test').eq('is_active', true).then(({ data }) => {
      const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
      const running = (data ?? []).filter((campaign) => !campaign.is_test && (!campaign.reception_start || campaign.reception_start <= today))
      setPresaleOpen(running.length > 0)
      setPresaleLabel(running.some((campaign) => !campaign.reception_end || campaign.reception_end >= today) ? '受付中' : 'お渡し中')
    })
  }, [authorized])

  useEffect(() => {
    void authorize()
  }, [])

  async function authorize() {
    const profile = await getCurrentProfile()
    if (!profile) {
      router.replace('/')
      return
    }
    if (profile.role !== 'hq') {
      router.replace(`/${profile.store_id}/input`)
      return
    }
    setAuthorized(true)
  }

  useEffect(() => {
    if (!authorized) return
    Promise.all([
      supabase.from('stores').select('*').order('sort_order'),
      supabase.from('categories').select('*').order('sort_order'),
    ]).then(([s, c]) => {
      if (s.data) setStores(s.data)
      if (c.data) { setCategories(c.data); setSelectedCat(c.data[0]?.id ?? null) }
    })
  }, [authorized])

  useEffect(() => {
    if (!selectedCat || !authorized) return
    supabase.from('products').select('*').eq('category_id', selectedCat).is('presale_campaign_id', null).order('sort_order')
      .then(({ data }) => { if (data) setProducts(data) })
  }, [selectedCat, authorized])

  const loadData = useCallback(() => {
    if (!selectedCat || products.length === 0) return
    const pids = products.map(p => p.id)
    const from = toDate(year, month, 1)
    const to = toDate(year, month, getDays(year, month).length)
    const ym = toYM(year, month)
    Promise.all([
      supabase.from('usage_logs').select('id, store_id, product_id, date, quantity, type')
        .in('product_id', pids).gte('date', from).lte('date', to),
      supabase.from('stock_receipts').select('id, product_id, date, quantity')
        .in('product_id', pids).gte('date', from).lte('date', to),
      supabase.from('monthly_balance').select('product_id, year_month, carry_over')
        .in('product_id', pids).eq('year_month', ym),
    ]).then(([l, r, b]) => {
      if (l.data) setLogs(l.data)
      if (r.data) setReceipts(r.data)
      if (b.data) setBalances(b.data)
    })
  }, [selectedCat, products, year, month])

  useEffect(() => { loadData() }, [loadData])

  const days = useMemo(() => getDays(year, month), [year, month])

  // ログをマップ化
  const logMap = useMemo(() => {
    const m = new Map<string, UsageLog>()
    logs.forEach(l => m.set(`${l.store_id}_${l.product_id}_${l.date}`, l))
    return m
  }, [logs])
  const receiptMap = useMemo(() => {
    const m = new Map<string, Receipt>()
    receipts.forEach(r => m.set(`${r.product_id}_${r.date}`, r))
    return m
  }, [receipts])
  const balanceMap = useMemo(() => {
    const m = new Map<number, number>()
    balances.forEach(b => m.set(b.product_id, b.carry_over))
    return m
  }, [balances])

  // 入庫セルの編集
  async function handleReceiptEdit(productId: number, day: number) {
    const date = toDate(year, month, day)
    const key = `receipt_${productId}_${date}`
    const current = receiptMap.get(`${productId}_${date}`)
    setEditCell(key)
    setEditVal(String(current?.quantity ?? 0))
  }
  async function saveReceipt(productId: number, day: number) {
    const date = toDate(year, month, day)
    const qty = parseInt(editVal) || 0
    await supabase.from('stock_receipts').upsert(
      { product_id: productId, date, quantity: qty, updated_at: new Date().toISOString() },
      { onConflict: 'product_id,date' }
    )
    setEditCell(null)
    loadData()
  }

  // 使用ログの種類変更
  async function cycleType(log: UsageLog) {
    const nextType = TYPE_CYCLE[log.type] || '業務'
    await supabase.from('usage_logs').update({ type: nextType }).eq('id', log.id)
    setLogs(prev => prev.map(l => l.id === log.id ? { ...l, type: nextType } : l))
  }

  // 月締め処理
  async function handleClose() {
    if (!confirm(`${year}年${month}月を締めますか？\n翌月の繰越在庫が計算されます。`)) return
    setClosing(true)
    const ym = toYM(year, month)
    const nextYM = month === 12 ? `${year+1}-01` : `${year}-${String(month+1).padStart(2,'0')}`

    for (const p of products) {
      const carryOver = balanceMap.get(p.id) ?? 0
      const totalIn = receipts.filter(r => r.product_id === p.id).reduce((s, r) => s + r.quantity, 0)
      const totalOut = logs.filter(l => l.product_id === p.id).reduce((s, l) => s + l.quantity, 0)
      const nextCarry = carryOver + totalIn - totalOut
      await supabase.from('monthly_balance').upsert(
        { product_id: p.id, year_month: nextYM, carry_over: nextCarry },
        { onConflict: 'product_id,year_month' }
      )
    }
    setClosing(false)
    setCloseDone(true)
    setTimeout(() => setCloseDone(false), 3000)
  }

  function prevMonth() { if (month === 1) { setYear(y=>y-1); setMonth(12) } else setMonth(m=>m-1) }
  function nextMonth() { if (month === 12) { setYear(y=>y+1); setMonth(1) } else setMonth(m=>m+1) }

  const ym = toYM(year, month)

  if (!authorized) {
    return <div className="flex min-h-[100dvh] items-center justify-center text-gray-400">権限を確認しています...</div>
  }

  return (
    <div className="min-h-[100dvh] bg-gray-50">
      {/* ヘッダー：よく使うものほど左に大きく、たまに使うものは右に小さく */}
      <div className="bg-white border-b-2 border-gray-200 sticky top-0 z-20 shadow-sm">
        <div className="px-5 py-3 flex items-center gap-x-5 gap-y-2 flex-wrap">
          <div className="flex items-baseline gap-3 shrink-0">
            <h1 className="text-xl font-bold text-gray-900">管理</h1>
            <Link href="/" className="text-sm font-medium text-blue-600 hover:underline">← 入力</Link>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <div className="flex overflow-hidden rounded-xl shadow-sm">
              <Link href="/admin/operations" className="bg-blue-600 px-6 py-3 text-base font-bold text-white hover:bg-blue-700">入出庫</Link>
              <Link href="/admin/orders" className="border-l border-blue-400 bg-blue-600 px-6 py-3 text-base font-bold text-white hover:bg-blue-700">発注リスト</Link>
            </div>
            <Link href="/admin/products" className="rounded-xl border-2 border-gray-800 bg-white px-6 py-2.5 text-base font-bold text-gray-900 hover:bg-gray-50">商品管理</Link>
            <Link href="/admin/staff-purchases" className="rounded-xl border-2 border-gray-300 bg-white px-4 py-2 text-sm font-bold text-gray-700 hover:bg-gray-50">スタッフ購入</Link>
            {presaleOpen && (
              <Link href="/admin/presale" className="rounded-xl border-2 border-pink-300 bg-pink-50 px-4 py-2 text-sm font-bold text-pink-700 hover:bg-pink-100">先行予約（{presaleLabel}）</Link>
            )}
          </div>
          <div className="ml-auto flex items-center gap-4 text-sm font-medium text-gray-600 shrink-0">
            <Link href="/admin/monthly" className="hover:text-gray-900 hover:underline">月別まとめ</Link>
            <Link href="/admin/report" className="hover:text-gray-900 hover:underline">月次レポート</Link>
            {!presaleOpen && <Link href="/admin/presale" className="hover:text-gray-900 hover:underline">先行予約</Link>}
            <span className="h-5 w-px bg-gray-300" aria-hidden="true" />
            <Link href="/admin/closing" className="rounded-lg border border-gray-400 px-3 py-1.5 font-bold text-gray-800 hover:bg-gray-50">🔒 月締め</Link>
          </div>
        </div>
      </div>

      <HqOverview stores={stores} categories={categories} />

      <InventoryHistoryTable
        stores={stores}
        products={products}
        year={year}
        month={month}
        categories={categories}
        selectedCat={selectedCat}
        onSelectCat={setSelectedCat}
        onPrevMonth={prevMonth}
        onNextMonth={nextMonth}
      />

      {/* テーブル */}
      <div className="hidden">
        <h2 className="font-bold text-gray-800">月別使用履歴</h2>
        <p className="text-xs text-gray-400">商品ごとの入庫・店舗使用数を日別に確認</p>
      </div>
      <div className="hidden">
        <table className="text-xs border-collapse" style={{ tableLayout: 'fixed', width: 'max-content' }}>
          <thead>
            <tr className="bg-gray-100">
              <th className="sticky left-0 bg-gray-100 z-10 border border-gray-200 px-1 py-1.5 text-left w-14 min-w-[56px]">ブランド</th>
              <th className="sticky left-14 bg-gray-100 z-10 border border-gray-200 px-1 py-1.5 text-left w-28 min-w-[112px]">品名</th>
              <th className="border border-gray-200 px-1 py-1.5 text-center w-10 min-w-[40px] bg-yellow-50 text-gray-600">繰越</th>
              <th className="border border-gray-200 px-1 py-1.5 text-center w-10 min-w-[40px] bg-purple-50 text-purple-600">必要</th>
              <th className="border border-gray-200 px-1 py-1.5 text-center w-8 min-w-[32px] text-gray-400 text-[10px]">行</th>
              {days.map(d => {
                const w = dow(year, month, d)
                return (
                  <th key={d} className={`border border-gray-200 px-0 py-1 text-center w-8 min-w-[32px] ${w==='日'?'text-red-500 bg-red-50':w==='土'?'text-blue-500 bg-blue-50':'text-gray-500'}`}>
                    <div>{d}</div>
                    <div className="text-[9px]">{w}</div>
                  </th>
                )
              })}
              <th className="border border-gray-200 px-1 py-1.5 text-center w-10 min-w-[40px] bg-yellow-50 font-bold text-gray-600">計</th>
            </tr>
          </thead>
          <tbody>
            {products.map((p, pi) => {
              const carryOver = balanceMap.get(p.id) ?? 0
              const totalIn = receipts.filter(r => r.product_id === p.id).reduce((s,r)=>s+r.quantity,0)
              const rowBg = pi % 2 === 0 ? 'bg-white' : 'bg-gray-50'

              return stores.reduce<React.ReactNode[]>((rows, store, si) => {
                const isFirstRow = si === 0
                const isLastRow = si === stores.length - 1

                // 入庫行（最初の店舗の前）
                if (isFirstRow) {
                  rows.push(
                    <tr key={`${p.id}_receipt`} className={rowBg}>
                      <td className={`sticky left-0 z-10 border border-gray-200 px-1 py-1 text-[10px] text-gray-400 whitespace-nowrap ${rowBg}`}>
                        {pi === 0 || products[pi-1]?.brand !== p.brand ? p.brand ?? '' : ''}
                      </td>
                      <td className={`sticky left-14 z-10 border border-gray-200 px-1 py-1 text-gray-700 font-medium whitespace-nowrap overflow-hidden text-ellipsis max-w-[112px] ${rowBg}`}>
                        {p.name}
                      </td>
                      <td className="border border-gray-200 px-1 py-1 text-center bg-yellow-50 font-medium text-gray-700">
                        {carryOver > 0 ? carryOver : ''}
                      </td>
                      <td className="border border-gray-200 text-center p-0 bg-purple-50">
                        <span className="text-[9px] text-purple-500">店舗別</span>
                      </td>
                      <td className="border border-gray-200 px-1 py-1 text-center bg-gray-100 text-[10px] text-gray-400">入庫</td>
                      {days.map(d => {
                        const date = toDate(year, month, d)
                        const rec = receiptMap.get(`${p.id}_${date}`)
                        const cellKey = `receipt_${p.id}_${date}`
                        return (
                          <td key={d} className="border border-gray-200 text-center p-0">
                            {editCell === cellKey ? (
                              <input
                                type="number"
                                value={editVal}
                                onChange={e => setEditVal(e.target.value)}
                                onBlur={() => saveReceipt(p.id, d)}
                                onKeyDown={e => e.key === 'Enter' && saveReceipt(p.id, d)}
                                className="w-full text-center text-base py-1 outline-none bg-green-50"
                                autoFocus
                              />
                            ) : (
                              <button
                                disabled
                                title="店舗別の入荷入力画面へ切り替え中です"
                                className={`w-full h-full py-1 px-0 text-center ${rec && rec.quantity > 0 ? 'bg-green-100 text-green-700 font-bold' : 'text-gray-200'}`}
                              >
                                {rec && rec.quantity > 0 ? rec.quantity : ''}
                              </button>
                            )}
                          </td>
                        )
                      })}
                      <td className="border border-gray-200 px-1 py-1 text-center bg-yellow-50 font-bold text-green-700">
                        {totalIn > 0 ? totalIn : ''}
                      </td>
                    </tr>
                  )
                }

                // 店舗の出庫行
                const storeTotal = logs.filter(l => l.store_id === store.id && l.product_id === p.id).reduce((s,l)=>s+l.quantity, 0)
                rows.push(
                  <tr key={`${p.id}_${store.id}`} className={rowBg}>
                    <td className={`sticky left-0 z-10 border border-gray-200 px-1 py-1 ${rowBg}`}></td>
                    <td className={`sticky left-14 z-10 border border-gray-200 px-1 py-1 ${rowBg}`}></td>
                    <td className="border border-gray-200 bg-yellow-50"></td>
                    <td className="border border-gray-200 bg-purple-50"></td>
                    <td className="border border-gray-200 px-1 py-1 text-center bg-gray-50 text-[10px] text-gray-500 whitespace-nowrap">{store.name}</td>
                    {days.map(d => {
                      const date = toDate(year, month, d)
                      const log = logMap.get(`${store.id}_${p.id}_${date}`)
                      if (!log || log.quantity === 0) {
                        return <td key={d} className="border border-gray-200 text-center py-1 text-gray-200"></td>
                      }
                      return (
                        <td key={d} className="border border-gray-200 text-center p-0">
                          <button
                            onClick={() => cycleType(log)}
                            className={`w-full py-1 font-bold text-xs cursor-pointer ${TYPE_COLOR[log.type] || TYPE_COLOR['業務']}`}
                            title={log.type}
                          >
                            {log.quantity}
                          </button>
                        </td>
                      )
                    })}
                    <td className={`border border-gray-200 px-1 py-1 text-center bg-yellow-50 font-bold ${storeTotal > 0 ? 'text-blue-700' : 'text-gray-200'}`}>
                      {storeTotal > 0 ? storeTotal : ''}
                    </td>
                  </tr>
                )

                // 小計行（最後の店舗の後）
                if (isLastRow) {
                  const dayTotals = days.map(d => {
                    const date = toDate(year, month, d)
                    return logs.filter(l => l.product_id === p.id && l.date === date).reduce((s,l)=>s+l.quantity, 0)
                  })
                  const grandTotal = dayTotals.reduce((s,v)=>s+v, 0)
                  rows.push(
                    <tr key={`${p.id}_subtotal`} className="bg-gray-100">
                      <td className={`sticky left-0 z-10 bg-gray-100 border border-gray-200 px-1 py-1`}></td>
                      <td className={`sticky left-14 z-10 bg-gray-100 border border-gray-200 px-1 py-1`}></td>
                      <td className="border border-gray-200 bg-yellow-100"></td>
                      <td className="border border-gray-200 bg-purple-50"></td>
                      <td className="border border-gray-200 px-1 py-1 text-center text-[10px] font-bold text-gray-500 bg-gray-200">合計</td>
                      {dayTotals.map((total, i) => (
                        <td key={i} className={`border border-gray-200 px-1 py-1 text-center font-bold ${total > 0 ? 'text-gray-700 bg-gray-200' : ''}`}>
                          {total > 0 ? total : ''}
                        </td>
                      ))}
                      <td className={`border border-gray-200 px-1 py-1 text-center bg-yellow-100 font-bold ${grandTotal > 0 ? 'text-blue-800' : 'text-gray-300'}`}>
                        {grandTotal > 0 ? grandTotal : ''}
                      </td>
                    </tr>
                  )
                }
                return rows
              }, [])
            })}
          </tbody>
        </table>
      </div>

      {/* 凡例 */}
      <div className="hidden">
        <span>入庫・月締めは店舗別の新画面へ切り替え中です</span>
        <span>数字タップで種類切替：<span className="text-blue-600">業務</span>→<span className="text-green-600">店販</span>→<span className="text-amber-600">個人</span></span>
      </div>
    </div>
  )
}

// ─── 発注リスト ───────────────────────────────────────
type OrderListProps = {
  products: (Product & { dealer: string | null })[]
  balances: Balance[]
  receipts: Receipt[]
  logs: UsageLog[]
  ym: string
}

function OrderList({ products, balances, receipts, logs, ym }: OrderListProps) {
  const [open, setOpen] = useState(true)

  // 現在庫 = 繰越 + 入庫合計 - 出庫合計
  const items = products.map(p => {
    const carryOver = balances.find(b => b.product_id === p.id)?.carry_over ?? 0
    const totalIn = receipts.filter(r => r.product_id === p.id).reduce((s, r) => s + r.quantity, 0)
    const totalOut = logs.filter(l => l.product_id === p.id).reduce((s, l) => s + l.quantity, 0)
    const currentStock = carryOver + totalIn - totalOut
    const orderQty = p.required_qty - currentStock
    return { ...p, currentStock, orderQty }
  }).filter(p => p.orderQty > 0 && p.required_qty > 0)

  // ディーラー別グループ化
  const grouped = items.reduce<Record<string, typeof items>>((acc, p) => {
    const dealer = p.dealer ?? 'その他'
    if (!acc[dealer]) acc[dealer] = []
    acc[dealer].push(p)
    return acc
  }, {})

  const dealerOrder = ['きくや', 'LINE', 'アクティム', '平尾さん', 'Aujua', 'oggi otto', 'マーキス', 'その他']
  const sortedDealers = [
    ...dealerOrder.filter(d => grouped[d]),
    ...Object.keys(grouped).filter(d => !dealerOrder.includes(d)),
  ]

  function copyText() {
    const lines: string[] = [`📋 発注リスト（${ym}）\n`]
    for (const dealer of sortedDealers) {
      lines.push(`【${dealer}】`)
      for (const p of grouped[dealer]) {
        lines.push(`  ${p.brand ? p.brand + ' ' : ''}${p.name}　× ${p.orderQty}`)
      }
      lines.push('')
    }
    navigator.clipboard.writeText(lines.join('\n'))
      .then(() => alert('コピーしました'))
  }

  if (items.length === 0) return (
    <div className="mx-4 my-4 p-4 rounded-xl bg-green-50 border border-green-200 text-sm text-green-700 text-center">
      ✅ 発注が必要な商品はありません
    </div>
  )

  return (
    <div className="mx-4 my-4 rounded-xl border border-orange-200 overflow-hidden">
      {/* ヘッダー */}
      <div
        className="flex items-center justify-between px-4 py-3 bg-orange-50 cursor-pointer"
        onClick={() => setOpen(o => !o)}
      >
        <div className="flex items-center gap-2">
          <span className="text-orange-600 font-bold text-sm">📋 発注リスト</span>
          <span className="bg-orange-500 text-white text-xs font-bold px-2 py-0.5 rounded-full">{items.length}件</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={e => { e.stopPropagation(); copyText() }}
            className="px-3 py-1 bg-orange-500 text-white text-xs rounded-lg font-medium hover:bg-orange-600"
          >
            コピー
          </button>
          <span className="text-gray-400 text-sm">{open ? '▲' : '▼'}</span>
        </div>
      </div>

      {/* リスト本体 */}
      {open && (
        <div className="bg-white divide-y divide-gray-100">
          {sortedDealers.map(dealer => (
            <div key={dealer} className="p-3">
              <div className="text-xs font-bold text-gray-500 mb-2 pb-1 border-b border-gray-100">
                【{dealer}】{grouped[dealer].length}点
              </div>
              <div className="space-y-1">
                {grouped[dealer].map(p => (
                  <div key={p.id} className="flex items-center justify-between text-sm">
                    <div>
                      {p.brand && <span className="text-xs text-gray-400 mr-1">{p.brand}</span>}
                      <span className="text-gray-700">{p.name}</span>
                    </div>
                    <div className="flex items-center gap-3 text-xs shrink-0 ml-2">
                      <span className="text-gray-400">在庫{p.currentStock}</span>
                      <span className="text-gray-400">必要{p.required_qty}</span>
                      <span className="font-bold text-orange-600 bg-orange-50 px-2 py-0.5 rounded">× {p.orderQty}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
