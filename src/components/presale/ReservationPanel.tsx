'use client'

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { fetchAll } from '@/lib/fetchAll'
import { yen } from '@/lib/tax'
import {
  discountLabel, looksLikeDevice, preparedState, priceOrder, regularPriceWithTax, todayInTokyo,
  type BulkTier, type PortalAccess, type PresaleCampaign, type PresaleItemWithProduct, type PresaleOrder, type Staff, type StaffGoal,
} from '@/lib/presale'

type Store = { id: number; name: string }
// prepared・prepared_product・prepared_qty：修正前に用意済みだった商品と数（同じ商品で数を増やしていなければ用意済みのまま）
type DraftLine = { product_id: string; quantity: string; discount_type: '' | 'percent' | 'yen'; discount_value: string; needs_order?: boolean; prepared?: boolean; prepared_product?: string; prepared_qty?: number }
type Draft = {
  id: string | null
  store_id: number | null
  reserved_on: string
  customer_name: string
  stylist_id: string
  staff_id: string
  note: string
  lines: DraftLine[]
}

function emptyDraft(storeId: number | null): Draft {
  return { id: null, store_id: storeId, reserved_on: todayInTokyo(), customer_name: '', stylist_id: '', staff_id: '', note: '', lines: [{ product_id: '', quantity: '1', discount_type: '', discount_value: '' }] }
}

function normalize(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, '')
}

type PortalData = {
  campaigns: PresaleCampaign[]
  items: PresaleItemWithProduct[]
  tiers: BulkTier[]
  staff: Staff[]
  goals: StaffGoal[]
  orders: PresaleOrder[]
  item_sort?: ItemSort[]
  other_staff?: (Staff & { store_name: string })[]
  help_orders?: HelpOrder[]
  checkpoints?: Checkpoint[]
  dealer_sort?: { dealer: string; sort_order: number }[]
}

// 発注済みの区切り（店舗ごと）。この時刻より後に登録された予約が次の発注リストに入る
export type Checkpoint = { id: string; campaign_id: number; store_id: number; note: string; created_at: string }

// この店舗のスタッフが、ヘルプ先の他店で取った予約（目標の実績に入れる）
type HelpOrder = Pick<PresaleOrder, 'id' | 'campaign_id' | 'store_id' | 'staff_id' | 'total_amount' | 'delivered_at' | 'cancelled_at'>

type ItemSort = { store_id: number; product_id: number; sort_order: number }

