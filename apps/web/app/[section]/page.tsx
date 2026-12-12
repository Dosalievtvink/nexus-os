import { notFound } from 'next/navigation'
import Console from '@/components/console'

export default async function Page({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params
  if (!['dashboard', 'catalog', 'events', 'settings'].includes(section)) notFound()
  return <Console section={section} />
}
