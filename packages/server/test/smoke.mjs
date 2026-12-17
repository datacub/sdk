// The same script under Node and Bun (bun run smoke), against the built package and a mock
// capture server passed as `fetch`. It exits non-zero when anything differs from what is expected.
import { Datacub } from '@datacub/server'

const runtime =
  typeof Bun !== 'undefined'
    ? `bun ${Bun.version}`
    : typeof Deno !== 'undefined'
      ? `deno ${Deno.version.deno}`
      : `node ${process.versions.node}`

const definitions = {
  flags: [
    {
      key: 'new_checkout',
      algo: 2,
      rollout: 100,
      variants: null,
      payload: { color: 'green' },
      rules: null,
    },
    {
      key: 'pricing_page',
      algo: 2,
      rollout: 100,
      variants: [
        { key: 'monthly', weight: 50 },
        { key: 'yearly', weight: 50, payload: { discount: 20 } },
      ],
      payload: null,
      rules: [{ type: 'person', property: 'plan', op: 'eq', values: ['pro'] }],
    },
  ],
  experiments: [
    {
      key: 'checkout',
      id: '11111111-1111-4111-8111-111111111111',
      algo: 2,
      variants: [
        { key: 'A', weight: 50 },
        { key: 'B', weight: 50 },
      ],
      rules: null,
    },
  ],
}

const batches = []
const mock = async (url, init) => {
  if (url.endsWith('/v1/flags/definitions'))
    return Response.json(definitions, { headers: { etag: '"v1"' } })
  const body = JSON.parse(init.body)
  batches.push({ auth: init.headers.authorization.slice(0, 12), ...body })
  return Response.json({ accepted: body.events.length, durable: 'stored', rejected: [] })
}

const errors = []
const datacub = new Datacub({
  secretKey: `sk_live_${'a'.repeat(40)}`,
  fetch: mock,
  onError: (e) => errors.push(e.message),
})

// PostHog-style server code
datacub.capture({
  distinctId: 'u_123',
  event: 'subscription_created',
  properties: { plan: 'pro' },
  idempotencyKey: 'sub_123',
})
const user = { distinctId: 'u_123', personProperties: { plan: 'pro' } }
const result = {
  runtime,
  isFeatureEnabled: await datacub.isFeatureEnabled('new_checkout', user.distinctId),
  getFeatureFlagPayload: await datacub.getFeatureFlagPayload('new_checkout', user.distinctId),
  getFeatureFlag: await datacub.getFeatureFlag('pricing_page', user.distinctId, user),
  getAllFlags: await datacub.getAllFlags(user.distinctId, user),
  getExperiment: await datacub.getExperiment('checkout', user.distinctId),
  getBootstrap: await datacub.getBootstrap(user.distinctId, user),
}
await datacub.shutdown()
result.sent = batches.flatMap((b) =>
  b.events.map((e) => `${b.auth}… ${e.event} ${e.uuid} user_id=${e.user_id}`),
)
result.errors = errors
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)

const expected = {
  isFeatureEnabled: true,
  getFeatureFlagPayload: { color: 'green' },
  getFeatureFlag: 'yearly',
  getAllFlags: { new_checkout: true, pricing_page: 'yearly' },
  getExperiment: 'A',
  getBootstrap: {
    distinctId: 'u_123',
    flags: { new_checkout: true, pricing_page: 'yearly' },
    payloads: { new_checkout: { color: 'green' }, pricing_page: { discount: 20 } },
    experiments: { checkout: 'A' },
  },
  sent: [
    'Bearer sk_li… subscription_created 10b82cb9-043e-5abf-a32a-74d7e5c369ff user_id=u_123',
    `Bearer sk_li… $experiment_exposure ${batches[0]?.events[1]?.uuid} user_id=u_123`,
  ],
  errors: [],
}
for (const [k, v] of Object.entries(expected))
  if (JSON.stringify(result[k]) !== JSON.stringify(v)) {
    process.stderr.write(
      `${runtime}: ${k} is ${JSON.stringify(result[k])}, expected ${JSON.stringify(v)}\n`,
    )
    process.exit(1)
  }
process.stdout.write(`${runtime}: ok\n`)