// 先行予約の入力・一覧・スタッフの目標と実績。
// 本部画面（access = null、全店）と店舗の予約ページ（合言葉＋暗証番号、自店だけ）で共用する
export default function ReservationPanel({ campaign, storeId, stores, access }: {
  campaign: PresaleCampaign
  storeId: number | null
  stores: Store[]
  access: PortalAccess
}) {
  const [items, setItems] = useState<PresaleItemWithProduct[]>([])
  const [tiers, setTiers] = useState<BulkTier[]>([])
  const [staff, setStaff] = useState<Staff[]>([])
  // 他店のスタッフ（ヘルプ）。店舗ページでは別に受け取る。本部画面では staff に全員入っている
  const [otherStaff, setOtherStaff] = useState<(Staff & { store_name?: string })[]>([])
  const [helpOrders, setHelpOrders] = useState<HelpOrder[]>([])
  const [showHelp, setShowHelp] = useState(false)
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([])
  // お渡しの確認画面（渡す数）
  const [deliverTarget, setDeliverTarget] = useState<{ order: PresaleOrder; quantities: Record<string, string> } | null>(null)
  const [goals, setGoals] = useState<StaffGoal[]>([])
  const [orders, setOrders] = useState<PresaleOrder[]>([])
  // 店舗ごとの商品の並び（本部が設定）。設定していない商品は後ろに名前順
  const [itemSort, setItemSort] = useState<ItemSort[]>([])
  // 店舗の在庫入力の並び（店舗ID_商品ID → 並び順）。並びを決めていない商品はこの順で出す
  const [inputOrder, setInputOrder] = useState<Map<string, number>>(new Map())
  const [draft, setDraft] = useState<Draft>(emptyDraft(storeId))
  const [filterStore, setFilterStore] = useState<number | 'all'>('all')
  const [search, setSearch] = useState('')
  // 予約の各行の商品検索（行番号ごと）
  const [lineSearch, setLineSearch] = useState<Record<number, string>>({})
  const [onlyOpen, setOnlyOpen] = useState(false)
  const [onlyUnprepared, setOnlyUnprepared] = useState(false)
  // 販売した（お勧めした）スタッフで絞り込む
  const [filterStaff, setFilterStaff] = useState<number | 'all'>('all')
  const [showItemTotals, setShowItemTotals] = useState(false)
  // 集計の表の発注先の順（店舗の予約ページの「商品ごとの予約数」で使う）
  const [dealerSort, setDealerSort] = useState<Map<string, number>>(new Map())
  // 一覧にない商品（臨時）の入力。line は入れる行（null は行を足して入れる）
  const [tempForm, setTempForm] = useState<{ line: number | null; name: string; price: string; device: boolean } | null>(null)
  const [tempSaving, setTempSaving] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    if (access) {
      const { data, error: loadError } = await supabase.rpc('presale_portal_data', { p_token: access.token, p_pin: access.pin })
      if (loadError) { setError(loadError.message); return }
      const portal = data as PortalData
      setItems(portal.items.filter((item) => item.campaign_id === campaign.id))
      setInputOrder(new Map(portal.items.filter((item) => item.input_order != null && storeId !== null).map((item) => [`${storeId}_${item.product_id}`, item.input_order as number])))
      setTiers(portal.tiers.filter((tier) => tier.campaign_id === campaign.id))
      setStaff(portal.staff)
      setOtherStaff(portal.other_staff ?? [])
      setHelpOrders((portal.help_orders ?? []).filter((order) => order.campaign_id === campaign.id))
      setCheckpoints((portal.checkpoints ?? []).filter((point) => point.campaign_id === campaign.id))
      setGoals(portal.goals.filter((goal) => goal.campaign_id === campaign.id))
      setOrders(portal.orders.filter((order) => order.campaign_id === campaign.id))
      setItemSort(portal.item_sort ?? [])
      setDealerSort(new Map((portal.dealer_sort ?? []).map((row) => [row.dealer, row.sort_order])))
      return
    }
    const [itemResult, tierResult, staffResult, goalResult, orderResult, lineResult, sortResult, checkpointResult, inputResult] = await Promise.all([
      supabase.from('presale_items').select('*, product:products!inner(brand, name, sale_price, category:categories(sort_order))').eq('campaign_id', campaign.id),
      supabase.from('presale_bulk_tiers').select('*').eq('campaign_id', campaign.id),
      supabase.from('staff').select('*').order('sort_order').order('id'),
      supabase.from('presale_staff_goals').select('*').eq('campaign_id', campaign.id),
      fetchAll((start, end) => supabase.from('presale_orders').select('*').eq('campaign_id', campaign.id).order('id').range(start, end)),
      fetchAll((start, end) => supabase.from('presale_order_lines').select('*, presale_orders!inner(campaign_id)')
        .eq('presale_orders.campaign_id', campaign.id).order('id').range(start, end)),
      supabase.from('presale_store_item_sort').select('store_id, product_id, sort_order'),
      supabase.from('presale_order_checkpoints').select('id, campaign_id, store_id, note, created_at').eq('campaign_id', campaign.id).order('created_at'),
      fetchAll((start, end) => supabase.from('store_products').select('store_id, product_id, sort_order').eq('is_active', true).order('store_id').order('product_id').range(start, end)),
    ])
    setInputOrder(new Map(((inputResult.data ?? []) as { store_id: number; product_id: number; sort_order: number }[]).map((row) => [`${row.store_id}_${row.product_id}`, row.sort_order])))
    if (itemResult.error || tierResult.error || staffResult.error || goalResult.error || orderResult.error || lineResult.error) {
      setError('データを読み込めませんでした。')
    }
    setItems((itemResult.data ?? []).map((row) => {
      const product = Array.isArray(row.product) ? row.product[0] : row.product
      const category = Array.isArray(product.category) ? product.category[0] : product.category
      return { ...row, brand: product.brand, name: product.name, sale_price: product.sale_price, category_order: category?.sort_order ?? null } as PresaleItemWithProduct
    }))
    setTiers((tierResult.data ?? []) as BulkTier[])
    setItemSort((sortResult.data ?? []) as ItemSort[])
    setCheckpoints((checkpointResult.data ?? []) as Checkpoint[])
    setStaff((staffResult.data ?? []) as Staff[])
    setGoals((goalResult.data ?? []) as StaffGoal[])
    const linesByOrder = new Map<string, PresaleOrder['lines']>()
    ;(lineResult.data ?? []).forEach((line) => linesByOrder.set(line.order_id, [...(linesByOrder.get(line.order_id) ?? []), line]))
    setOrders(((orderResult.data ?? []) as PresaleOrder[]).map((order) => ({ ...order, lines: linesByOrder.get(order.id) ?? [] })))
  }, [access, campaign.id])

  useEffect(() => { void load() }, [load])

  const itemMap = useMemo(() => new Map(items.map((item) => [item.product_id, item])), [items])
  const sortedItems = useMemo(() => {
    const order = new Map(itemSort.filter((row) => row.store_id === draft.store_id).map((row) => [row.product_id, row.sort_order]))
    const LAST = Number.MAX_SAFE_INTEGER
    // 店舗ごとに非表示にした商品は、その店舗の商品選びに出さない
    // 並びを決めた商品 → 決めていない商品は在庫入力と同じ並び（カテゴリの順 → 在庫入力の順 → 名前順）
    const input = (productId: number) => inputOrder.get(`${draft.store_id}_${productId}`) ?? LAST
    return items.filter((item) => draft.store_id === null || !(item.hidden_store_ids ?? []).includes(draft.store_id))
      .sort((a, b) => (order.get(a.product_id) ?? LAST) - (order.get(b.product_id) ?? LAST)
      || (a.category_order ?? LAST) - (b.category_order ?? LAST)
      || input(a.product_id) - input(b.product_id)
      || `${a.brand ?? ''}${a.name}`.localeCompare(`${b.brand ?? ''}${b.name}`, 'ja', { numeric: true }))
  }, [draft.store_id, inputOrder, itemSort, items])
  // 予約の中の商品は打ち込んだ順（line_no）。以前の予約で順番が残っていないものは、その店舗の商品の並び → 名前順
  const orderedOrders = useMemo(() => {
    const storeRank = new Map(itemSort.map((row) => [`${row.store_id}_${row.product_id}`, row.sort_order]))
    const LAST = Number.MAX_SAFE_INTEGER
    const label = (productId: number) => { const item = itemMap.get(productId); return item ? `${item.brand ?? ''}${item.name}` : '' }
    return orders.map((order) => ({
      ...order,
      lines: [...order.lines].sort((a, b) => (a.line_no ?? LAST) - (b.line_no ?? LAST)
        || (storeRank.get(`${order.store_id}_${a.product_id}`) ?? LAST) - (storeRank.get(`${order.store_id}_${b.product_id}`) ?? LAST)
        || label(a.product_id).localeCompare(label(b.product_id), 'ja', { numeric: true })),
    }))
  }, [itemMap, itemSort, orders])
  const staffMap = useMemo(() => new Map([...staff, ...otherStaff].map((person) => [person.id, person])), [otherStaff, staff])
  const storeName = useMemo(() => new Map(stores.map((store) => [store.id, store.name])), [stores])
  const formStaff = staff.filter((person) => person.is_active && person.store_id === draft.store_id)
  // ヘルプで来た他店のスタッフ（「他店のスタッフも選ぶ」を押したときだけ出す）
  const helpStaff = (access ? otherStaff : staff.filter((person) => person.is_active && person.store_id !== null && person.store_id !== draft.store_id))
  const helpSelected = [draft.stylist_id, draft.staff_id].some((id) => id && !formStaff.some((person) => String(person.id) === id))
  const showHelpStaff = showHelp || helpSelected
  const helpGroupMap = new Map<string, Staff[]>()
  helpStaff.forEach((person) => {
    const label: string = (person as { store_name?: string }).store_name || storeName.get(person.store_id ?? -1) || '他店'
    helpGroupMap.set(label, [...(helpGroupMap.get(label) ?? []), person])
  })
  const helpGroups = Array.from(helpGroupMap.entries())
  const staffOptions = (
    <>
      <option value="">選んでください</option>
      {formStaff.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
      {showHelpStaff && helpGroups.map(([label, people]) => (
        <optgroup key={label} label={`ヘルプ：${label}`}>
          {people.map((person) => <option key={person.id} value={person.id}>{label}・{person.name}</option>)}
        </optgroup>
      ))}
    </>
  )
  const rpcAccess = { p_token: access?.token ?? null, p_pin: access?.pin ?? null }

  const draftLines = draft.lines
    .filter((line) => line.product_id && parseInt(line.quantity, 10) > 0)
    .map((line) => ({
      product_id: Number(line.product_id),
      quantity: parseInt(line.quantity, 10),
      discount_type: line.discount_type || null,
      discount_value: line.discount_type ? Number(line.discount_value || 0) : null,
      needs_order: line.needs_order ?? false,
      prepared: Boolean(line.prepared) && line.product_id === line.prepared_product && parseInt(line.quantity, 10) <= (line.prepared_qty ?? 0),
    }))
  const estimate = priceOrder(draftLines, itemMap, tiers)
  const sortedTiers = [...tiers].sort((a, b) => a.min_qty - b.min_qty)
  const nextTier = sortedTiers.find((tier) => tier.min_qty > estimate.count)

  function setLine(index: number, patch: Partial<DraftLine>) {
    setDraft((previous) => ({ ...previous, lines: previous.lines.map((line, i) => i === index ? { ...line, ...patch } : line) }))
  }

  function startEdit(order: PresaleOrder) {
    setDraft({
      id: order.id,
      store_id: order.store_id,
      reserved_on: order.reserved_on,
      customer_name: order.customer_name,
      stylist_id: order.stylist_id ? String(order.stylist_id) : '',
      staff_id: order.staff_id ? String(order.staff_id) : '',
      note: order.note ?? '',
      lines: order.lines.map((line) => ({
        product_id: String(line.product_id),
        quantity: String(line.quantity),
        discount_type: line.line_discount_type ?? '',
        discount_value: line.line_discount_value != null ? String(line.line_discount_value) : '',
        needs_order: line.needs_order ?? false,
        prepared: line.prepared ?? false,
        prepared_product: String(line.product_id),
        prepared_qty: line.quantity,
      })),
    })
    setMessage('')
    setError('')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  async function save() {
    if (!draft.store_id) { setError('店舗を選んでください。'); return }
    if (!draft.customer_name.trim()) { setError('お客様の氏名を入力してください。'); return }
    if (!draft.stylist_id) { setError('担当スタイリストを選んでください。'); return }
    if (!draft.staff_id) { setError('お勧めしたスタッフを選んでください。'); return }
    if (draftLines.length === 0) { setError('商品と数量を入れてください。'); return }
    if (estimate.missingPrice) { setError('販売価格が未入力の商品があります。本部に価格の入力を依頼してください。'); return }
    setSaving(true)
    setError('')
    const { error: saveError } = await supabase.rpc('save_presale_order', {
      p_store_id: draft.store_id,
      ...rpcAccess,
      p_order: {
        id: draft.id,
        campaign_id: campaign.id,
        reserved_on: draft.reserved_on,
        customer_name: draft.customer_name.trim(),
        stylist_id: draft.stylist_id,
        staff_id: draft.staff_id,
        note: draft.note.trim(),
        lines: draftLines,
      },
    })
    setSaving(false)
    if (saveError) { setError(saveError.message); return }
    setMessage(draft.id ? '予約を修正しました。' : `${draft.customer_name.trim()}様の予約を登録しました（${yen(estimate.total)}）。`)
    // 続けて入力しやすいよう、日付とお勧めしたスタッフは残す
    setDraft((previous) => ({ ...emptyDraft(storeId), store_id: previous.store_id, reserved_on: previous.reserved_on, staff_id: previous.staff_id }))
    setLineSearch({})
    await load()
  }

  function openTempForm(line: number | null, name: string) {
    setTempForm({ line, name, price: '', device: looksLikeDevice(name.trim()) })
    setError('')
  }

  // 一覧にない商品を、商品名と税込の金額だけで追加する。この企画の中だけで全店舗の商品選びに出る
  async function addTempItem() {
    if (!tempForm) return
    const name = tempForm.name.trim()
    const price = Number.parseInt(tempForm.price.normalize('NFKC').replace(/[,円¥\s]/g, ''), 10)
    if (!draft.store_id) { setError('店舗を選んでください。'); return }
    if (!name) { setError('商品名を入力してください。'); return }
    if (!Number.isInteger(price) || price < 0) { setError('金額（税込）を数字で入力してください。'); return }
    setTempSaving(true)
    setError('')
    const { data, error: rpcError } = await supabase.rpc('add_presale_temp_item', {
      p_store_id: draft.store_id, ...rpcAccess, p_campaign_id: campaign.id, p_name: name, p_price: price, p_bulk_excluded: tempForm.device,
    })
    setTempSaving(false)
    if (rpcError) { setError(rpcError.message); return }
    const productId = String(data)
    const target = tempForm.line
    setTempForm(null)
    await load()
    setDraft((previous) => {
      const index = target ?? previous.lines.findIndex((line) => !line.product_id)
      if (index < 0) return { ...previous, lines: [...previous.lines, { product_id: productId, quantity: '1', discount_type: '', discount_value: '' }] }
      return { ...previous, lines: previous.lines.map((line, i) => i === index ? { ...line, product_id: productId } : line) }
    })
    if (target !== null) setLineSearch((previous) => ({ ...previous, [target]: '' }))
  }

  // 「用意済み」の付け外し（予約の商品まとめて）。一部だけ用意済みのときは、押すと全部用意済みになる
  async function togglePrepared(order: PresaleOrder) {
    const value = preparedState(order.lines).state !== 'all'
    setError('')
    const { error: rpcError } = await supabase.rpc('set_presale_order_prepared', { p_store_id: order.store_id, ...rpcAccess, p_order_id: order.id, p_value: value })
    if (rpcError) { setError(rpcError.message); return }
    setOrders((previous) => previous.map((item) => item.id !== order.id ? item : { ...item, lines: item.lines.map((line) => ({ ...line, prepared: value })) }))
  }

  // 「発注が必要」の付け外し
  async function toggleNeedsOrder(order: PresaleOrder, lineId: string, value: boolean) {
    setError('')
    const { error: rpcError } = await supabase.rpc('set_presale_line_needs_order', { p_store_id: order.store_id, ...rpcAccess, p_line_id: lineId, p_value: value })
    if (rpcError) { setError(rpcError.message); return }
    setOrders((previous) => previous.map((item) => item.id !== order.id ? item : {
      ...item, lines: item.lines.map((line) => line.id === lineId ? { ...line, needs_order: value } : line),
    }))
  }

  // お渡し：渡す数を確認する画面を出す（予約3 → 渡す2 のように変えられる）。取り消しはそのまま
  async function toggleDelivered(order: PresaleOrder) {
    if (!order.delivered_at) {
      setDeliverTarget({ order, quantities: Object.fromEntries(order.lines.filter((line) => line.id).map((line) => [line.id!, String(line.quantity)])) })
      setError('')
      return
    }
    if (!confirm('お渡し済みを取り消します。渡す数を変えていた場合は予約の数と金額に戻ります。よろしいですか？')) return
    setBusyId(order.id)
    setError('')
    const { error: rpcError } = await supabase.rpc('set_presale_order_delivered', { p_store_id: order.store_id, ...rpcAccess, p_order_id: order.id, p_delivered: false })
    setBusyId('')
    if (rpcError) { setError(rpcError.message); return }
    await load()
  }

  async function confirmDeliver() {
    if (!deliverTarget) return
    const { order, quantities } = deliverTarget
    const parsed: Record<string, number> = {}
    for (const line of order.lines) {
      if (!line.id) continue
      const value = Number.parseInt((quantities[line.id] ?? '').normalize('NFKC'), 10)
      if (!Number.isInteger(value) || value < 0 || value > line.quantity) { setError(`渡す数は0〜${line.quantity}の間で入れてください。`); return }
      parsed[line.id] = value
    }
    if (Object.values(parsed).every((value) => value === 0)) { setError('渡す数がすべて0です。渡さない場合は予約をキャンセルにしてください。'); return }
    setBusyId(order.id)
    setError('')
    const { error: rpcError } = await supabase.rpc('set_presale_order_delivered', { p_store_id: order.store_id, ...rpcAccess, p_order_id: order.id, p_delivered: true, p_quantities: parsed })
    setBusyId('')
    if (rpcError) { setError(rpcError.message); return }
    setDeliverTarget(null)
    await load()
  }

  async function toggleCancelled(order: PresaleOrder) {
    const cancelling = !order.cancelled_at
    if (!confirm(cancelling ? `${order.customer_name}様の予約をキャンセルにします。よろしいですか？` : 'キャンセルを取り消して、予約に戻します。よろしいですか？')) return
    setBusyId(order.id)
    setError('')
    const { error: rpcError } = await supabase.rpc('set_presale_order_cancelled', { p_store_id: order.store_id, ...rpcAccess, p_order_id: order.id, p_cancelled: cancelling })
    setBusyId('')
    if (rpcError) { setError(rpcError.message); return }
    await load()
  }

  const scopedOrders = orderedOrders.filter((order) => filterStore === 'all' || order.store_id === filterStore)
  // 1店舗だけを見ているときは、予約を登録した順に並べ、発注済みの区切り線を入れる
  const dividerStore = storeId ?? (filterStore === 'all' ? null : filterStore)
  const storeCheckpoints = checkpoints.filter((point) => point.store_id === dividerStore).sort((a, b) => b.created_at.localeCompare(a.created_at))

  // 未渡し → お渡し済み → キャンセル の順。同じ中では予約日の新しい順
  const visible = useMemo(() => {
    const keyword = normalize(search)
    const rank = (order: PresaleOrder) => (order.cancelled_at ? 2 : order.delivered_at ? 1 : 0)
    return scopedOrders
      .filter((order) => !onlyOpen || (!order.delivered_at && !order.cancelled_at))
      .filter((order) => !onlyUnprepared || (!order.delivered_at && !order.cancelled_at && preparedState(order.lines).state !== 'all'))
      .filter((order) => filterStaff === 'all' || order.staff_id === filterStaff)
      .filter((order) => !keyword || normalize(`${order.customer_name}${order.note ?? ''}${order.lines.map((line) => { const item = itemMap.get(line.product_id); return item ? `${item.brand ?? ''}${item.name}` : '' }).join('')}`).includes(keyword))
      .sort((a, b) => dividerStore !== null
        ? (a.cancelled_at ? 1 : 0) - (b.cancelled_at ? 1 : 0) || b.created_at.localeCompare(a.created_at)
        : rank(a) - rank(b) || b.reserved_on.localeCompare(a.reserved_on) || b.created_at.localeCompare(a.created_at))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterStaff, itemMap, onlyOpen, onlyUnprepared, scopedOrders, search, storeId, filterStore])

  const active = scopedOrders.filter((order) => !order.cancelled_at)
  const totals = {
    count: active.length,
    delivered: active.filter((order) => order.delivered_at).length,
    amount: active.reduce((sum, order) => sum + order.total_amount, 0),
  }

  // スタッフごとの目標と実績（お勧めしたスタッフで集計、キャンセル除く、割引後の税込）
  const progress = useMemo(() => {
    const goalMap = new Map(goals.map((goal) => [goal.staff_id, goal.goal_amount]))
    const targetStores = storeId !== null ? [storeId] : filterStore === 'all' ? stores.map((store) => store.id) : [filterStore]
    return staff
      .filter((person) => targetStores.includes(person.store_id))
      .map((person) => {
        const mine = [...orders, ...helpOrders].filter((order) => !order.cancelled_at && order.staff_id === person.id)
        return {
          person,
          goal: goalMap.get(person.id) ?? 0,
          reserved: mine.reduce((sum, order) => sum + order.total_amount, 0),
          delivered: mine.filter((order) => order.delivered_at).reduce((sum, order) => sum + order.total_amount, 0),
          count: mine.length,
        }
      })
      // 目標を入れたか、予約を取ったスタッフを出す
      .filter((row) => row.goal > 0 || row.count > 0)
  }, [filterStore, goals, helpOrders, orders, staff, storeId, stores])

  const deliverModal = deliverTarget && (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setDeliverTarget(null)}>
      <div className="w-full max-w-md rounded-2xl bg-white p-4 shadow-xl" onClick={(event) => event.stopPropagation()}>
        <p className="font-bold text-gray-800">{deliverTarget.order.customer_name.replace(/\s*様$/, '')} 様にお渡し</p>
        <p className="mt-0.5 text-xs text-gray-500">渡す数を確認してください。減らした分はキャンセルになり、金額も渡した数で計算し直します（在庫は動きません。店販としての在庫は本部が入力します）。</p>
        {error && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
        <ul className="mt-3 divide-y divide-gray-100">
          {deliverTarget.order.lines.filter((line) => line.id).map((line) => {
            const item = itemMap.get(line.product_id)
            return (
              <li key={line.id} className="flex items-center gap-2 py-2 text-sm">
                <span className="min-w-0 flex-1 break-words">{item ? `${item.brand ? `${item.brand} ` : ''}${item.name}` : '商品'}</span>
                <span className="shrink-0 text-xs text-gray-500">予約{line.quantity} → 渡す</span>
                <input inputMode="numeric" value={deliverTarget.quantities[line.id!] ?? ''}
                  onFocus={(event) => { const input = event.currentTarget; window.setTimeout(() => input.select(), 0) }}
                  onChange={(event) => setDeliverTarget((previous) => previous && { ...previous, quantities: { ...previous.quantities, [line.id!]: event.target.value } })}
                  className="w-14 shrink-0 rounded-lg border border-gray-300 px-2 py-1.5 text-center text-base font-bold" />
              </li>
            )
          })}
        </ul>
        <div className="mt-3 flex gap-2">
          <button onClick={() => setDeliverTarget(null)} className="flex-1 rounded-xl border border-gray-200 py-2.5 text-sm text-gray-600">やめる</button>
          <button onClick={() => void confirmDeliver()} disabled={busyId === deliverTarget.order.id} className="flex-1 rounded-xl bg-green-600 py-2.5 text-sm font-bold text-white disabled:bg-gray-300">お渡し済みにする</button>
        </div>
      </div>
    </div>
  )

  return (
    <div className="space-y-4">
      {deliverModal}
      <section className={`rounded-2xl border bg-white p-4 shadow-sm ${draft.id ? 'border-amber-300' : 'border-gray-200'}`}>
        <h2 className="mb-1 font-bold text-gray-800">{draft.id ? '予約を修正' : '予約を登録'}</h2>
        {sortedTiers.length > 0 && (
          <p className="mb-3 text-xs text-pink-700">まとめ買い：{sortedTiers.map((tier) => `${tier.min_qty}個以上で${Number(tier.percent)}%オフ`).join('／')}（美容機器は個数に含みません）</p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {storeId === null && (
            <label className="block text-xs font-medium text-gray-500">店舗
              <select value={draft.store_id ?? ''} onChange={(event) => setDraft(draft.id
                // 予約の修正で店舗を変えたとき（例：LABOの予約をeluで渡す）は、担当・お勧めのスタッフはそのまま（実績はもとのスタッフに残す）
                ? { ...draft, store_id: Number(event.target.value) }
                : { ...draft, store_id: Number(event.target.value), stylist_id: '', staff_id: '' })}
                className="mt-1 block w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-base">
                <option value="">選んでください</option>
                {stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
              </select>
            </label>
          )}
          <label className="block text-xs font-medium text-gray-500">予約を取った日
            <input type="date" value={draft.reserved_on} onChange={(event) => setDraft({ ...draft, reserved_on: event.target.value })}
              className="mt-1 block w-full rounded-xl border border-gray-200 px-3 py-2.5 text-base" />
          </label>
          <label className="block text-xs font-medium text-gray-500">お客様の氏名
            <input value={draft.customer_name} onChange={(event) => setDraft({ ...draft, customer_name: event.target.value })} placeholder="例：山田 花子"
              className="mt-1 block w-full rounded-xl border border-gray-200 px-3 py-2.5 text-base" />
          </label>
          <label className="block text-xs font-medium text-gray-500">担当スタイリスト
            <select value={draft.stylist_id} onChange={(event) => setDraft({ ...draft, stylist_id: event.target.value })}
              className="mt-1 block w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-base">
              {staffOptions}
            </select>
          </label>
          <label className="block text-xs font-medium text-gray-500">お勧めしたスタッフ
            <select value={draft.staff_id} onChange={(event) => setDraft({ ...draft, staff_id: event.target.value })}
              className="mt-1 block w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-base">
              {staffOptions}
            </select>
          </label>
        </div>
        {draft.store_id !== null && helpStaff.length > 0 && (
          <label className="mt-2 flex w-fit items-center gap-2 text-xs text-gray-600">
            <input type="checkbox" checked={showHelpStaff} disabled={helpSelected} onChange={(event) => setShowHelp(event.target.checked)} className="h-4 w-4" />
            他店のスタッフも選ぶ（ヘルプ）
          </label>
        )}
        <label className="mt-3 block text-xs font-medium text-gray-500">メモ（任意）
          <textarea value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} rows={2}
            placeholder="例：11/20以降に来店予定、ギフト包装希望 など"
            className="mt-1 block w-full rounded-xl border border-gray-200 px-3 py-2 text-base" />
        </label>
        {draft.store_id !== null && formStaff.length === 0 && (
          <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">この店舗のスタッフ名簿がまだありません。本部に登録を依頼してください。</p>
        )}

        <div className="mt-4 space-y-2">
          <div className="text-xs font-medium text-gray-500">商品と数量</div>
          {draft.lines.map((line, index) => {
            const pricedIndex = draft.lines.slice(0, index).filter((item) => item.product_id && parseInt(item.quantity, 10) > 0).length
            const priced = line.product_id && parseInt(line.quantity, 10) > 0 ? estimate.lines[pricedIndex] : undefined
            const item = line.product_id ? itemMap.get(Number(line.product_id)) : undefined
            return (
              <div key={index} className="rounded-xl border border-gray-100 bg-gray-50 p-2">
                <div className="flex gap-2">
                  <input value={lineSearch[index] ?? ''} onChange={(event) => setLineSearch((previous) => ({ ...previous, [index]: event.target.value }))}
                    placeholder="商品を検索" aria-label="商品を検索"
                    className="w-24 shrink-0 rounded-lg border border-gray-200 bg-white px-2 py-2 text-base sm:w-36" />
                  <select value={line.product_id} onChange={(event) => setLine(index, { product_id: event.target.value })}
                    className="min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-2 py-2 text-base">
                    <option value="">商品を選ぶ</option>
                    {sortedItems.map((option) => (
                      <option key={option.product_id} value={option.product_id}>{option.brand ? `${option.brand} ` : ''}{option.name}</option>
                    ))}
                  </select>
                  <input inputMode="numeric" value={line.quantity} onChange={(event) => setLine(index, { quantity: event.target.value })}
                    className="w-16 rounded-lg border border-gray-200 bg-white px-2 py-2 text-center text-base font-bold" />
                  <button onClick={() => { setLineSearch({}); setDraft((previous) => ({ ...previous, lines: previous.lines.length > 1 ? previous.lines.filter((_, i) => i !== index) : [{ product_id: '', quantity: '1', discount_type: '', discount_value: '' }] })) }}
                    className="shrink-0 rounded-lg px-2 text-lg text-gray-400" aria-label="この行を削除">×</button>
                </div>
                {normalize(lineSearch[index] ?? '') && (() => {
                  const keyword = normalize(lineSearch[index] ?? '')
                  const matches = sortedItems.filter((option) => normalize(`${option.brand ?? ''}${option.name}`).includes(keyword)).slice(0, 10)
                  return (
                    <div className="mt-1 rounded-lg border border-gray-200 bg-white">
                      {matches.length === 0 && <p className="px-3 py-2 text-xs text-gray-400">見つかりません</p>}
                      {matches.map((option) => (
                        <button key={option.product_id} onClick={() => { setLine(index, { product_id: String(option.product_id) }); setLineSearch((previous) => ({ ...previous, [index]: '' })) }}
                          className="block w-full border-b border-gray-100 px-3 py-2 text-left text-sm last:border-b-0 hover:bg-pink-50">
                          {option.brand && <span className="text-gray-400">{option.brand} </span>}{option.name}
                        </button>
                      ))}
                      <button onClick={() => openTempForm(index, (lineSearch[index] ?? '').trim())}
                        className="block w-full px-3 py-2 text-left text-xs font-bold text-amber-700 hover:bg-amber-50">
                        ＋「{(lineSearch[index] ?? '').trim()}」を一覧にない商品（臨時）として追加
                      </button>
                    </div>
                  )
                })()}
                {item && (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 px-1 text-xs">
                    <span className="text-gray-400">この行だけの割引</span>
                    <div className="flex rounded-md bg-white p-0.5 shadow-sm">
                      {(['', 'percent', 'yen'] as const).map((type) => (
                        <button key={type || 'none'} onClick={() => setLine(index, { discount_type: type, discount_value: type ? line.discount_value : '' })}
                          className={`rounded px-2 py-0.5 font-bold ${line.discount_type === type ? 'bg-pink-500 text-white' : 'text-gray-500'}`}>
                          {type === '' ? 'なし' : type === 'percent' ? '%' : '円'}
                        </button>
                      ))}
                    </div>
                    {line.discount_type && (
                      <input inputMode="decimal" value={line.discount_value} onChange={(event) => setLine(index, { discount_value: event.target.value })}
                        placeholder="0" className="w-16 rounded-md border border-pink-200 bg-white px-1.5 py-0.5 text-right text-base" />
                    )}
                    {line.discount_type && <span className="text-gray-500">{line.discount_type === 'percent' ? '%オフ' : '円引き'}</span>}
                  </div>
                )}
                {item && (
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 px-1 text-xs">
                    <span className="text-gray-500">
                      通常 {yen(regularPriceWithTax(item.sale_price))}・{item.bulk_excluded ? '美容機器（まとめ買い対象外）・' : ''}
                      {line.discount_type ? `この行だけ${discountLabel(line.discount_type, Number(line.discount_value || 0))}`
                        : estimate.percent !== null && !item.bulk_excluded ? `まとめ買い${estimate.percent}%オフ` : discountLabel(item.discount_type, Number(item.discount_value))}
                    </span>
                    <span className="font-bold text-blue-700">{priced ? `${yen(priced.unit_price)} × ${priced.quantity} ＝ ${yen((priced.unit_price ?? 0) * priced.quantity)}` : ''}</span>
                  </div>
                )}
              </div>
            )
          })}
          <button onClick={() => setDraft((previous) => ({ ...previous, lines: [...previous.lines, { product_id: '', quantity: '1', discount_type: '', discount_value: '' }] }))}
            className="w-full rounded-xl border border-dashed border-gray-300 py-2 text-sm text-gray-600">＋ 商品を追加</button>
          {!tempForm && (
            <button onClick={() => openTempForm(null, '')}
              className="w-full rounded-xl border border-dashed border-amber-300 py-2 text-sm text-amber-700">＋ 一覧にない商品（臨時）を追加</button>
          )}
          {tempForm && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3">
              <div className="text-sm font-bold text-amber-900">一覧にない商品（臨時）を追加</div>
              <p className="mt-0.5 text-[11px] text-amber-800">追加した商品は、この先行予約の中だけで全店舗の商品選びに出ます。同じ名前の商品がすでにあれば、それを使います。在庫は動きません。</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_9rem]">
                <label className="block text-xs font-medium text-gray-600">商品名
                  <input value={tempForm.name} autoFocus
                    onChange={(event) => setTempForm((previous) => previous && { ...previous, name: event.target.value, device: previous.device || looksLikeDevice(event.target.value.trim()) })}
                    placeholder="例：〇〇 ヘアオイル 100ml"
                    className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-base" />
                </label>
                <label className="block text-xs font-medium text-gray-600">金額（税込・1個）
                  <input inputMode="numeric" value={tempForm.price} onChange={(event) => setTempForm((previous) => previous && { ...previous, price: event.target.value })}
                    placeholder="例：3300"
                    className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-right text-base" />
                </label>
              </div>
              <label className="mt-2 flex w-fit items-center gap-2 text-xs text-gray-700">
                <input type="checkbox" checked={tempForm.device} onChange={(event) => setTempForm((previous) => previous && { ...previous, device: event.target.checked })} className="h-4 w-4" />
                美容機器（まとめ買いの割引・個数に入れない）
              </label>
              <div className="mt-3 flex gap-2">
                <button onClick={() => setTempForm(null)} className="flex-1 rounded-lg border border-gray-200 bg-white py-2 text-sm text-gray-600">やめる</button>
                <button onClick={() => void addTempItem()} disabled={tempSaving} className="flex-1 rounded-lg bg-amber-500 py-2 text-sm font-bold text-white disabled:opacity-50">
                  {tempSaving ? '追加中...' : '追加する'}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-end justify-between gap-2 rounded-xl bg-blue-50 px-4 py-3">
          <div className="text-xs text-gray-600">
            まとめ買いの個数 {estimate.count}個{estimate.percent !== null ? `（${estimate.percent}%オフ適用）` : ''}
            {nextTier && <div className="text-pink-700">あと{nextTier.min_qty - estimate.count}個で{Number(nextTier.percent)}%オフ</div>}
          </div>
          <div className="text-xl font-bold text-blue-700">合計 {yen(estimate.total)}<span className="ml-1 text-xs font-normal">（税込）</span></div>
        </div>
        {message && <p className="mt-3 rounded-xl bg-green-50 px-3 py-2 text-sm text-green-700">{message}</p>}
        {error && <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
        <div className="mt-4 flex gap-2">
          {draft.id && <button onClick={() => setDraft(emptyDraft(storeId))} className="flex-1 rounded-xl border border-gray-200 py-3 text-sm text-gray-600">やめる</button>}
          <button onClick={() => void save()} disabled={saving} className="flex-1 rounded-xl bg-blue-500 py-3 font-bold text-white disabled:opacity-50">
            {saving ? '保存中...' : draft.id ? '修正を保存' : '予約を登録'}
          </button>
        </div>
      </section>

      {/* 本部の画面では「スタッフ名簿と目標」タブに出すので、ここは店舗の予約ページだけ */}
      {access && <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
        <h2 className="mb-3 font-bold text-gray-800">スタッフの目標と予約金額</h2>
        <div className="space-y-2">
          {progress.map(({ person, goal, reserved, delivered, count }) => {
            const ratio = goal > 0 ? Math.min(100, Math.round((reserved / goal) * 100)) : 0
            return (
              <div key={person.id}>
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <span className="font-bold text-gray-800">{person.name}{storeId === null && <span className="ml-1 text-[11px] font-normal text-gray-400">{storeName.get(person.store_id)}</span>}</span>
                  <span className="text-xs text-gray-600">
                    予約 <b className="text-blue-700">{yen(reserved)}</b>（{count}件）／目標 {goal > 0 ? yen(goal) : '未設定'}
                    {goal > 0 && <b className="ml-1 text-pink-700">{Math.round((reserved / goal) * 100)}%</b>}
                    <span className="ml-2 text-green-700">お渡し済み {yen(delivered)}</span>
                  </span>
                </div>
                {goal > 0 && <div className="mt-1 h-2 overflow-hidden rounded-full bg-gray-100"><div className="h-full rounded-full bg-pink-500" style={{ width: `${ratio}%` }} /></div>}
              </div>
            )
          })}
          {progress.length === 0 && <p className="py-4 text-center text-sm text-gray-400">{staff.length === 0 ? 'スタッフ名簿がありません' : 'まだ予約も目標もありません'}</p>}
        </div>
      </section>}

      {/* 商品ごとの予約数（店舗の予約ページだけ。本部は「集計・先行分の在庫」で見る） */}
      {access && (
        <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
          <button onClick={() => setShowItemTotals((value) => !value)} className="flex w-full items-center justify-between gap-2 text-left">
            <h2 className="font-bold text-gray-800">商品ごとの予約数</h2>
            <span className="text-xs text-blue-600">{showItemTotals ? '閉じる ▲' : '開く ▼'}</span>
          </button>
          {showItemTotals && (() => {
            const totals = new Map<number, { reserved: number; delivered: number }>()
            orders.filter((order) => !order.cancelled_at).forEach((order) => order.lines.forEach((line) => {
              const row = totals.get(line.product_id) ?? { reserved: 0, delivered: 0 }
              row.reserved += line.reserved_qty ?? line.quantity
              if (order.delivered_at) row.delivered += line.quantity
              totals.set(line.product_id, row)
            }))
            // 本部の「集計・先行分の在庫」と同じ順：発注先ごと（発注先なしは最後）→ 並べた順（Aujuaは使わない）→ カテゴリ → 在庫入力の順 → 名前
            const LAST = Number.MAX_SAFE_INTEGER
            const NO_DEALER = '発注先なし'
            const dealerOf = (id: number) => itemMap.get(id)?.dealer?.trim() || NO_DEALER
            const compare = (a: number, b: number) => {
              const x = itemMap.get(a), y = itemMap.get(b)
              const dx = dealerOf(a), dy = dealerOf(b)
              if (dx !== dy) return Number(dx === NO_DEALER) - Number(dy === NO_DEALER) || (dealerSort.get(dx) ?? LAST) - (dealerSort.get(dy) ?? LAST) || dx.localeCompare(dy, 'ja')
              return (dx === 'Aujua' ? 0 : (x?.summary_sort ?? LAST) - (y?.summary_sort ?? LAST))
                || (x?.category_order ?? LAST) - (y?.category_order ?? LAST)
                || (x?.base_store_rank ?? LAST) - (y?.base_store_rank ?? LAST)
                || (x?.base_input_order ?? LAST) - (y?.base_input_order ?? LAST)
                || `${x?.brand ?? ''}${x?.name ?? ''}`.localeCompare(`${y?.brand ?? ''}${y?.name ?? ''}`, 'ja', { numeric: true })
            }
            // 予約がある商品だけ
            const rows = [...totals.entries()].filter(([, row]) => row.reserved > 0).sort((a, b) => compare(a[0], b[0]))
            const sum = rows.reduce((total, [, row]) => ({ reserved: total.reserved + row.reserved, delivered: total.delivered + row.delivered }), { reserved: 0, delivered: 0 })
            return (
              <div className="mt-2 overflow-x-auto">
                <p className="mb-1 text-[11px] text-gray-400">この店舗の予約がある商品だけを、本部の集計の表と同じ順（発注先ごと）で出しています（キャンセルは除く）。</p>
                <table className="w-full min-w-max text-sm">
                  <thead className="bg-gray-50 text-xs text-gray-500">
                    <tr>
                      <th className="px-2 py-1.5 text-left">商品</th>
                      <th className="px-2 py-1.5 text-right">予約数</th>
                      <th className="px-2 py-1.5 text-right text-green-700">お渡し済み</th>
                      <th className="px-2 py-1.5 text-right text-blue-700">まだ渡していない</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(([productId, row], index) => {
                      const item = itemMap.get(productId)
                      const dealer = dealerOf(productId)
                      const newGroup = index === 0 || dealerOf(rows[index - 1][0]) !== dealer
                      const open = orders.filter((order) => !order.cancelled_at && !order.delivered_at)
                        .reduce((total, order) => total + order.lines.filter((line) => line.product_id === productId).reduce((n, line) => n + line.quantity, 0), 0)
                      return (
                        <Fragment key={productId}>
                        {newGroup && <tr className="border-t-2 border-slate-300 bg-slate-100"><td colSpan={4} className="px-2 py-1 text-xs font-bold text-slate-700">{dealer}</td></tr>}
                        <tr className="border-t border-gray-100">
                          <td className="px-2 py-1.5">{item ? <>{item.brand && <span className="text-gray-400">{item.brand} </span>}{item.name}</> : '（対象外になった商品）'}</td>
                          <td className="px-2 py-1.5 text-right font-bold">{row.reserved}</td>
                          <td className="px-2 py-1.5 text-right text-green-700">{row.delivered || '−'}</td>
                          <td className="px-2 py-1.5 text-right font-bold text-blue-700">{open || '−'}</td>
                        </tr>
                        </Fragment>
                      )
                    })}
                    {rows.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-sm text-gray-400">予約はまだありません</td></tr>}
                  </tbody>
                  {rows.length > 0 && (
                    <tfoot>
                      <tr className="border-t-2 border-gray-300 bg-gray-50 font-bold">
                        <td className="px-2 py-1.5">合計（{rows.length}品目）</td>
                        <td className="px-2 py-1.5 text-right">{sum.reserved}</td>
                        <td className="px-2 py-1.5 text-right text-green-700">{sum.delivered}</td>
                        <td className="px-2 py-1.5 text-right text-blue-700">{orders.filter((order) => !order.cancelled_at && !order.delivered_at).reduce((total, order) => total + order.lines.reduce((n, line) => n + line.quantity, 0), 0)}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )
          })()}
        </section>
      )}

      <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold text-gray-800">予約一覧</h2>
          <span className="text-xs text-gray-500">予約 {totals.count}件（お渡し済み {totals.delivered}件）・合計 {yen(totals.amount)}</span>
        </div>
        <div className="mb-3 grid gap-2 sm:grid-cols-3">
          {storeId === null && (
            <select value={filterStore} onChange={(event) => setFilterStore(event.target.value === 'all' ? 'all' : Number(event.target.value))}
              className="rounded-xl border border-gray-200 bg-white px-3 py-2 text-base">
              <option value="all">全店舗</option>
              {stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
            </select>
          )}
          <select value={filterStaff} onChange={(event) => setFilterStaff(event.target.value === 'all' ? 'all' : Number(event.target.value))}
            className="rounded-xl border border-gray-200 bg-white px-3 py-2 text-base">
            <option value="all">販売したスタッフ：全員</option>
            {Array.from(new Set(scopedOrders.map((order) => order.staff_id).filter((id): id is number => id !== null)))
              .map((id) => staffMap.get(id))
              .filter((person): person is NonNullable<typeof person> => Boolean(person))
              .sort((a, b) => (a.store_id ?? 0) - (b.store_id ?? 0) || a.sort_order - b.sort_order)
              .map((person) => {
                const otherStore = (person as { store_name?: string }).store_name || (storeId === null || person.store_id !== storeId ? storeName.get(person.store_id ?? -1) : '')
                return <option key={person.id} value={person.id}>{person.name}{otherStore ? `（${otherStore}）` : ''}</option>
              })}
          </select>
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="お客様名・商品名で検索"
            className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-base outline-none focus:border-blue-400" />
          <label className="flex items-center gap-2 rounded-xl bg-gray-50 px-3 py-2 text-sm text-gray-600">
            <input type="checkbox" checked={onlyOpen} onChange={(event) => setOnlyOpen(event.target.checked)} className="h-4 w-4" />
            まだお渡ししていない予約だけ
          </label>
          <label className="flex items-center gap-2 rounded-xl bg-gray-50 px-3 py-2 text-sm text-gray-600">
            <input type="checkbox" checked={onlyUnprepared} onChange={(event) => setOnlyUnprepared(event.target.checked)} className="h-4 w-4" />
            まだ用意できていない予約だけ
          </label>
        </div>
        <div className="divide-y divide-gray-100">
          {visible.map((order, index) => {
            const delivered = !!order.delivered_at
            const cancelled = !!order.cancelled_at
            const prepared = preparedState(order.lines)
            // この予約の上に入れる「発注済み」の区切り（1つ上の予約との間に入った区切り）
            const previous = index > 0 ? visible[index - 1] : null
            const upper = previous && !previous.cancelled_at ? previous.created_at : '9999'
            const dividers = dividerStore === null || cancelled ? [] : storeCheckpoints.filter((point) => point.created_at < upper && point.created_at >= order.created_at)
            return (
              <Fragment key={order.id}>
              {dividers.map((point) => (
                <div key={point.id} className="my-1 flex items-center gap-2 border-t-4 border-orange-400 bg-orange-50 px-2 py-1 text-xs font-bold text-orange-800">
                  ▲ここから新しい発注リスト ／ {new Date(point.created_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}「{point.note}」
                </div>
              ))}
              <div className={`flex items-start gap-3 px-2 py-3 ${cancelled ? 'bg-gray-50 opacity-50' : delivered ? 'bg-green-50' : ''}`}>
                <div className="flex shrink-0 flex-col items-center gap-2">
                  {!delivered && !cancelled && (
                    <label className="flex flex-col items-center gap-0.5 pt-0.5 text-[10px] text-gray-500">
                      <input type="checkbox" checked={prepared.state === 'all'} onChange={() => void togglePrepared(order)} className="h-6 w-6 accent-blue-600" />
                      用意済み
                    </label>
                  )}
                  <label className="flex flex-col items-center gap-0.5 pt-0.5 text-[10px] text-gray-500">
                    <input type="checkbox" checked={delivered} disabled={cancelled || busyId === order.id} onChange={() => void toggleDelivered(order)} className="h-6 w-6 accent-green-600" />
                    お渡し
                  </label>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] text-gray-400">
                    {order.reserved_on}{storeId === null && `・${storeName.get(order.store_id) ?? ''}`}
                    ・担当 {staffMap.get(order.stylist_id ?? 0)?.name ?? '−'}・お勧め {staffMap.get(order.staff_id ?? 0)?.name ?? '−'}
                  </div>
                  <div className={`font-bold text-gray-800 ${cancelled ? 'line-through' : ''}`}>
                    {order.customer_name.replace(/\s*様$/, '')} 様
                    {order.applied_percent !== null && <span className="ml-2 rounded bg-pink-100 px-1.5 py-0.5 text-[10px] text-pink-700">まとめ買い{Number(order.applied_percent)}%</span>}
                    {!delivered && !cancelled && prepared.state === 'all' && <span className="ml-2 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] text-blue-700">用意済み</span>}
                    {!delivered && !cancelled && prepared.state === 'some' && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">
                        一部用意済み（未用意：{prepared.missing.map((line) => itemMap.get(line.product_id)?.name ?? '商品').join('、')}）
                      </span>
                    )}
                  </div>
                  {order.note && <p className="mt-0.5 whitespace-pre-wrap rounded-md bg-yellow-50 px-2 py-1 text-xs text-yellow-900">メモ：{order.note}</p>}
                  <ul className="mt-0.5 space-y-0.5 text-sm text-gray-700">
                    {order.lines.map((line) => {
                      const item = itemMap.get(line.product_id)
                      return (
                        <li key={line.id ?? line.product_id} className="flex items-start gap-1.5 break-words">
                          {line.id && (
                            <label className={`mt-0.5 flex shrink-0 items-center gap-0.5 rounded px-1 text-[10px] ${line.needs_order ? 'bg-orange-100 font-bold text-orange-800' : 'text-gray-400'}`} title="店舗の在庫で足りず、発注が必要な商品">
                              <input type="checkbox" checked={Boolean(line.needs_order)} disabled={cancelled} onChange={(event) => void toggleNeedsOrder(order, line.id!, event.target.checked)} className="h-4 w-4 accent-orange-500" />
                              発注
                            </label>
                          )}
                          <span className="min-w-0">
                          {item ? `${item.brand ? `${item.brand} ` : ''}${item.name}` : '（対象外になった商品）'}
                          {line.reserved_qty != null && line.reserved_qty !== line.quantity
                            ? <span className="ml-1">予約{line.reserved_qty} → お渡し{line.quantity}<span className="ml-1 rounded bg-gray-200 px-1 text-[10px] text-gray-700">{line.reserved_qty - line.quantity}個キャンセル</span></span>
                            : <> × {line.quantity}</>}
                          <span className="ml-1 text-xs text-gray-500">{yen(line.unit_price)}</span>
                          {line.line_discount_type && <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] text-amber-700">個別{discountLabel(line.line_discount_type, Number(line.line_discount_value ?? 0))}</span>}
                          {!delivered && !cancelled && prepared.state === 'some' && !line.prepared && line.quantity > 0 && <span className="ml-1 rounded bg-amber-200 px-1 text-[10px] font-bold text-amber-900">未用意</span>}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                  <div className="text-sm font-bold text-gray-800">合計 {yen(order.total_amount)}</div>
                  {delivered && <div className="mt-0.5 text-[11px] font-bold text-green-700">お渡し済み（{new Date(order.delivered_at!).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' })}）</div>}
                  {cancelled && <div className="mt-0.5 text-[11px] font-bold text-gray-500">キャンセル</div>}
                </div>
                <div className="flex shrink-0 flex-col gap-1.5">
                  {!delivered && !cancelled && <button onClick={() => startEdit(order)} className="rounded-lg bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700">修正</button>}
                  {!delivered && (
                    <button onClick={() => void toggleCancelled(order)} disabled={busyId === order.id} className="rounded-lg bg-gray-100 px-2.5 py-1.5 text-xs text-gray-600">
                      {cancelled ? '予約に戻す' : 'キャンセル'}
                    </button>
                  )}
                </div>
              </div>
              </Fragment>
            )
          })}
          {visible.length === 0 && <p className="py-8 text-center text-sm text-gray-400">予約はまだありません</p>}
        </div>
      </section>
    </div>
  )
}
