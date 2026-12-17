import { withTax } from '@/lib/tax'

// tax_off：消費税分オフ（税込価格 ÷1.1。機械類など）。商品ごとの割引だけで使う
export type DiscountType = 'percent' | 'yen' | 'tax_off'

export type PresaleCampaign = {
  id: number
  name: string
  reception_start: string | null
  reception_end: string | null
  delivery_month: string | null
  is_active: boolean
  is_test?: boolean
}

export type PresaleItem = {
  campaign_id: number
  product_id: number
  discount_type: DiscountType
  discount_value: number
  bulk_excluded: boolean
  // 予約の商品選びに出さない店舗（店舗ごとの表示・非表示）
  hidden_store_ids?: number[]
}

// category_order・input_order：並びを決めていない商品を、在庫入力と同じ並び（カテゴリの順 → 在庫入力の順）で出すため
// dealer・summary_sort・base_store_rank・base_input_order：店舗の予約ページの「商品ごとの予約数」を、本部の集計の表と同じ順で出すため
export type PresaleItemWithProduct = PresaleItem & { brand: string | null; name: string; sale_price: number | null; category_order?: number | null; input_order?: number | null
  dealer?: string | null; summary_sort?: number | null; base_store_rank?: number | null; base_input_order?: number | null }

// まとめて発注する店舗：この発注先の商品は、本店（LABO）が nit の分もまとめて発注する。
// 先行予約の先行分・取り置きは最初の店舗にまとめて持ち、予約数・在庫は2店の合計で見る
// enabled：false のあいだは、まとめずに店舗ごとに集計する（本部の希望で 2026/12 に店舗ごとへ戻した）
export const JOINT_ORDER = { enabled: false, dealer: 'Aujua', storeNames: ['LABO', 'nit'] }

// 2店とも見つかったときだけ [まとめる店舗, 一緒に集計する店舗...] の id を返す
export function jointStoreIds(stores: { id: number; name: string }[]) {
  if (!JOINT_ORDER.enabled) return null
  const ids = JOINT_ORDER.storeNames.map((name) => stores.find((store) => store.name === name)?.id)
  return ids.every((id) => id !== undefined) ? ids as number[] : null
}

// 美容機器はまとめ買いの個数に数えない（初期値。商品ごとに変えられる）
export function looksLikeDevice(name: string) {
  return /^(ReFa|ドライヤー|パワーストレート)/.test(name)
}

export type BulkTier = { campaign_id: number; min_qty: number; percent: number }

export type Staff = { id: number; store_id: number; name: string; sort_order: number; is_active: boolean }

export type StaffGoal = { campaign_id: number; staff_id: number; goal_amount: number }

export type OrderLine = {
  id?: string
  product_id: number
  quantity: number
  regular_price: number | null
  unit_price: number | null
  line_discount_type?: Exclude<DiscountType, 'tax_off'> | null
  line_discount_value?: number | null
  // 発注が必要（店舗の在庫を取り分けるだけで済まない）
  needs_order?: boolean
  // お渡しで数を変えたときの、もとの予約数（変えていなければ null）
  reserved_qty?: number | null
  // 打ち込んだ順番（以前の予約は null）
  line_no?: number | null
  // 用意済み（商品を揃えて取り置いた）。予約ごとにまとめて付け外しする
  prepared?: boolean
}

// 予約の用意の状態：all＝全部用意済み、some＝一部だけ（missing が未用意の商品）、none＝まだ
export function preparedState(lines: OrderLine[]) {
  const active = lines.filter((line) => line.quantity > 0)
  const missing = active.filter((line) => !line.prepared)
  if (active.length > 0 && missing.length === 0) return { state: 'all' as const, missing }
  return { state: missing.length < active.length ? 'some' as const : 'none' as const, missing }
}

export type PresaleOrder = {
  id: string
  campaign_id: number
  store_id: number
  reserved_on: string
  customer_name: string
  stylist_id: number | null
  staff_id: number | null
  total_qty: number
  applied_percent: number | null
  total_amount: number
  delivered_at: string | null
  cancelled_at: string | null
  note?: string | null
  created_at: string
  lines: OrderLine[]
}

// 店舗の予約ページの合言葉と暗証番号（本部画面では null）
export type PortalAccess = { token: string; pin: string } | null

// 販売価格（税抜で保存）から税込の通常価格を出す
export function regularPriceWithTax(salePrice: number | null) {
  return salePrice === null ? null : withTax(salePrice)
}

// 割引は税込価格に対して行い、1円未満は四捨五入
export function discountedPrice(regular: number | null, type: DiscountType, value: number) {
  if (regular === null) return null
  if (type === 'percent') return Math.round(regular * (1 - value / 100))
  if (type === 'tax_off') return Math.round(regular / 1.1)
  return Math.max(0, Math.round(regular - value))
}

export function discountLabel(type: DiscountType, value: number) {
  if (type === 'tax_off') return '消費税分オフ'
  if (!value) return '割引なし'
  return type === 'percent' ? `${value}%オフ` : `${Math.round(value).toLocaleString('ja-JP')}円引き`
}

// 予約1件の金額（画面の見積もり用。保存時はデータベース側で同じ計算をして確定する）
// まとめ買い対象の合計個数で段階を決め、到達していれば対象商品は全部その％に置き換える
// 優先順：その行だけの割引 → まとめ買い（対象外の商品は除く） → 商品ごとの割引
export function priceOrder(
  lines: { product_id: number; quantity: number; discount_type?: DiscountType | null; discount_value?: number | null }[],
  items: Map<number, PresaleItemWithProduct>,
  tiers: BulkTier[],
) {
  const count = lines.reduce((sum, line) => sum + (items.get(line.product_id)?.bulk_excluded ? 0 : line.quantity), 0)
  const tier = [...tiers].sort((a, b) => b.min_qty - a.min_qty).find((item) => count >= item.min_qty)
  const priced = lines.map((line) => {
    const item = items.get(line.product_id)
    const regular = item ? regularPriceWithTax(item.sale_price) : null
    const unit = !item || regular === null ? null
      : line.discount_type ? discountedPrice(regular, line.discount_type, Number(line.discount_value ?? 0))
        : tier && !item.bulk_excluded ? Math.round(regular * (1 - Number(tier.percent) / 100))
          : discountedPrice(regular, item.discount_type, Number(item.discount_value))
    return { ...line, regular_price: regular, unit_price: unit }
  })
  return {
    count,
    percent: tier ? Number(tier.percent) : null,
    lines: priced,
    total: priced.reduce((sum, line) => sum + (line.unit_price ?? 0) * line.quantity, 0),
    missingPrice: priced.some((line) => line.unit_price === null),
  }
}

export function todayInTokyo() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
}
