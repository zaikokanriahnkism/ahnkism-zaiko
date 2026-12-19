import { supabase } from '@/lib/supabase'

export type UserProfile = {
  user_id: string
  login_id: string
  role: 'hq' | 'store'
  store_id: number | null
  display_name: string
}

const LOGIN_EMAILS: Record<string, string> = {
  honbu: 'honbu@ahnkism-zaiko.jp',
  labo: 'labo@ahnkism-zaiko.jp',
  nit: 'nit@ahnkism-zaiko.jp',
  elu: 'elu@ahnkism-zaiko.jp',
}

export function emailForLoginId(loginId: string) {
  return LOGIN_EMAILS[loginId.trim().toLocaleLowerCase()] ?? null
}

// 端末に残っているログイン（セッション）から確認する。毎回サーバーに問い合わせないので、通信が遅くても早く開く
// （データの読み書きはサーバー側で権限を確かめるので、ここで問い合わせなくても安全）
export async function getCurrentProfile() {
  const { data: sessionData } = await supabase.auth.getSession()
  const user = sessionData.session?.user
  if (!user) return null

  const { data } = await supabase
    .from('user_profiles')
    .select('*')
    .eq('user_id', user.id)
    .single()

  return (data as UserProfile | null) ?? null
}
