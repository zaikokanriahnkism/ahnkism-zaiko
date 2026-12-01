'use client'

import Link from 'next/link'
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { getCurrentProfile } from '@/lib/auth'
import { supabase } from '@/lib/supabase'
import { fetchAll } from '@/lib/fetchAll'
import { withoutTaxExact, yen } from '@/lib/tax'
import ReservationPanel from '@/components/presale/ReservationPanel'
import ItemOrderSettings from './ItemOrderSettings'
import NeedsOrderList from './NeedsOrderList'
import { moveBefore, PickBar, PickModeButton, PickToggle, PlaceHere, usePick } from '@/components/PickMove'
import {
  discountedPrice, JOINT_ORDER, jointStoreIds, looksLikeDevice, regularPriceWithTax,
  type BulkTier, type DiscountType, type PresaleCampaign, type PresaleItem, type Staff, type StaffGoal,
} from '@/lib/presale'

type Store = { id: number; name: string }
type Category = { id: number; name: string; sort_order: number }
// presale_campaign_id：予約の画面で追加した臨時の商品（その企画の中だけ）。null は通常の商品
type RetailProduct = { id: number; category_id: number; brand: string | null; name: string; sale_price: number | null; presale_campaign_id: number | null; cost_price: number | null }
type Assignment = { store_id: number; product_id: number; sort_order: number }
type Tab = 'items' | 'order' | 'reservations' | 'needs' | 'stock' | 'staff' | 'access'

const TABS: [Tab, string][] = [['items', '対象商品と割引'], ['order', '店舗ごとの商品の並び'], ['reservations', '予約一覧'], ['needs', '発注が必要なもの'], ['stock', '集計・先行分の在庫'], ['staff', 'スタッフ名簿と目標'], ['access', '店舗の予約ページ']]

function normalize(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, '')
}

export default function PresaleAdminPage() {
  const router = useRouter()
  const [authorized, setAuthorized] = useState(false)
  const [tab, setTab] = useState<Tab>('items')
  // 臨時の商品の発注数を入れたら、下の集計の表を読み直す
  const [stockVersion, setStockVersion] = useState(0)
  const [stores, setStores] = useState<Store[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [campaigns, setCampaigns] = useState<PresaleCampaign[]>([])
  const [campaignId, setCampaignId] = useState<number | null>(null)
  const [showNew, setShowNew] = useState(false)
  const [form, setForm] = useState({ name: '', reception_start: '', reception_end: '', delivery_month: '', is_test: false })
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    void (async () => {
      const profile = await getCurrentProfile()
      if (!profile) { router.replace('/'); return }
      if (profile.role !== 'hq') { router.replace(`/${profile.store_id}/input`); return }
      setAuthorized(true)
    })()
  }, [router])

  const loadCampaigns = useCallback(async () => {
    const [storeResult, categoryResult, campaignResult] = await Promise.all([
      supabase.from('stores').select('id, name').order('sort_order'),
      supabase.from('categories').select('id, name, sort_order').order('sort_order'),
      supabase.from('presale_campaigns').select('*').order('id', { ascending: false }),
    ])
    setStores((storeResult.data ?? []) as Store[])
    setCategories((categoryResult.data ?? []) as Category[])
    const list = (campaignResult.data ?? []) as PresaleCampaign[]
    setCampaigns(list)
    setCampaignId((current) => current ?? list.find((item) => item.is_active)?.id ?? list[0]?.id ?? null)
  }, [])

  useEffect(() => { if (authorized) void loadCampaigns() }, [authorized, loadCampaigns])

  const campaign = campaigns.find((item) => item.id === campaignId)

  async function createCampaign() {
    if (!form.name.trim()) { setError('企画名を入力してください（例：2026年 冬）。'); return }
    setError('')
    const { data, error: insertError } = await supabase.from('presale_campaigns').insert({
      name: form.name.trim(),
      reception_start: form.reception_start || null,
      reception_end: form.reception_end || null,
      delivery_month: form.delivery_month.trim() || null,
      is_active: true,
      is_test: form.is_test,
    }).select('id').single()
    if (insertError || !data) { setError(insertError?.message ?? '作成できませんでした。'); return }
    setShowNew(false)
    setForm({ name: '', reception_start: '', reception_end: '', delivery_month: '', is_test: false })
    setCampaignId(data.id)
    setMessage('企画を作成しました。次に「対象商品と割引」で商品を選んでください。')
    await loadCampaigns()
  }

  async function updateCampaign(patch: Partial<PresaleCampaign>) {
    if (!campaign) return
    const { error: updateError } = await supabase.from('presale_campaigns').update(patch).eq('id', campaign.id)
    if (updateError) { setError(updateError.message); return }
    await loadCampaigns()
  }

  if (!authorized) return <div className="flex min-h-[100dvh] items-center justify-center text-gray-400">権限を確認しています...</div>

  return (
    <main className="min-h-[100dvh] bg-gray-50 pb-16">
      <header className="sticky top-0 z-30 border-b bg-white px-4 py-3 shadow-sm">
        <div className="mx-auto flex max-w-6xl items-center justify-between">
          <div><h1 className="font-bold text-gray-800">先行予約</h1><p className="text-xs text-gray-400">年2回の割引店販（予約・お渡し・先行分の在庫）</p></div>
          <Link href="/admin" className="rounded-lg bg-gray-100 px-3 py-2 text-sm text-gray-600">管理へ戻る</Link>
        </div>
      </header>

      {/* 集計・先行分の在庫は横に長いので、画面の端から端まで使う */}
      <div className={`mx-auto space-y-3 p-4 ${tab === 'stock' ? 'max-w-none' : 'max-w-6xl'}`}>
        <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            <select value={campaignId ?? ''} onChange={(event) => setCampaignId(Number(event.target.value))}
              className="rounded-xl border border-gray-200 bg-white px-3 py-2 text-base font-bold">
              {campaigns.length === 0 && <option value="">企画がありません</option>}
              {campaigns.map((item) => <option key={item.id} value={item.id}>{item.name}{item.is_test ? '【お試し】' : ''}{item.is_active ? '（受付中）' : '（終了）'}</option>)}
            </select>
            <button onClick={() => setShowNew((value) => !value)} className="rounded-xl bg-pink-50 px-3 py-2 text-sm font-bold text-pink-700">{showNew ? '閉じる' : '＋ 新しい企画'}</button>
            {campaign && (
              <button onClick={() => { if (confirm(campaign.is_active ? '受付を終了します。店舗の予約ページからこの企画が消えます。よろしいですか？' : 'この企画を再開します。店舗の予約ページに出ます。よろしいですか？')) void updateCampaign({ is_active: !campaign.is_active }) }}
                className={`ml-auto rounded-xl px-3 py-2 text-sm font-bold ${campaign.is_active ? 'bg-gray-100 text-gray-600' : 'bg-green-50 text-green-700'}`}>
                {campaign.is_active ? '受付を終了する' : '再開する'}
              </button>
            )}
          </div>
          {showNew && (
            <div className="mt-3 grid gap-2 rounded-xl bg-pink-50/50 p-3 sm:grid-cols-4">
              <label className="block text-xs text-gray-500">企画名（必須）<input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例：2026年 冬" className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-base" /></label>
              <label className="block text-xs text-gray-500">受付開始<input type="date" value={form.reception_start} onChange={(event) => setForm({ ...form, reception_start: event.target.value })} className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-base" /></label>
              <label className="block text-xs text-gray-500">受付終了<input type="date" value={form.reception_end} onChange={(event) => setForm({ ...form, reception_end: event.target.value })} className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-base" /></label>
              <label className="block text-xs text-gray-500">お渡し月<input value={form.delivery_month} onChange={(event) => setForm({ ...form, delivery_month: event.target.value })} placeholder="例：12月" className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-base" /></label>
              <label className="flex items-center gap-2 text-xs text-gray-600 sm:col-span-4">
                <input type="checkbox" checked={form.is_test} onChange={(event) => setForm({ ...form, is_test: event.target.checked })} className="h-4 w-4" />
                お試しの企画（お渡し済みにしても在庫を減らさず、先行分も発注リストに反映しない）
              </label>
              <button onClick={() => void createCampaign()} className="rounded-lg bg-pink-500 py-2 text-sm font-bold text-white sm:col-span-4">企画を作る</button>
            </div>
          )}
          {campaign?.is_test && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800">お試しの企画です。お渡し済みにしても在庫は減らず、先行分も発注リストに反映しません。</p>
          )}
          {campaign && (
            <p className="mt-2 text-xs text-gray-500">
              受付 {campaign.reception_start ?? '未設定'} 〜 {campaign.reception_end ?? '未設定'}・お渡し {campaign.delivery_month ?? '未設定'}
              {campaign.is_active ? '・店舗の予約ページで受付中' : '・受付終了（店舗の予約ページには出ていません）'}
            </p>
          )}
          {message && <p className="mt-2 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-700">{message}</p>}
          {error && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
        </section>

        <div className="flex gap-1 overflow-x-auto">
          {TABS.map(([key, label]) => (
            <button key={key} onClick={() => setTab(key)}
              className={`shrink-0 rounded-full px-4 py-2 text-sm font-bold ${tab === key ? 'bg-slate-700 text-white' : 'border border-gray-200 bg-white text-gray-600'}`}>{label}</button>
          ))}
        </div>

        {tab === 'staff' && <StaffRoster stores={stores} campaign={campaign} />}
        {tab === 'access' && <StoreAccess stores={stores} />}
        {(tab === 'items' || tab === 'order' || tab === 'reservations' || tab === 'needs' || tab === 'stock') && !campaign && <p className="rounded-2xl bg-white py-12 text-center text-sm text-gray-400">まず「＋ 新しい企画」で企画を作ってください</p>}
        {tab === 'needs' && campaign && <NeedsOrderList key={campaign.id} campaign={campaign} stores={stores} />}
        {tab === 'order' && campaign && <ItemOrderSettings key={campaign.id} campaign={campaign} stores={stores} />}
        {tab === 'items' && campaign && <ItemSettings key={campaign.id} campaign={campaign} categories={categories} stores={stores} />}
        {tab === 'reservations' && campaign && <ReservationPanel key={campaign.id} campaign={campaign} storeId={null} stores={stores} access={null} />}
        {tab === 'stock' && campaign && <TempItemStatus key={`t_${campaign.id}`} campaign={campaign} stores={stores} onSaved={() => setStockVersion((value) => value + 1)} />}
        {tab === 'stock' && campaign && <StockSummary key={`${campaign.id}_${stockVersion}`} campaign={campaign} stores={stores} />}
      </div>
    </main>
  )
}

