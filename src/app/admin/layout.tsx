import AdminNav from '@/components/AdminNav'

// 本部のページ共通：一番上に各ページへのボタンを出す
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <AdminNav />
      {children}
    </>
  )
}
