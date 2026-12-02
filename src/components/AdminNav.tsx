'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

const LINKS: [string, string][] = [
  ['/admin', '管理トップ'],
  ['/admin/operations', '入出庫'],
  ['/admin/orders', '発注リスト'],
  ['/admin/products', '商品管理'],
  ['/admin/staff-purchases', 'スタッフ購入'],
  ['/admin/presale', '先行予約'],
  ['/admin/monthly', '月別まとめ'],
  ['/admin/report', '月次レポート'],
  ['/admin/closing', '月締め'],
]

// 本部のページの一番上に、いつも各ページへのボタンを出す（毎回「管理へ戻る」を押さなくて済むように）
// 管理トップにはもとからボタンが並んでいるので出さない
export default function AdminNav() {
  const pathname = usePathname()
  if (pathname === '/admin') return null
  return (
    <nav className="border-b border-gray-200 bg-white">
      <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-3 py-2">
        {LINKS.map(([href, label]) => {
          const active = href === '/admin' ? false : pathname.startsWith(href)
          return (
            <Link key={href} href={href}
              className={`shrink-0 rounded-lg px-3 py-1.5 text-sm font-bold ${active ? 'bg-blue-600 text-white' : href === '/admin' ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>
              {label}
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
