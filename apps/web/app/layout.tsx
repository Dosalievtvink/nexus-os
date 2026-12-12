import type { Metadata } from 'next'
import '@fontsource-variable/inter'
import '@fontsource-variable/space-grotesk'
import '@fontsource-variable/jetbrains-mono'
import './style.css'

export const metadata: Metadata = {
  title: 'NEXUS OS · Command Center',
  robots: { index: false, follow: false },
  description: 'Персональная инженерная среда NEXUS OS',
}
export default function Root({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  )
}