// 対象商品と割引。店販用の商品を入荷・店舗入力と同じ並びで出す
function ItemSettings({ campaign, categories, stores }: { campaign: PresaleCampaign; categories: Category[]; stores: Store[] }) {
  const [products, setProducts] = useState<RetailProduct[]>([])
  const [assignments, setAssignments] = useState<Assignment[]>([])
  const [items, setItems] = useState<Map<number, PresaleItem>>(new Map())
  const [reservedIds, setReservedIds] = useState<Set<number>>(new Set())
  const [tiers, setTiers] = useState<BulkTier[]>([])
  const [tierDraft, setTierDraft] = useState({ min_qty: '', percent: '' })
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [search, setSearch] = useState('')
  const [onlyTargets, setOnlyTargets] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const [productResult, assignmentResult, itemResult, reservationResult] = await Promise.all([
      fetchAll((start, end) => supabase.from('products').select('id, category_id, brand, name, sale_price, presale_campaign_id, cost_price')
        .eq('is_active', true).eq('product_type', 'retail').or(`presale_campaign_id.is.null,presale_campaign_id.eq.${campaign.id}`)
        .order('id').range(start, end)),
      fetchAll((start, end) => supabase.from('store_products').select('store_id, product_id, sort_order')
        .eq('is_active', true).order('store_id').order('product_id').range(start, end)),
      supabase.from('presale_items').select('*').eq('campaign_id', campaign.id),
      supabase.from('presale_order_lines').select('product_id, presale_orders!inner(campaign_id, cancelled_at)')
        .eq('presale_orders.campaign_id', campaign.id).is('presale_orders.cancelled_at', null),
    ])
    const tierResult = await supabase.from('presale_bulk_tiers').select('*').eq('campaign_id', campaign.id).order('min_qty')
    setTiers((tierResult.data ?? []) as BulkTier[])
    if (productResult.error || assignmentResult.error || itemResult.error) setError('データを読み込めませんでした。')
    setProducts((productResult.data ?? []) as RetailProduct[])
    setAssignments((assignmentResult.data ?? []) as Assignment[])
    setItems(new Map(((itemResult.data ?? []) as PresaleItem[]).map((item) => [item.product_id, { ...item, discount_value: Number(item.discount_value) }])))
    setReservedIds(new Set((reservationResult.data ?? []).map((row) => row.product_id as number)))
  }, [campaign.id])

  useEffect(() => { void load() }, [load])

  const categoryOrder = useMemo(() => new Map(categories.map((category) => [category.id, category.sort_order])), [categories])
  const categoryName = useMemo(() => new Map(categories.map((category) => [category.id, category.name])), [categories])
  const order = useMemo(() => {
    const storeIndex = new Map(stores.map((store, index) => [store.id, index]))
    const map = new Map<number, [number, number]>()
    assignments.forEach((row) => {
      const rank = storeIndex.get(row.store_id) ?? 999
      const current = map.get(row.product_id)
      if (!current || rank < current[0]) map.set(row.product_id, [rank, row.sort_order])
    })
    return map
  }, [assignments, stores])

  const visible = useMemo(() => {
    const keyword = normalize(search)
    return products
      .filter((product) => !onlyTargets || items.has(product.id))
      .filter((product) => !keyword || normalize(`${product.brand ?? ''}${product.name}`).includes(keyword))
      .sort((a, b) => (categoryOrder.get(a.category_id) ?? 999) - (categoryOrder.get(b.category_id) ?? 999)
        || (order.get(a.id)?.[0] ?? 999) - (order.get(b.id)?.[0] ?? 999)
        || (order.get(a.id)?.[1] ?? 1e9) - (order.get(b.id)?.[1] ?? 1e9) || a.id - b.id)
  }, [categoryOrder, items, onlyTargets, order, products, search])

  async function toggleTarget(product: RetailProduct) {
    setBusy(`t_${product.id}`)
    setError('')
    if (items.has(product.id)) {
      if (reservedIds.has(product.id)) {
        setBusy('')
        setError(`「${product.name}」はすでに予約が入っているので対象から外せません。`)
        return
      }
      const { error: deleteError } = await supabase.from('presale_items').delete().eq('campaign_id', campaign.id).eq('product_id', product.id)
      if (deleteError) setError(deleteError.message)
    } else {
      const { error: insertError } = await supabase.from('presale_items').insert({ campaign_id: campaign.id, product_id: product.id, discount_type: 'percent', discount_value: 0, bulk_excluded: looksLikeDevice(product.name) })
      if (insertError) setError(insertError.message)
    }
    setBusy('')
    await load()
  }

  // グループ（categoryId が null なら全部）の商品をまとめて対象にする。価格が入っていない商品は予約で選べないので飛ばす
  async function selectAll(categoryId: number | null) {
    const group = products.filter((product) => categoryId === null || product.category_id === categoryId)
    const targets = group.filter((product) => !items.has(product.id) && product.sale_price !== null)
    const noPrice = group.filter((product) => !items.has(product.id) && product.sale_price === null)
    const label = categoryId === null ? '全部' : `「${categoryName.get(categoryId)}」`
    if (targets.length === 0) { setError(noPrice.length ? `${label}の残りは価格が入っていない商品だけです（${noPrice.map((product) => product.name).join('、')}）。` : `${label}の商品はすでに全部対象です。`); return }
    if (!confirm(`${label}の商品${targets.length}件を対象にします。${noPrice.length ? `\n価格が入っていない${noPrice.length}件は飛ばします。` : ''}\n要らない商品は、あとでチェックを外してください。よろしいですか？`)) return
    setBusy('bulk')
    setError('')
    const { error: insertError } = await supabase.from('presale_items').insert(targets.map((product) => ({
      campaign_id: campaign.id, product_id: product.id, discount_type: 'percent', discount_value: 0, bulk_excluded: looksLikeDevice(product.name),
    })))
    setBusy('')
    if (insertError) setError(insertError.message)
    else if (noPrice.length) setError(`価格が入っていないため飛ばした商品：${noPrice.map((product) => product.name).join('、')}`)
    await load()
  }

  // グループの対象をまとめて外す。予約が入っている商品は外さない
  async function clearAll(categoryId: number | null) {
    const group = products.filter((product) => (categoryId === null || product.category_id === categoryId) && items.has(product.id))
    const targets = group.filter((product) => !reservedIds.has(product.id))
    const kept = group.length - targets.length
    const label = categoryId === null ? '全部' : `「${categoryName.get(categoryId)}」`
    if (targets.length === 0) { setError(kept ? `${label}の対象は、どれも予約が入っているので外せません。` : `${label}に対象の商品はありません。`); return }
    if (!confirm(`${label}の対象${targets.length}件を外します。${kept ? `\n予約が入っている${kept}件は外しません。` : ''}\n割引の設定も消えます。よろしいですか？`)) return
    setBusy('bulk')
    setError('')
    const { error: deleteError } = await supabase.from('presale_items').delete().eq('campaign_id', campaign.id).in('product_id', targets.map((product) => product.id))
    setBusy('')
    if (deleteError) setError(deleteError.message)
    await load()
  }

  async function addTier() {
    const minQty = parseInt(tierDraft.min_qty, 10)
    const percent = Number(tierDraft.percent)
    if (!Number.isFinite(minQty) || minQty < 2) { setError('まとめ買いの個数は2以上で入れてください。'); return }
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) { setError('％は0〜100で入れてください。'); return }
    setError('')
    const { error: saveError } = await supabase.from('presale_bulk_tiers').upsert({ campaign_id: campaign.id, min_qty: minQty, percent }, { onConflict: 'campaign_id,min_qty' })
    if (saveError) { setError(saveError.message); return }
    setTierDraft({ min_qty: '', percent: '' })
    await load()
  }

  async function removeTier(minQty: number) {
    if (!confirm(`「${minQty}個以上」の段階を削除します。よろしいですか？（登録済みの予約の金額は、次に修正したときに計算し直されます）`)) return
    const { error: deleteError } = await supabase.from('presale_bulk_tiers').delete().eq('campaign_id', campaign.id).eq('min_qty', minQty)
    if (deleteError) { setError(deleteError.message); return }
    await load()
  }

  // 臨時の商品を通常の商品にする（商品の管理に出るようになる。店舗の取扱は商品の管理で設定）
  async function makeRegular(product: RetailProduct) {
    if (!confirm(`「${product.name}」を通常の商品にします。商品の管理に出るようになり、次回以降の先行予約でも対象に選べます。店舗で在庫を持つ場合は、商品の管理で取扱店舗を設定してください。よろしいですか？`)) return
    setBusy(`r_${product.id}`)
    setError('')
    const { error: updateError } = await supabase.from('products').update({ presale_campaign_id: null }).eq('id', product.id)
    setBusy('')
    if (updateError) { setError(updateError.message); return }
    setProducts((previous) => previous.map((item) => item.id === product.id ? { ...item, presale_campaign_id: null } : item))
  }

  async function saveDiscount(product: RetailProduct, patch: Partial<Pick<PresaleItem, 'discount_type' | 'discount_value' | 'bulk_excluded'>>) {
    const item = items.get(product.id)
    if (!item) return
    setBusy(`d_${product.id}`)
    const { error: updateError } = await supabase.from('presale_items').update(patch).eq('campaign_id', campaign.id).eq('product_id', product.id)
    setBusy('')
    if (updateError) { setError(updateError.message); return }
    setItems((previous) => new Map(previous).set(product.id, { ...item, ...patch }))
  }

  // 販売価格は税込で入力し、税抜で保存（価格表と同じ値を使う）
  // 店舗ごとの表示・非表示（非表示の店舗では予約の商品選びに出ない）
  async function toggleStoreVisible(product: RetailProduct, storeId: number) {
    const item = items.get(product.id)
    if (!item) return
    const hidden = item.hidden_store_ids ?? []
    const next = hidden.includes(storeId) ? hidden.filter((id) => id !== storeId) : [...hidden, storeId]
    setBusy(`s_${product.id}_${storeId}`)
    const { error: updateError } = await supabase.from('presale_items').update({ hidden_store_ids: next }).eq('campaign_id', campaign.id).eq('product_id', product.id)
    setBusy('')
    if (updateError) { setError(`保存できませんでした：${updateError.message}`); return }
    setItems((previous) => new Map(previous).set(product.id, { ...item, hidden_store_ids: next }))
  }

  // 間違えて作った臨時の商品を消す（予約が入っていない場合だけ）
  async function deleteTemp(product: RetailProduct) {
    if (reservedIds.has(product.id)) { setError(`「${product.name}」は予約が入っているので消せません。名前を直すか、予約の商品を入れ替えてから消してください。`); return }
    if (!confirm(`臨時の商品「${product.name}」を消します。よろしいですか？`)) return
    setBusy(`x_${product.id}`)
    setError('')
    const { error: itemError } = await supabase.from('presale_items').delete().eq('campaign_id', campaign.id).eq('product_id', product.id)
    const { error: productError } = itemError ? { error: itemError } : await supabase.from('products').delete().eq('id', product.id)
    setBusy('')
    if (productError) { setError(productError.message); return }
    setProducts((previous) => previous.filter((item) => item.id !== product.id))
    await load()
  }

  // 臨時の商品の原価（税抜）。お渡ししたとき、月次レポートの店販原価に入る（在庫は動かない）
  async function saveCost(product: RetailProduct) {
    const key = `c_${product.id}`
    const raw = drafts[key]
    if (raw === undefined) return
    const trimmed = raw.normalize('NFKC').replace(/[,，¥円\s]/g, '')
    const value = trimmed === '' ? null : Math.round(Number(trimmed))
    if (value !== null && (!Number.isFinite(value) || value < 0)) { setError('原価は0以上の数字で入力してください。'); return }
    setBusy(key)
    const { error: updateError } = await supabase.from('products').update({ cost_price: value }).eq('id', product.id)
    setBusy('')
    if (updateError) { setError(updateError.message); return }
    setProducts((previous) => previous.map((item) => item.id === product.id ? { ...item, cost_price: value } : item))
    setDrafts((previous) => { const next = { ...previous }; delete next[key]; return next })
  }

  // 臨時の商品は名前をここで直せる（予約の画面にも直した名前で出る）
  async function saveName(product: RetailProduct) {
    const key = `n_${product.id}`
    const raw = drafts[key]
    if (raw === undefined) return
    const name = raw.trim().replace(/\s+/g, ' ')
    if (!name) { setError('商品名を入力してください。'); return }
    if (name === product.name) { setDrafts((previous) => { const next = { ...previous }; delete next[key]; return next }); return }
    setBusy(key)
    const { error: updateError } = await supabase.from('products').update({ name }).eq('id', product.id)
    setBusy('')
    if (updateError) { setError(updateError.message); return }
    setProducts((previous) => previous.map((item) => item.id === product.id ? { ...item, name } : item))
    setDrafts((previous) => { const next = { ...previous }; delete next[key]; return next })
  }

  async function savePrice(product: RetailProduct) {
    const key = `p_${product.id}`
    const raw = drafts[key]
    if (raw === undefined) return
    const trimmed = raw.replace(/[,，¥円\s]/g, '')
    const value = trimmed === '' ? null : withoutTaxExact(Number(trimmed))
    if (value !== null && (!Number.isFinite(value) || value < 0)) { setError('価格は0以上の数字で入力してください。'); return }
    setBusy(key)
    const { error: updateError } = await supabase.from('products').update({ sale_price: value }).eq('id', product.id)
    setBusy('')
    if (updateError) { setError(updateError.message); return }
    setProducts((previous) => previous.map((item) => item.id === product.id ? { ...item, sale_price: value } : item))
    setDrafts((previous) => { const next = { ...previous }; delete next[key]; return next })
  }

  function commitValue(product: RetailProduct) {
    const key = `v_${product.id}`
    const raw = drafts[key]
    if (raw === undefined) return
    const value = Number(raw.replace(/[,，¥円%％\s]/g, '') || 0)
    if (!Number.isFinite(value) || value < 0) { setError('割引は0以上の数字で入力してください。'); return }
    const item = items.get(product.id)
    if (item?.discount_type === 'percent' && value > 100) { setError('％オフは100以下で入力してください。'); return }
    setDrafts((previous) => { const next = { ...previous }; delete next[key]; return next })
    void saveDiscount(product, { discount_value: value })
  }

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="mb-4 rounded-xl border border-pink-100 bg-pink-50/40 p-3">
        <div className="mb-2 text-sm font-bold text-pink-800">まとめ買い割引（お客様1人の合計個数。美容機器は数えない）</div>
        <div className="mb-2 flex flex-wrap gap-2">
          {tiers.map((tier) => (
            <span key={tier.min_qty} className="flex items-center gap-1 rounded-full bg-white px-3 py-1 text-sm shadow-sm">
              {tier.min_qty}個以上 → <b className="text-pink-700">{Number(tier.percent)}%オフ</b>
              <button onClick={() => void removeTier(tier.min_qty)} className="ml-1 text-gray-400" aria-label="削除">×</button>
            </span>
          ))}
          {tiers.length === 0 && <span className="text-xs text-gray-500">まだ設定がありません</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <input inputMode="numeric" value={tierDraft.min_qty} onChange={(event) => setTierDraft({ ...tierDraft, min_qty: event.target.value })} placeholder="3"
            className="w-16 rounded-lg border border-gray-200 px-2 py-1.5 text-center text-base" />個以上で
          <input inputMode="decimal" value={tierDraft.percent} onChange={(event) => setTierDraft({ ...tierDraft, percent: event.target.value })} placeholder="20"
            className="w-16 rounded-lg border border-gray-200 px-2 py-1.5 text-center text-base" />%オフ
          <button onClick={() => void addTier()} className="rounded-lg bg-pink-500 px-3 py-1.5 font-bold text-white">追加・変更</button>
        </div>
        <p className="mt-2 text-[11px] text-gray-500">個数に届いた予約は、対象商品が全部この％に置き換わります（商品ごとの割引より優先）。同じ個数で入れ直すと％だけ変わります。</p>
      </div>
      <p className="mb-2 text-xs text-gray-500">対象にしたい商品にチェックして、割引を入れます。割引は<b>税込価格</b>に対して計算し、1円未満は四捨五入します。販売価格（税込）はここで入れた値が価格表にも反映されます。</p>
      <div className="mb-3 grid gap-2 sm:grid-cols-2">
        <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="商品名・ブランドで検索"
          className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-base outline-none focus:border-blue-400" />
        <label className="flex items-center gap-2 rounded-xl bg-gray-50 px-3 py-2 text-sm text-gray-600">
          <input type="checkbox" checked={onlyTargets} onChange={(event) => setOnlyTargets(event.target.checked)} className="h-4 w-4" />
          対象にした商品だけ表示（{items.size}件）
        </label>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <button onClick={() => void selectAll(null)} disabled={busy === 'bulk'} className="rounded-lg bg-pink-500 px-3 py-1.5 font-bold text-white disabled:opacity-50">店販を全部対象にする</button>
        <button onClick={() => void clearAll(null)} disabled={busy === 'bulk'} className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-gray-600 disabled:opacity-50">全部外す</button>
        <span className="text-[11px] text-gray-500">全部入れてから、要らない商品のチェックを外すと楽です。グループごとの見出しからも選べます。</span>
      </div>
      {error && <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
      <div className="max-h-[65vh] overflow-auto rounded-xl border border-gray-100">
        <table className="w-full min-w-[980px] text-xs">
          <thead className="sticky top-0 z-10 bg-gray-50 text-gray-500">
            <tr>
              <th className="w-12 px-2 py-2 text-center">対象</th>
              <th className="px-3 py-2 text-left">商品</th>
              <th className="w-28 px-2 py-2 text-center">販売価格（税込）</th>
              <th className="w-56 px-2 py-2 text-center">割引</th>
              <th className="w-28 px-2 py-2 text-center">割引後（税込）</th>
              <th className="w-20 px-2 py-2 text-center">まとめ買い対象外</th>
              <th className="w-40 px-2 py-2 text-center">店舗に表示</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((product, index) => {
              const item = items.get(product.id)
              const regular = regularPriceWithTax(product.sale_price)
              const after = item ? discountedPrice(regular, item.discount_type, item.discount_value) : null
              return (
                <Fragment key={product.id}>
                  {product.category_id !== visible[index - 1]?.category_id && (
                    <tr><td colSpan={7} className="sticky top-8 z-[5] bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-600">
                      <div className="flex flex-wrap items-center gap-2">
                        {categoryName.get(product.category_id)}
                        <button onClick={() => void selectAll(product.category_id)} disabled={busy === 'bulk'} className="rounded bg-pink-100 px-2 py-0.5 text-[11px] font-bold text-pink-700 disabled:opacity-50">このグループを全部対象にする</button>
                        <button onClick={() => void clearAll(product.category_id)} disabled={busy === 'bulk'} className="rounded bg-white px-2 py-0.5 text-[11px] font-normal text-gray-500 disabled:opacity-50">全部外す</button>
                      </div>
                    </td></tr>
                  )}
                  <tr className={`border-t border-gray-100 ${item ? 'bg-pink-50/40' : ''}`}>
                    <td className="px-2 py-1.5 text-center">
                      <input type="checkbox" checked={!!item} disabled={busy === `t_${product.id}`} onChange={() => void toggleTarget(product)} className="h-5 w-5 accent-pink-600" />
                    </td>
                    <td className="px-3 py-1.5">
                      <div className="text-[10px] text-gray-400">{product.brand}</div>
                      {product.presale_campaign_id === null ? (
                        <div className="break-words font-medium text-gray-700">{product.name}</div>
                      ) : (
                        <input value={drafts[`n_${product.id}`] ?? product.name} aria-label="商品名"
                          onChange={(event) => setDrafts((previous) => ({ ...previous, [`n_${product.id}`]: event.target.value }))}
                          onBlur={() => void saveName(product)} onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                          className="w-full rounded-md border border-amber-200 bg-white px-2 py-1 text-base font-medium text-gray-700" />
                      )}
                      {product.presale_campaign_id !== null && (
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">臨時（予約の画面で追加・名前と価格はここで直せます）</span>
                          <button onClick={() => void makeRegular(product)} disabled={busy === `r_${product.id}`}
                            className="rounded border border-gray-300 bg-white px-1.5 py-0.5 text-[10px] text-gray-600">通常の商品にする</button>
                          <button onClick={() => void deleteTemp(product)} disabled={busy === `x_${product.id}`}
                            className="rounded border border-red-200 bg-white px-1.5 py-0.5 text-[10px] text-red-600">消す</button>
                        </div>
                      )}
                      {product.presale_campaign_id !== null && (
                        <label className="mt-1 flex items-center gap-1 text-[11px] text-gray-500" title="お渡ししたとき、月次レポートの店販原価に入ります（在庫は動きません）">
                          原価（税抜）
                          <input inputMode="numeric" value={drafts[`c_${product.id}`] ?? (product.cost_price === null ? '' : String(product.cost_price))} placeholder="未入力"
                            onChange={(event) => setDrafts((previous) => ({ ...previous, [`c_${product.id}`]: event.target.value }))}
                            onBlur={() => void saveCost(product)} onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                            className={`w-24 rounded-md border px-1.5 py-0.5 text-right text-base ${product.cost_price === null ? 'border-amber-300 bg-amber-50' : 'border-gray-200 bg-white'}`} />
                          円
                        </label>
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      <input inputMode="numeric" placeholder="未入力" value={drafts[`p_${product.id}`] ?? (regular === null ? '' : String(regular))}
                        onChange={(event) => setDrafts((previous) => ({ ...previous, [`p_${product.id}`]: event.target.value }))}
                        onBlur={() => void savePrice(product)} onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                        className={`w-full rounded-lg border px-2 py-1.5 text-right text-base ${regular === null ? 'border-amber-200 bg-amber-50/40' : 'border-gray-200'}`} />
                    </td>
                    <td className="px-2 py-1.5">
                      {item ? (
                        <div className="flex items-center gap-1">
                          <div className="flex shrink-0 rounded-lg bg-gray-100 p-0.5">
                            {(['percent', 'yen', 'tax_off'] as DiscountType[]).map((type) => (
                              <button key={type} onClick={() => void saveDiscount(product, { discount_type: type })}
                                className={`whitespace-nowrap rounded-md px-2 py-1 font-bold ${item.discount_type === type ? 'bg-white text-pink-700 shadow-sm' : 'text-gray-500'}`}>{type === 'percent' ? '%' : type === 'yen' ? '円' : '消費税分'}</button>
                            ))}
                          </div>
                          {item.discount_type === 'tax_off' ? (
                            <span className="text-gray-500">オフ（税抜の値段）</span>
                          ) : (
                            <>
                              <input inputMode="decimal" value={drafts[`v_${product.id}`] ?? String(item.discount_value)}
                                onChange={(event) => setDrafts((previous) => ({ ...previous, [`v_${product.id}`]: event.target.value }))}
                                onBlur={() => commitValue(product)} onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                                className="w-full min-w-0 rounded-lg border border-gray-200 px-2 py-1.5 text-right text-base" />
                              <span className="shrink-0 text-gray-500">{item.discount_type === 'percent' ? '%オフ' : '円引き'}</span>
                            </>
                          )}
                        </div>
                      ) : <span className="block text-center text-gray-300">−</span>}
                    </td>
                    <td className={`px-2 py-1.5 text-right text-sm font-bold ${item ? 'text-pink-700' : 'text-gray-300'}`}>{item ? yen(after) : '−'}</td>
                    <td className="px-2 py-1.5 text-center">
                      {item ? (
                        <input type="checkbox" checked={item.bulk_excluded} title="美容機器など、まとめ買いの個数に数えない商品"
                          onChange={(event) => void saveDiscount(product, { bulk_excluded: event.target.checked })} className="h-4 w-4" />
                      ) : <span className="text-gray-300">−</span>}
                    </td>
                    <td className="px-2 py-1.5">
                      {item ? (
                        <div className="flex flex-wrap justify-center gap-1">
                          {stores.map((store) => {
                            const shown = !(item.hidden_store_ids ?? []).includes(store.id)
                            return (
                              <button key={store.id} onClick={() => void toggleStoreVisible(product, store.id)} disabled={busy === `s_${product.id}_${store.id}`}
                                title={shown ? `${store.name}の予約ページに表示中（押すと非表示）` : `${store.name}では非表示（押すと表示）`}
                                className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${shown ? 'bg-pink-600 text-white' : 'bg-gray-100 text-gray-400 line-through'}`}>
                                {store.name}
                              </button>
                            )
                          })}
                        </div>
                      ) : <span className="block text-center text-gray-300">−</span>}
                    </td>
                  </tr>
                </Fragment>
              )
            })}
          </tbody>
        </table>
        {visible.length === 0 && <p className="py-8 text-center text-sm text-gray-400">該当する商品がありません</p>}
      </div>
    </section>
  )
}

// 臨時の商品（在庫を持たない）の状況：店舗ごとの予約・お渡し済み・まだ渡していない・キャンセルで余った数
// 臨時の商品は発注先にキャンセルできないので、キャンセルやお渡しで減らした分はお店に残る
function TempItemStatus({ campaign, stores, onSaved }: { campaign: PresaleCampaign; stores: Store[]; onSaved?: () => void }) {
  type Line = { product_id: number; quantity: number; reserved_qty: number | null; store_id: number; delivered: boolean; cancelled: boolean; name: string }
  const [lines, setLines] = useState<Line[]>([])
  // 発注した数（集計の表の「先行分」に入れた数）：商品ID_店舗ID → 数
  const [ordered, setOrdered] = useState<Map<string, number>>(new Map())
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState('')

  // 発注した数を保存する（集計の表の「先行分」と同じところに入る）
  async function saveOrdered(productId: number, storeId: number) {
    const key = `${productId}_${storeId}`
    const raw = drafts[key]
    if (raw === undefined) return
    const value = parseInt(raw.normalize('NFKC') || '0', 10)
    if (!Number.isFinite(value) || value < 0) { setError('発注した数は0以上の数字で入れてください。'); return }
    setError('')
    const { error: saveError } = await supabase.from('presale_allocations')
      .upsert({ campaign_id: campaign.id, store_id: storeId, product_id: productId, allocated_qty: value }, { onConflict: 'campaign_id,store_id,product_id' })
    if (saveError) { setError(saveError.message); return }
    setOrdered((previous) => new Map(previous).set(key, value))
    setDrafts((previous) => { const next = { ...previous }; delete next[key]; return next })
    onSaved?.()
  }

  useEffect(() => {
    void (async () => {
      const { data: allocationData } = await supabase.from('presale_allocations').select('store_id, product_id, allocated_qty').eq('campaign_id', campaign.id)
      setOrdered(new Map(((allocationData ?? []) as { store_id: number; product_id: number; allocated_qty: number }[]).map((row) => [`${row.product_id}_${row.store_id}`, row.allocated_qty])))
      const { data, error: loadError } = await fetchAll((start, end) => supabase.from('presale_order_lines')
        .select('product_id, quantity, reserved_qty, presale_orders!inner(store_id, campaign_id, delivered_at, cancelled_at), products!inner(name, presale_campaign_id)')
        .eq('presale_orders.campaign_id', campaign.id).not('products.presale_campaign_id', 'is', null).order('id').range(start, end))
      if (loadError) { setError('臨時の商品の状況を読み込めませんでした。'); return }
      setLines((data ?? []).map((row) => {
        const order = (Array.isArray(row.presale_orders) ? row.presale_orders[0] : row.presale_orders) as { store_id: number; delivered_at: string | null; cancelled_at: string | null }
        const product = (Array.isArray(row.products) ? row.products[0] : row.products) as { name: string }
        return { product_id: row.product_id as number, quantity: row.quantity as number, reserved_qty: row.reserved_qty as number | null, store_id: order.store_id,
          delivered: Boolean(order.delivered_at), cancelled: Boolean(order.cancelled_at), name: product.name }
      }))
    })()
  }, [campaign.id])

  const rows = useMemo(() => {
    const map = new Map<string, { product_id: number; name: string; store_id: number; reserved: number; delivered: number; waiting: number; leftover: number }>()
    lines.forEach((line) => {
      const key = `${line.product_id}_${line.store_id}`
      const row = map.get(key) ?? { product_id: line.product_id, name: line.name, store_id: line.store_id, reserved: 0, delivered: 0, waiting: 0, leftover: 0 }
      const reserved = line.reserved_qty ?? line.quantity
      row.reserved += reserved
      if (line.cancelled) row.leftover += reserved
      else if (line.delivered) { row.delivered += line.quantity; row.leftover += reserved - line.quantity }
      else row.waiting += line.quantity
      map.set(key, row)
    })
    const storeOrder = new Map(stores.map((store, index) => [store.id, index]))
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true }) || (storeOrder.get(a.store_id) ?? 0) - (storeOrder.get(b.store_id) ?? 0))
  }, [lines, stores])

  if (rows.length === 0 && !error) return null
  const storeName = (id: number) => stores.find((store) => store.id === id)?.name ?? ''
  return (
    <section className="rounded-2xl border border-amber-200 bg-white p-4 shadow-sm">
      <h2 className="font-bold text-gray-800">臨時の商品の状況</h2>
      <p className="mt-0.5 text-xs text-gray-500">臨時の商品は在庫を記録しないので、ここで確認します。<b className="text-pink-700">「発注した数」の欄に、発注した数を入れてください</b>（入れると下の表にも反映されます）。<b className="text-amber-700">「キャンセルで余った」</b>は、予約のキャンセルや、お渡しで数を減らした分です（お店に残っている数）。</p>
      {error && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
      <div className="mt-2 overflow-x-auto">
        <table className="w-max min-w-full text-sm">
          <thead className="bg-gray-50 text-xs text-gray-500">
            <tr>
              <th className="px-3 py-2 text-left">商品</th>
              <th className="px-3 py-2 text-left">店舗</th>
              <th className="px-3 py-2 text-right">予約数</th>
              <th className="bg-pink-50 px-3 py-2 text-right text-pink-700">発注した数（ここに入れる）</th>
              <th className="px-3 py-2 text-right text-green-700">お渡し済み</th>
              <th className="px-3 py-2 text-right">まだ渡していない</th>
              <th className="bg-amber-50 px-3 py-2 text-right text-amber-800">キャンセルで余った</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.product_id}_${row.store_id}`} className="border-t border-gray-100">
                <td className="px-3 py-1.5 font-medium text-gray-700">{row.name}</td>
                <td className="px-3 py-1.5 text-gray-600">{storeName(row.store_id)}</td>
                <td className="px-3 py-1.5 text-right">{row.reserved}</td>
                {(() => {
                  const key = `${row.product_id}_${row.store_id}`
                  const count = ordered.get(key) ?? 0
                  const active = row.reserved - row.leftover
                  return (
                    <td className="bg-pink-50/50 px-3 py-1.5 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        {count < active && <span className="text-[10px] font-bold text-red-600">未発注 {active - count}</span>}
                        {count >= active && count > 0 && <span className="text-[10px] font-bold text-green-700">発注済み</span>}
                        <input inputMode="numeric" value={drafts[key] ?? (count ? String(count) : '')} placeholder="0"
                          onChange={(event) => setDrafts((previous) => ({ ...previous, [key]: event.target.value }))}
                          onBlur={() => void saveOrdered(row.product_id, row.store_id)} onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                          className="w-14 rounded-md border border-pink-300 bg-white px-1 py-1 text-center text-base" />
                      </div>
                    </td>
                  )
                })()}
                <td className="px-3 py-1.5 text-right text-green-700">{row.delivered || '−'}</td>
                <td className="px-3 py-1.5 text-right">{row.waiting || '−'}</td>
                <td className={`px-3 py-1.5 text-right ${row.leftover > 0 ? 'bg-amber-50 font-bold text-amber-800' : 'text-gray-300'}`}>{row.leftover || '−'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

const NO_DEALER = '発注先なし'
// この発注先の商品は、集計の表でいつも在庫入力と同じ並びにする（商品の並べ替えはしない）
const FIXED_ORDER_DEALER = 'Aujua'

// 集計と先行分の在庫。先行分の残り＝先行分として確保した数−お渡し済み、通常在庫＝今の在庫−先行分の残り
function StockSummary({ campaign, stores }: { campaign: PresaleCampaign; stores: Store[] }) {
  // temp：臨時の商品（在庫を持たない）。「先行分」に発注した数を入れ、現在庫の列に発注の状況を出す
  const [items, setItems] = useState<{ product_id: number; brand: string | null; name: string; dealer: string; category_order: number | null; temp: boolean }[]>([])
  // 在庫入力の並び（商品ID → [店舗の順, 在庫入力の順]）。並びを決めていない商品はこの順で出す
  const [inputOrder, setInputOrder] = useState<Map<number, [number, number]>>(new Map())
  // 並び（本部が「選ぶ → ここへ」で決める。企画をまたいで同じ）
  const [productSort, setProductSort] = useState<Map<number, number>>(new Map())
  const [dealerSort, setDealerSort] = useState<Map<string, number>>(new Map())
  const dealerPick = usePick<string>()
  const productPick = usePick<number>()
  const [pickGroup, setPickGroup] = useState<string | null>(null)
  const [sortMode, setSortMode] = useState(false)
  const [lines, setLines] = useState<{ store_id: number; product_id: number; quantity: number; delivered: boolean }[]>([])
  const [allocations, setAllocations] = useState<Map<string, number>>(new Map())
  const [stock, setStock] = useState<Map<string, number>>(new Map())
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const [itemResult, lineResult, allocationResult, stockResult, productSortResult, dealerSortResult, inputResult] = await Promise.all([
      supabase.from('presale_items').select('product_id, product:products!inner(brand, name, dealer, presale_campaign_id, category:categories(sort_order))').eq('campaign_id', campaign.id),
      fetchAll((start, end) => supabase.from('presale_order_lines')
        .select('product_id, quantity, presale_orders!inner(store_id, campaign_id, cancelled_at, delivered_at)')
        .eq('presale_orders.campaign_id', campaign.id).is('presale_orders.cancelled_at', null).order('id').range(start, end)),
      supabase.from('presale_allocations').select('store_id, product_id, allocated_qty').eq('campaign_id', campaign.id),
      fetchAll((start, end) => supabase.from('current_store_stock').select('store_id, product_id, current_stock').order('store_id').order('product_id').range(start, end)),
      fetchAll((start, end) => supabase.from('presale_summary_sort').select('product_id, sort_order').order('product_id').range(start, end)),
      supabase.from('presale_summary_dealer_sort').select('dealer, sort_order'),
      fetchAll((start, end) => supabase.from('store_products').select('store_id, product_id, sort_order').eq('is_active', true).order('store_id').order('product_id').range(start, end)),
    ])
    // 在庫入力の並びは、先頭の店舗（LABO）にある商品はその順、なければ次の店舗の順
    const storeIndex = new Map(stores.map((store, index) => [store.id, index]))
    const nextInput = new Map<number, [number, number]>()
    ;((inputResult.data ?? []) as { store_id: number; product_id: number; sort_order: number }[]).forEach((row) => {
      const rank = storeIndex.get(row.store_id) ?? 999
      const current = nextInput.get(row.product_id)
      if (!current || rank < current[0]) nextInput.set(row.product_id, [rank, row.sort_order])
    })
    setInputOrder(nextInput)
    if (itemResult.error || lineResult.error || allocationResult.error || stockResult.error) setError('データを読み込めませんでした。')
    setItems((itemResult.data ?? []).map((row) => {
      const product = (Array.isArray(row.product) ? row.product[0] : row.product) as { brand: string | null; name: string; dealer: string | null; presale_campaign_id: number | null; category: { sort_order: number } | { sort_order: number }[] | null }
      const category = Array.isArray(product.category) ? product.category[0] : product.category
      return { product_id: row.product_id as number, brand: product.brand, name: product.name, dealer: product.dealer?.trim() || NO_DEALER, category_order: category?.sort_order ?? null, temp: product.presale_campaign_id !== null }
    }))
    setProductSort(new Map(((productSortResult.data ?? []) as { product_id: number; sort_order: number }[]).map((row) => [row.product_id, row.sort_order])))
    setDealerSort(new Map(((dealerSortResult.data ?? []) as { dealer: string; sort_order: number }[]).map((row) => [row.dealer, row.sort_order])))
    setLines((lineResult.data ?? []).map((row) => {
      const order = Array.isArray(row.presale_orders) ? row.presale_orders[0] : row.presale_orders
      return { store_id: order.store_id, product_id: row.product_id, quantity: row.quantity, delivered: !!order.delivered_at }
    }))
    setAllocations(new Map((allocationResult.data ?? []).map((row) => [`${row.store_id}_${row.product_id}`, row.allocated_qty as number])))
    setStock(new Map(((stockResult.data ?? []) as { store_id: number; product_id: number; current_stock: number }[]).map((row) => [`${row.store_id}_${row.product_id}`, row.current_stock])))
  }, [campaign.id, stores])

  useEffect(() => { void load() }, [load])

  const joint = useMemo(() => jointStoreIds(stores), [stores])
  const storeNameOf = (id: number) => stores.find((store) => store.id === id)?.name ?? ''

  const reservedMap = useMemo(() => {
    const map = new Map<string, { reserved: number; delivered: number }>()
    lines.forEach((line) => {
      const key = `${line.store_id}_${line.product_id}`
      const current = map.get(key) ?? { reserved: 0, delivered: 0 }
      current.reserved += line.quantity
      if (line.delivered) current.delivered += line.quantity
      map.set(key, current)
    })
    return map
  }, [lines])

  // 発注先ごとにまとめる。発注先の順・発注先の中の順は保存した並び、まだ決めていないものは名前順で後ろ（発注先なしは一番下）
  const groups = useMemo(() => {
    const LAST = Number.MAX_SAFE_INTEGER
    const byDealer = new Map<string, typeof items>()
    items.forEach((item) => byDealer.set(item.dealer, [...(byDealer.get(item.dealer) ?? []), item]))
    const dealers = [...byDealer.keys()].sort((a, b) => Number(a === NO_DEALER) - Number(b === NO_DEALER)
      || (dealerSort.get(a) ?? LAST) - (dealerSort.get(b) ?? LAST) || a.localeCompare(b, 'ja'))
    return dealers.map((dealer) => ({
      dealer,
      // 並びを決めた商品 → 決めていない商品は在庫入力と同じ並び（カテゴリの順 → 在庫入力の順 → 名前順）
      // Aujua はいつも在庫入力と同じ並び（並べ替えた順番は使わない）
      items: (byDealer.get(dealer) ?? []).sort((a, b) => (dealer === FIXED_ORDER_DEALER ? 0 : (productSort.get(a.product_id) ?? LAST) - (productSort.get(b.product_id) ?? LAST))
        || (a.category_order ?? LAST) - (b.category_order ?? LAST)
        || (inputOrder.get(a.product_id)?.[0] ?? LAST) - (inputOrder.get(b.product_id)?.[0] ?? LAST)
        || (inputOrder.get(a.product_id)?.[1] ?? LAST) - (inputOrder.get(b.product_id)?.[1] ?? LAST)
        || `${a.brand ?? ''}${a.name}`.localeCompare(`${b.brand ?? ''}${b.name}`, 'ja', { numeric: true })),
    }))
  }, [dealerSort, inputOrder, items, productSort])

  function clearPicks() {
    dealerPick.clear()
    productPick.clear()
    setPickGroup(null)
  }

  function toggleDealerPick(dealer: string) {
    productPick.clear()
    setPickGroup(null)
    dealerPick.toggle(dealer)
  }

  // 商品は同じ発注先の中でだけ動かす。別の発注先の商品を選んだら選び直し
  function toggleProductPick(dealer: string, productId: number) {
    dealerPick.clear()
    if (pickGroup !== dealer) { productPick.clear(); setPickGroup(dealer) }
    productPick.toggle(productId)
  }

  async function placeDealers(target: string | null) {
    const ordered = moveBefore(groups.map((group) => group.dealer).filter((dealer) => dealer !== NO_DEALER), dealerPick.picked, target === NO_DEALER ? null : target)
    clearPicks()
    setDealerSort(new Map(ordered.map((dealer, index) => [dealer, index + 1])))
    const { error: saveError } = await supabase.from('presale_summary_dealer_sort')
      .upsert(ordered.map((dealer, index) => ({ dealer, sort_order: index + 1 })), { onConflict: 'dealer' })
    if (saveError) setError(`並びを保存できませんでした：${saveError.message}`)
  }

  async function placeProducts(target: number | null) {
    const group = groups.find((item) => item.dealer === pickGroup)
    if (!group) return
    const ordered = moveBefore(group.items.map((item) => item.product_id), productPick.picked, target)
    clearPicks()
    setProductSort((previous) => { const next = new Map(previous); ordered.forEach((id, index) => next.set(id, index + 1)); return next })
    const { error: saveError } = await supabase.from('presale_summary_sort')
      .upsert(ordered.map((productId, index) => ({ product_id: productId, sort_order: index + 1 })), { onConflict: 'product_id' })
    if (saveError) setError(`並びを保存できませんでした：${saveError.message}`)
  }

  // others：まとめて発注する商品で、一緒に集計する店舗（先行分はまとめる店舗だけに持つので、ほかは消す）
  async function saveAllocation(storeId: number, productId: number, others: number[] = []) {
    const key = `${storeId}_${productId}`
    const raw = drafts[key]
    if (raw === undefined) return
    const value = parseInt(raw || '0', 10)
    if (!Number.isFinite(value) || value < 0) { setError('先行分は0以上の数字で入力してください。'); return }
    setError('')
    const { error: saveError } = await supabase.from('presale_allocations')
      .upsert({ campaign_id: campaign.id, store_id: storeId, product_id: productId, allocated_qty: value }, { onConflict: 'campaign_id,store_id,product_id' })
    if (saveError) { setError(saveError.message); return }
    if (others.length > 0) {
      const { error: clearError } = await supabase.from('presale_allocations').delete().eq('campaign_id', campaign.id).eq('product_id', productId).in('store_id', others)
      if (clearError) { setError(clearError.message); return }
    }
    setAllocations((previous) => { const next = new Map(previous).set(key, value); others.forEach((id) => next.delete(`${id}_${productId}`)); return next })
    setDrafts((previous) => { const next = { ...previous }; delete next[key]; return next })
  }

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
      <p className="mb-1 text-xs text-gray-500">入荷したあとで、各店舗の<b>「先行分」</b>に先行予約用に取っておいた数を入れてください。お渡し済みにすると、取り置き中の数が自動で減ります（在庫は動きません。店販としての在庫は本部がふだんの入力で減らします）。</p>
      <p className="mb-1 text-[11px] text-gray-400">取り置き中 ＝ 先行分のうち、まだお客様に渡していない数／現在庫 ＝ お店の在庫 − 取り置き中（ふだん売っていい数。発注リストもこの数で計算）。予約合計は発注数の目安です。</p>
      <p className="mb-1 text-[11px] text-amber-700">「臨時」の商品は在庫を持たないので、発注した数は上の<b>「臨時の商品の状況」</b>の表で入れてください。現在庫の列に「未発注 〇」か「発注済み」が出ます。</p>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <PickModeButton active={sortMode} onChange={(value) => { setSortMode(value); clearPicks() }} />
        <p className="text-[11px] text-amber-700">発注先ごとに分けています。{sortMode ? '「選ぶ」にチェック（何個でも）→ 移したい場所の「ここへ」。商品は同じ発注先の中で動かせます。' : ''}並びは次の企画でもそのまま使います。</p>
      </div>
      <PickBar count={dealerPick.picked.size + productPick.picked.size} onClear={clearPicks}
        onEnd={() => void (dealerPick.picked.size > 0 ? placeDealers(null) : placeProducts(null))} />
      {error && <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
      <div className="max-h-[70vh] overflow-auto rounded-xl border border-gray-100">
        <table className="w-max min-w-full text-xs">
          {/* 見出しは、縦にスクロールしても左に固定した商品の列より手前に出す */}
          <thead className="sticky top-0 z-30 bg-gray-50 text-gray-500">
            <tr>
              <th rowSpan={2} className="sticky left-0 z-20 w-[150px] min-w-[150px] sm:w-[260px] sm:min-w-[260px] border-b bg-gray-50 px-2 py-2 text-left">商品</th>
              <th rowSpan={2} className="border-b bg-pink-50 px-1 py-2 text-center leading-tight text-pink-700">予約<br />合計</th>
              {stores.map((store) => <th key={store.id} colSpan={5} className="border-b border-l-2 border-gray-300 px-1 py-1.5 text-center text-sm font-bold text-gray-700">{store.name}</th>)}
            </tr>
            <tr>
              {stores.map((store) => (
                <Fragment key={store.id}>
                  <th className="whitespace-nowrap border-b border-l-2 border-gray-300 px-1.5 py-1 text-center">予約数</th>
                  <th className="whitespace-nowrap border-b px-1.5 py-1 text-center">お渡し済み</th>
                  <th className="whitespace-nowrap border-b bg-pink-50 px-1.5 py-1 text-center text-pink-700">先行分</th>
                  <th className="whitespace-nowrap border-b px-1.5 py-1 text-center">取り置き中</th>
                  <th className="whitespace-nowrap border-b bg-blue-50 px-1.5 py-1 text-center text-blue-700">現在庫</th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <Fragment key={group.dealer}>
              <tr className="border-t-2 border-slate-300 bg-slate-100">
                <td colSpan={2 + stores.length * 5} className="px-2 py-1.5">
                  <div className="sticky left-0 flex w-fit flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-700">{group.dealer}</span>
                    <span className="text-[11px] text-slate-500">{group.items.length}件</span>
                    {joint && group.dealer === JOINT_ORDER.dealer && <span className="text-[11px] font-normal text-slate-500">（{joint.map(storeNameOf).join('＋')}でまとめて発注：{storeNameOf(joint[0])}の列に合計を出します）</span>}
                    {sortMode && group.dealer !== NO_DEALER && <PickToggle checked={dealerPick.picked.has(group.dealer)} onChange={() => toggleDealerPick(group.dealer)} label="発注先を選ぶ" />}
                    {sortMode && dealerPick.picked.size > 0 && !dealerPick.picked.has(group.dealer) && <PlaceHere onClick={() => void placeDealers(group.dealer)} />}
                  </div>
                </td>
              </tr>
            {group.items.map((item) => {
              const totalReserved = stores.reduce((sum, store) => sum + (reservedMap.get(`${store.id}_${item.product_id}`)?.reserved ?? 0), 0)
              const picked = pickGroup === group.dealer && productPick.picked.has(item.product_id)
              return (
                <tr key={item.product_id} className="border-t border-gray-100">
                  <td className={`sticky left-0 z-10 w-[150px] min-w-[150px] sm:w-[260px] sm:min-w-[260px] px-2 py-1.5 ${picked ? 'bg-amber-50' : 'bg-white'}`}>
                    {sortMode && group.dealer !== FIXED_ORDER_DEALER && (
                      <div className="mb-0.5 flex flex-wrap gap-1">
                        <PickToggle checked={picked} onChange={() => toggleProductPick(group.dealer, item.product_id)} />
                        {pickGroup === group.dealer && productPick.picked.size > 0 && !picked && <PlaceHere onClick={() => void placeProducts(item.product_id)} />}
                      </div>
                    )}
                    <div className="text-[10px] text-gray-400">{item.brand}</div>
                    <div className="break-words font-medium text-gray-700">{item.name}</div>
                    {item.temp && <span className="mt-0.5 inline-block rounded bg-amber-100 px-1 text-[10px] font-bold text-amber-800">臨時</span>}
                  </td>
                  <td className="bg-pink-50/50 px-1 py-1.5 text-center text-sm font-bold text-pink-700">{totalReserved || '−'}</td>
                  {stores.map((store) => {
                    // まとめて発注する商品（Aujua）は、LABO の列に LABO＋nit の合計を出し、nit の列はまとめて1つにする
                    const isJoint = joint !== null && item.dealer === JOINT_ORDER.dealer && joint.includes(store.id)
                    if (isJoint && store.id !== joint[0]) {
                      return <td key={store.id} colSpan={5} className="border-l-2 border-gray-300 bg-gray-50 px-1 py-1.5 text-center text-[10px] text-gray-400">{storeNameOf(joint[0])}にまとめて集計</td>
                    }
                    const members = isJoint ? joint : [store.id]
                    const key = `${store.id}_${item.product_id}`
                    const perStore = members.map((id) => reservedMap.get(`${id}_${item.product_id}`) ?? { reserved: 0, delivered: 0 })
                    const reserved = perStore.reduce((sum, row) => ({ reserved: sum.reserved + row.reserved, delivered: sum.delivered + row.delivered }), { reserved: 0, delivered: 0 })
                    const allocated = members.reduce((sum, id) => sum + (allocations.get(`${id}_${item.product_id}`) ?? 0), 0)
                    // 先行分の残りは「まだ渡していない予約の数」までにする（当日キャンセルした分は自動で取り置きから外れる）
                    const remaining = Math.min(allocated - reserved.delivered, reserved.reserved - reserved.delivered)
                    const stocks = members.map((id) => stock.get(`${id}_${item.product_id}`)).filter((value): value is number => value !== undefined)
                    const current = stocks.length === 0 ? undefined : stocks.reduce((sum, value) => sum + value, 0)
                    const normal = current === undefined ? null : current - Math.max(0, remaining)
                    return (
                      <Fragment key={store.id}>
                        <td className="border-l-2 border-gray-300 px-1 py-1.5 text-center">
                          {reserved.reserved || '−'}
                          {isJoint && reserved.reserved > 0 && <div className="whitespace-nowrap text-[9px] text-gray-400">{members.map((id, index) => `${storeNameOf(id)}${perStore[index].reserved}`).join('・')}</div>}
                        </td>
                        <td className="px-1 py-1.5 text-center text-green-700">{reserved.delivered || '−'}</td>
                        <td className="bg-pink-50/50 px-0.5 py-1">
                          <input inputMode="numeric" value={drafts[key] ?? (allocated ? String(allocated) : '')} placeholder="0"
                            onChange={(event) => setDrafts((previous) => ({ ...previous, [key]: event.target.value }))}
                            onBlur={() => void saveAllocation(store.id, item.product_id, isJoint ? members.slice(1) : [])} onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                            className="w-11 rounded-md border border-pink-200 bg-white px-0.5 py-1 text-center text-base" />
                        </td>
                        <td className={`px-1 py-1.5 text-center font-bold ${remaining < 0 ? 'text-red-600' : 'text-gray-700'}`}>{allocated || reserved.delivered ? remaining : '−'}</td>
                        {item.temp ? (() => {
                          // 臨時の商品：先行分＝発注した数。予約数に足りない分を「未発注」で出す
                          const shortage = reserved.reserved - allocated
                          return (
                            <td className={`bg-blue-50/50 px-1 py-1.5 text-center text-[10px] font-bold ${shortage > 0 ? 'text-red-600' : allocated > 0 ? 'text-green-700' : 'font-normal text-gray-400'}`}>
                              {shortage > 0 ? `未発注 ${shortage}` : allocated > 0 ? '発注済み' : '−'}
                            </td>
                          )
                        })() : (
                          <td className={`bg-blue-50/50 px-1 py-1.5 text-center font-bold ${normal === null ? 'text-[10px] font-normal text-gray-400' : normal < 0 ? 'text-red-600' : 'text-blue-700'}`}>{normal === null ? 'なし' : normal}</td>
                        )}
                      </Fragment>
                    )
                  })}
                </tr>
              )
            })}
              </Fragment>
            ))}
          </tbody>
        </table>
        {items.length === 0 && <p className="py-8 text-center text-sm text-gray-400">まだ対象商品がありません。「対象商品と割引」で選んでください</p>}
      </div>
    </section>
  )
}

// スタッフ名簿と、企画ごとの目標金額（税込）
function StaffRoster({ stores, campaign }: { stores: Store[]; campaign: PresaleCampaign | undefined }) {
  const [staff, setStaff] = useState<Staff[]>([])
  const [goals, setGoals] = useState<Map<number, number>>(new Map())
  const [goalDrafts, setGoalDrafts] = useState<Record<number, string>>({})
  const [newNames, setNewNames] = useState<Record<number, string>>({})
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null)
  // この企画の予約（お勧めしたスタッフごとの予約金額・お渡し済み金額。キャンセル除く、割引後の税込。ヘルプ先の予約も入る）
  const [orders, setOrders] = useState<{ staff_id: number | null; total_amount: number; delivered_at: string | null }[]>([])
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const [staffResult, goalResult, orderResult] = await Promise.all([
      supabase.from('staff').select('*').order('sort_order').order('id'),
      campaign ? supabase.from('presale_staff_goals').select('*').eq('campaign_id', campaign.id) : Promise.resolve({ data: [], error: null }),
      campaign ? fetchAll((start, end) => supabase.from('presale_orders').select('staff_id, total_amount, delivered_at')
        .eq('campaign_id', campaign.id).is('cancelled_at', null).order('id').range(start, end)) : Promise.resolve({ data: [], error: null }),
    ])
    if (staffResult.error || goalResult.error || orderResult.error) setError('名簿を読み込めませんでした。')
    setOrders((orderResult.data ?? []) as { staff_id: number | null; total_amount: number; delivered_at: string | null }[])
    setStaff((staffResult.data ?? []) as Staff[])
    setGoals(new Map(((goalResult.data ?? []) as StaffGoal[]).map((goal) => [goal.staff_id, goal.goal_amount])))
  }, [campaign])

  useEffect(() => { void load() }, [load])

  const results = useMemo(() => {
    const map = new Map<number, { reserved: number; delivered: number; count: number }>()
    orders.forEach((order) => {
      if (order.staff_id === null) return
      const current = map.get(order.staff_id) ?? { reserved: 0, delivered: 0, count: 0 }
      current.reserved += order.total_amount
      current.count += 1
      if (order.delivered_at) current.delivered += order.total_amount
      map.set(order.staff_id, current)
    })
    return map
  }, [orders])

  async function add(storeId: number) {
    const name = (newNames[storeId] ?? '').trim()
    if (!name) return
    if (staff.some((person) => person.store_id === storeId && normalize(person.name) === normalize(name))) { setError(`「${name}」はすでに登録されています。`); return }
    setError('')
    const nextSort = staff.filter((person) => person.store_id === storeId).reduce((max, person) => Math.max(max, person.sort_order), 0) + 1
    const { error: insertError } = await supabase.from('staff').insert({ store_id: storeId, name, sort_order: nextSort })
    if (insertError) { setError(insertError.message); return }
    setNewNames((previous) => ({ ...previous, [storeId]: '' }))
    await load()
  }

  async function update(id: number, patch: Partial<Staff>) {
    const { error: updateError } = await supabase.from('staff').update(patch).eq('id', id)
    if (updateError) { setError(updateError.message); return }
    setEditing(null)
    await load()
  }

  async function saveGoal(staffId: number) {
    if (!campaign) return
    const raw = goalDrafts[staffId]
    if (raw === undefined) return
    const value = parseInt(raw.replace(/[,，¥円\s]/g, '') || '0', 10)
    if (!Number.isFinite(value) || value < 0) { setError('目標は0以上の金額で入れてください。'); return }
    setError('')
    const { error: saveError } = await supabase.from('presale_staff_goals')
      .upsert({ campaign_id: campaign.id, staff_id: staffId, goal_amount: value }, { onConflict: 'campaign_id,staff_id' })
    if (saveError) { setError(saveError.message); return }
    setGoals((previous) => new Map(previous).set(staffId, value))
    setGoalDrafts((previous) => { const next = { ...previous }; delete next[staffId]; return next })
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-gray-500">
        予約の「担当スタイリスト」「お勧めしたスタッフ」の選択肢です。辞めたスタッフは「外す」にすると選択肢から消えます（過去の予約の名前は残ります）。
        {campaign ? `目標金額（税込）と予約金額は「${campaign.name}」の分です。予約金額はお勧めしたスタッフで集計（キャンセル除く・割引後の税込・ヘルプ先の予約も含む）。` : '目標金額は企画を作ると入れられます。'}
      </p>
      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
      <div className="grid gap-3 md:grid-cols-3">
        {stores.map((store) => (
          <section key={store.id} className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
            <h3 className="mb-2 font-bold text-gray-800">{store.name}</h3>
            <div className="mb-2 flex gap-2">
              <input value={newNames[store.id] ?? ''} onChange={(event) => setNewNames((previous) => ({ ...previous, [store.id]: event.target.value }))}
                onKeyDown={(event) => { if (event.key === 'Enter') void add(store.id) }} placeholder="名前"
                className="min-w-0 flex-1 rounded-lg border border-gray-200 px-3 py-2 text-base" />
              <button onClick={() => void add(store.id)} className="shrink-0 rounded-lg bg-slate-700 px-3 py-2 text-sm font-bold text-white">追加</button>
            </div>
            <div className="divide-y divide-gray-100">
              {staff.filter((person) => person.store_id === store.id).map((person) => (
                <div key={person.id} className={`py-2 ${person.is_active ? '' : 'opacity-40'}`}>
                  <div className="flex items-center justify-between gap-2">
                    {editing?.id === person.id ? (
                      <>
                        <input value={editing.name} onChange={(event) => setEditing({ id: person.id, name: event.target.value })} autoFocus
                          className="min-w-0 flex-1 rounded-lg border border-gray-200 px-2 py-1.5 text-base" />
                        <button onClick={() => editing.name.trim() && void update(person.id, { name: editing.name.trim() })} className="rounded-lg bg-blue-500 px-2.5 py-1.5 text-xs font-bold text-white">保存</button>
                      </>
                    ) : (
                      <>
                        <span className="text-sm text-gray-800">{person.name}</span>
                        <div className="flex shrink-0 gap-1">
                          <button onClick={() => setEditing({ id: person.id, name: person.name })} className="rounded-lg bg-blue-50 px-2 py-1 text-xs text-blue-700">名前変更</button>
                          <button onClick={() => void update(person.id, { is_active: !person.is_active })} className="rounded-lg bg-gray-100 px-2 py-1 text-xs text-gray-600">{person.is_active ? '外す' : '戻す'}</button>
                        </div>
                      </>
                    )}
                  </div>
                  {campaign && (() => {
                    const result = results.get(person.id)
                    const goal = goals.get(person.id) ?? 0
                    if (!result && !goal) return null
                    return (
                      <div className="mt-1">
                        <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-gray-600">
                          <span>予約 <b className="text-blue-700">{yen(result?.reserved ?? 0)}</b>（{result?.count ?? 0}件）</span>
                          <span className="text-green-700">お渡し済み {yen(result?.delivered ?? 0)}</span>
                          {goal > 0 && <b className="text-pink-700">{Math.round(((result?.reserved ?? 0) / goal) * 100)}%</b>}
                        </div>
                        {goal > 0 && <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100"><div className="h-full rounded-full bg-pink-500" style={{ width: `${Math.min(100, Math.round(((result?.reserved ?? 0) / goal) * 100))}%` }} /></div>}
                      </div>
                    )
                  })()}
                  {campaign && person.is_active && (
                    <label className="mt-1 flex items-center gap-2 text-xs text-gray-500">
                      目標
                      <input inputMode="numeric" value={goalDrafts[person.id] ?? (goals.get(person.id) ? String(goals.get(person.id)) : '')} placeholder="未設定"
                        onChange={(event) => setGoalDrafts((previous) => ({ ...previous, [person.id]: event.target.value }))}
                        onBlur={() => void saveGoal(person.id)} onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                        className="w-28 rounded-lg border border-pink-200 px-2 py-1 text-right text-base" />
                      円
                    </label>
                  )}
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

// 店舗スタッフ用の予約ページ（URL＋暗証番号）
function StoreAccess({ stores }: { stores: Store[] }) {
  const [rows, setRows] = useState<{ store_id: number; url_token: string; pin_hash: string | null }[]>([])
  const [viewToken, setViewToken] = useState('')
  const [pins, setPins] = useState<Record<number, string>>({})
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const origin = typeof window === 'undefined' ? '' : window.location.origin

  const load = useCallback(async () => {
    const [{ data, error: loadError }, viewResult] = await Promise.all([
      supabase.from('presale_store_access').select('store_id, url_token, pin_hash'),
      supabase.from('presale_view_access').select('url_token').maybeSingle(),
    ])
    if (loadError || viewResult.error) setError('読み込めませんでした。')
    setRows((data ?? []) as typeof rows)
    setViewToken((viewResult.data?.url_token as string | undefined) ?? '')
  }, [])

  useEffect(() => { void load() }, [load])

  async function savePin(storeId: number) {
    const pin = (pins[storeId] ?? '').trim()
    setError('')
    setMessage('')
    const { error: pinError } = await supabase.rpc('set_presale_pin', { p_store_id: storeId, p_pin: pin })
    if (pinError) { setError(pinError.message); return }
    setPins((previous) => ({ ...previous, [storeId]: '' }))
    setMessage('暗証番号を設定しました。スタッフに伝えてください。')
    await load()
  }

  async function resetUrl(storeId: number) {
    if (!confirm('この店舗のページのURLを作り直します。今のURLは使えなくなり、新しいURLをスタッフに伝え直す必要があります。よろしいですか？')) return
    const { error: resetError } = await supabase.rpc('reset_presale_url', { p_store_id: storeId })
    if (resetError) { setError(resetError.message); return }
    setMessage('URLを作り直しました。')
    await load()
  }

  async function resetViewUrl() {
    if (!confirm('「見るだけ」ページのURLを作り直します。今のURLは使えなくなり、新しいURLをスタッフに伝え直す必要があります。よろしいですか？')) return
    const { error: resetError } = await supabase.rpc('reset_presale_view_url')
    if (resetError) { setError(resetError.message); return }
    setMessage('「見るだけ」ページのURLを作り直しました。')
    await load()
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setMessage('URLをコピーしました。')
    } catch {
      setError('コピーできませんでした。URLを長押し（右クリック）してコピーしてください。')
    }
  }

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
      <p className="mb-3 text-xs text-gray-500">
        スタッフはこのURLを開いて暗証番号を入れると、<b>その店舗の先行予約だけ</b>を操作できます（在庫の画面には入れません）。
        暗証番号は4〜8桁の数字。設定した番号はここには表示されないので、控えておいてください。
      </p>
      {message && <p className="mb-2 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-700">{message}</p>}
      {error && <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
      <div className="mb-4 rounded-xl border border-pink-200 bg-pink-50/50 p-3">
        <p className="font-bold text-gray-800">見るだけのページ（スタッフ全員用）</p>
        <p className="mt-0.5 text-xs text-gray-500">URLだけで開けます（暗証番号なし）。予約の入力・修正はできません。企画を選んで、店舗ごとの「スタッフの目標と予約金額」と「予約一覧（お勧めした人で絞り込み）」が見られます。新しい企画も自動で選べるようになるので、URLは毎回同じです。</p>
        {viewToken && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-lg bg-white px-2 py-1.5 text-xs text-gray-700">{`${origin}/yoyaku-view/${viewToken}`}</code>
            <button onClick={() => void copy(`${origin}/yoyaku-view/${viewToken}`)} className="shrink-0 rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700">コピー</button>
            <button onClick={() => void resetViewUrl()} className="shrink-0 rounded-lg bg-gray-100 px-3 py-1.5 text-xs text-gray-600">URLを作り直す</button>
          </div>
        )}
      </div>
      <p className="mb-1 text-sm font-bold text-gray-800">入力用のページ（店舗の代表用・暗証番号つき）</p>
      <div className="divide-y divide-gray-100">
        {stores.map((store) => {
          const row = rows.find((item) => item.store_id === store.id)
          const url = row ? `${origin}/yoyaku/${row.url_token}` : ''
          return (
            <div key={store.id} className="py-3">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="font-bold text-gray-800">{store.name}</span>
                <span className={`text-xs ${row?.pin_hash ? 'text-green-700' : 'text-amber-600'}`}>{row?.pin_hash ? '暗証番号：設定済み' : '暗証番号：未設定（まだ入れません）'}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-lg bg-gray-50 px-2 py-1.5 text-xs text-gray-700">{url}</code>
                <button onClick={() => void copy(url)} className="shrink-0 rounded-lg bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700">コピー</button>
                <button onClick={() => void resetUrl(store.id)} className="shrink-0 rounded-lg bg-gray-100 px-3 py-1.5 text-xs text-gray-600">URLを作り直す</button>
              </div>
              <div className="mt-2 flex items-center gap-2 text-sm">
                <input type="password" inputMode="numeric" autoComplete="new-password" value={pins[store.id] ?? ''} placeholder="新しい暗証番号"
                  onChange={(event) => setPins((previous) => ({ ...previous, [store.id]: event.target.value }))}
                  className="w-40 rounded-lg border border-gray-200 px-3 py-1.5 text-base" />
                <button onClick={() => void savePin(store.id)} disabled={!(pins[store.id] ?? '').trim()} className="rounded-lg bg-pink-500 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40">設定する</button>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
