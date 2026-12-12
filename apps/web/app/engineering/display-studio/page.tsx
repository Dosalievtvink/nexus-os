import { Suspense } from 'react'
import Console from '@/components/console'

export default function Page() {
  return (
    <Suspense fallback={<p role="status">Загрузка Display Studio…</p>}>
      <Console section="engineering" />
    </Suspense>
  )
}
