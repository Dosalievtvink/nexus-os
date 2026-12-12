import { Suspense } from 'react'
import Console from '@/components/console'
import './activity.css'

export default function Page() {
  return (
    <Suspense fallback={<p role="status">Загрузка истории…</p>}>
      <Console section="interactions" />
    </Suspense>
  )
}
