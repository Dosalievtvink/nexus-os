import { notFound } from 'next/navigation'
import { activeModules } from '@nexus/core'
import Console from '@/components/console'

export default async function Page({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params
  if (!activeModules.some((m) => m.routes.includes('/' + section))) notFound()
  return <Console section={section} />
}
