import { Suspense } from 'react'
import Console from '@/components/console'
import '@xyflow/react/dist/style.css'
import './graph.css'

export default function GraphPage() {
  return (
    <Suspense fallback={<p role="status">Загрузка графа…</p>}>
      <Console section="graph" />
    </Suspense>
  )
}
