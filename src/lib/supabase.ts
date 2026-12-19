import { createClient, processLock } from '@supabase/supabase-js'

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

// ログインの確認で使う鍵（ロック）は、ブラウザ全体ではなくこのページの中だけで取る。
// ブラウザ全体のロックだと、スマホで裏に回したタブなどが鍵を持ったままになり、「ログインを確認しています」のまま止まることがある
export const supabase = createClient(url, key, { auth: { lock: processLock } })

export type Store = { id: number; name: string; sort_order: number }
export type Category = { id: number; name: string; sort_order: number }
export type Product = {
  id: number
  category_id: number
  brand: string | null
  name: string
  required_qty: number
  sort_order: number
}
export type UsageLog = {
  id: number
  store_id: number
  product_id: number
  date: string
  quantity: number
}
