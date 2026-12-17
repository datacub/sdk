// Compiled by `bun run typecheck` (strict tsc), never run: the README's calls must typecheck.
import { type Bootstrap, Datacub } from '../src/index.ts'

const datacub = new Datacub({ secretKey: process.env.DATACUB_SECRET_KEY })
// @ts-expect-error the key may be undefined (reported through onError), but not left out
new Datacub({})

datacub.capture({ distinctId: 'u_1', event: 'subscription_created', idempotencyKey: 'sub_1' })
const on: boolean = await datacub.isFeatureEnabled('new_checkout', 'u_1', {
  personProperties: { plan: 'pro' },
  groupProperties: { company: { seats: 12 } },
})
const bootstrap: Bootstrap = await datacub.getBootstrap('u_1')
export const used = [on, bootstrap]
await datacub.shutdown()
