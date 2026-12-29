import { z } from 'zod'

const weekSeconds = 7 * 24 * 60 * 60
const ownerClaims = z.object({
  aal: z.literal('aal2'),
  amr: z.array(z.object({ method: z.string(), timestamp: z.number().int() })),
})

// Expects claims from a token already verified by the auth provider.
export function ownerSessionWindow(input: unknown, expiresIn: number, now = Math.floor(Date.now() / 1000)) {
  const claims = ownerClaims.safeParse(input)
  if (!claims.success || !Number.isFinite(expiresIn) || expiresIn <= 0) return null
  const verifiedAt = Math.max(0, ...claims.data.amr.filter((factor) => factor.method === 'totp').map((factor) => factor.timestamp))
  const remaining = verifiedAt + weekSeconds - now
  if (!verifiedAt || verifiedAt > now + 60 || remaining <= 0) return null
  return { maxAge: Math.min(3600, Math.floor(expiresIn), remaining), refreshMaxAge: Math.min(weekSeconds, remaining) }
}
