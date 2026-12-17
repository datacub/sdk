import { afterEach, describe, expect, test } from 'bun:test'
import { Datacub, type DatacubOptions, VERSION } from './index.ts'

const KEY = `sk_live_${'A1b2C3d4E5'.repeat(4)}`
const ANON = 'a0000000-0000-4000-8000-000000000001'
const EXP = '11111111-1111-4111-8111-111111111111'
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

type Call = { url: string; init: RequestInit; body: Record<string, unknown> | null }
type Reply = Response | Error | ((c: Call) => Response)

const defs = {
  flags: [
    { key: 'on', algo: 2, rollout: 100, variants: null, payload: { c: 'green' }, rules: null },
    { key: 'off', algo: 2, rollout: 0, variants: null, payload: null, rules: null },
    // u_1 is in the first 12% of f2:new_checkout (bucket 1165)
    { key: 'new_checkout', algo: 2, rollout: 12, variants: null, payload: null, rules: null },
    // u_1 lands on c (v2:v bucket 6647), u_2 on a (547)
    {
      key: 'v',
      algo: 2,
      rollout: 100,
      variants: [
        { key: 'a', weight: 10, payload: 'pa' },
        { key: 'b', weight: 20 },
        { key: 'c', weight: 70, payload: { n: 3 } },
      ],
      payload: null,
      rules: null,
    },
    { key: 'old', algo: 1, rollout: 100, variants: null, payload: null, rules: null },
    {
      key: 'pro_only',
      algo: 2,
      rollout: 100,
      variants: null,
      payload: null,
      rules: [{ type: 'person', property: 'plan', op: 'eq', values: ['pro'] }],
    },
  ],
  experiments: [
    // u_1 is A (e2 bucket 1588), u_2 B (4715), u_3 C (9939)
    {
      key: 'exp',
      id: EXP,
      algo: 2,
      variants: [
        { key: 'A', weight: 34 },
        { key: 'B', weight: 33 },
        { key: 'C', weight: 33 },
      ],
      rules: null,
    },
    {
      key: 'exp_pro',
      id: '22222222-2222-4222-8222-222222222222',
      algo: 2,
      variants: [
        { key: 'control', weight: 0 },
        { key: 'test', weight: 100 },
      ],
      rules: [{ type: 'person', property: 'plan', op: 'eq', values: ['pro'] }],
    },
    {
      key: 'exp_old',
      id: EXP,
      algo: 1,
      variants: [
        { key: 'A', weight: 50 },
        { key: 'B', weight: 50 },
      ],
      rules: null,
    },
  ],
}

const ok = () => Response.json({ accepted: 1, durable: 'stored', rejected: [] })

// A mock capture server: batches get the queued replies (then 200), definitions get `defs`.
function server(replies: Reply[] = [], flags: Reply[] = []) {
  const calls: Call[] = []
  const fetch = async (url: string, init: RequestInit) => {
    const c: Call = { url, init, body: init.body ? JSON.parse(init.body as string) : null }
    calls.push(c)
    const r = (url.endsWith('/v1/flags/definitions') ? flags.shift() : replies.shift()) ?? null
    if (r instanceof Error) throw r
    if (typeof r === 'function') return r(c)
    if (r) return r
    return url.endsWith('/v1/flags/definitions')
      ? Response.json(defs, { headers: { etag: '"d1"' } })
      : ok()
  }
  const batches = () => calls.filter((c) => c.url.endsWith('/v1/batch'))
  const events = () => batches().flatMap((c) => c.body?.events as Record<string, unknown>[])
  return { calls, fetch, batches, events }
}

function client(s: ReturnType<typeof server>, o: Partial<DatacubOptions> = {}) {
  const errors: string[] = []
  const dc = new Datacub({
    secretKey: KEY,
    fetch: s.fetch,
    flushIntervalMs: 60_000,
    onError: (e) => errors.push(e.message),
    ...o,
  })
  return { dc, errors }
}

// retries wait without waiting: every delay is recorded, then runs at once
const realTimeout = globalThis.setTimeout
let delays: number[] = []
function instantTimers() {
  delays = []
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    delays.push(ms ?? 0)
    return realTimeout(fn, 0)
  }) as typeof setTimeout
}
afterEach(() => {
  globalThis.setTimeout = realTimeout
})

describe('capture and delivery', () => {
  test('a batch has the contract shape', async () => {
    const s = server()
    const { dc, errors } = client(s, { host: 'https://in.example.test//' })
    dc.capture({
      distinctId: 'u_123',
      event: 'subscription_created',
      properties: { plan: 'pro' },
      timestamp: '2026-12-17T09:59:58.120Z',
      anonId: ANON,
      consentBasis: 'contract',
    })
    await dc.flush()
    const [b] = s.batches()
    expect(b?.url).toBe('https://in.example.test/v1/batch')
    expect(b?.init.method).toBe('POST')
    expect(new Headers(b?.init.headers).get('authorization')).toBe(`Bearer ${KEY}`)
    expect(Object.keys(b?.body ?? {})).toEqual(['sent_at', 'lib', 'events'])
    expect(b?.body?.lib).toEqual({ name: '@datacub/server', version: VERSION })
    expect(typeof b?.body?.sent_at).toBe('string')
    const [e] = s.events()
    expect(e).toEqual({
      uuid: expect.stringMatching(UUID4),
      event: 'subscription_created',
      timestamp: '2026-12-17T09:59:58.120Z',
      user_id: 'u_123',
      anon_id: ANON,
      properties: { plan: 'pro' },
      consent_basis: 'contract',
    })
    expect(errors).toEqual([])
  })

  test('defaults: no anon id, no consent basis, timestamp now, empty properties', async () => {
    const s = server()
    const { dc } = client(s)
    const before = Date.now()
    dc.capture({ distinctId: 42, event: 'x' })
    await dc.flush()
    const [e] = s.events()
    expect(e?.user_id).toBe('42')
    expect(e?.anon_id).toBeNull()
    expect(e?.consent_basis).toBeNull()
    expect(e?.properties).toEqual({})
    expect(Date.parse(e?.timestamp as string)).toBeGreaterThanOrEqual(before)
  })

  test('properties are copied when captured', async () => {
    const s = server()
    const { dc } = client(s)
    const props = { plan: 'pro', at: new Date('2026-12-17T00:00:00Z') }
    dc.capture({ distinctId: 'u', event: 'x', properties: props })
    props.plan = 'changed'
    await dc.flush()
    expect(s.events()[0]?.properties).toEqual({ plan: 'pro', at: '2026-12-17T00:00:00.000Z' })
  })

  test('flushAt sends a batch without waiting', async () => {
    const s = server()
    const { dc } = client(s, { flushAt: 3 })
    dc.capture({ distinctId: 'u', event: 'a' })
    dc.capture({ distinctId: 'u', event: 'b' })
    await Bun.sleep(5)
    expect(s.batches()).toHaveLength(0)
    dc.capture({ distinctId: 'u', event: 'c' })
    await Bun.sleep(5)
    expect(s.batches()).toHaveLength(1)
    expect(s.events().map((e) => e.event)).toEqual(['a', 'b', 'c'])
  })

  test('flushIntervalMs sends what waits', async () => {
    const s = server()
    const { dc } = client(s, { flushIntervalMs: 20 })
    dc.capture({ distinctId: 'u', event: 'a' })
    expect(s.batches()).toHaveLength(0)
    await Bun.sleep(60)
    expect(s.batches()).toHaveLength(1)
  })

  test('batches hold at most 100 events, sent in order', async () => {
    const s = server()
    const { dc } = client(s, { flushAt: 100 })
    for (let i = 0; i < 250; i++) dc.capture({ distinctId: 'u', event: `e${i}` })
    await dc.flush()
    expect(s.batches().map((b) => (b.body?.events as unknown[] | undefined)?.length)).toEqual([
      100, 100, 50,
    ])
    expect(s.events().map((e) => e.event)).toEqual(Array.from({ length: 250 }, (_, i) => `e${i}`))
  })

  test('a batch stays under the 512 KB body cap', async () => {
    const s = server()
    const { dc } = client(s, { flushAt: 100 })
    const big = 'x'.repeat(100_000)
    for (let i = 0; i < 12; i++) dc.capture({ distinctId: 'u', event: 'big', properties: { big } })
    await dc.flush()
    for (const b of s.batches())
      expect(new TextEncoder().encode(b.init.body as string).length).toBeLessThan(512 * 1024)
    expect(s.events()).toHaveLength(12)
  })

  test('shutdown sends what waits, and later captures are dropped', async () => {
    const s = server()
    const { dc, errors } = client(s)
    dc.capture({ distinctId: 'u', event: 'a' })
    await dc.shutdown()
    expect(s.events()).toHaveLength(1)
    dc.capture({ distinctId: 'u', event: 'b' })
    await dc.flush()
    expect(s.events()).toHaveLength(1)
    expect(errors).toEqual(['capture: capture after shutdown()'])
  })

  test('concurrent flushes send each event once', async () => {
    const s = server()
    const { dc } = client(s)
    for (let i = 0; i < 5; i++) dc.capture({ distinctId: 'u', event: `e${i}` })
    await Promise.all([dc.flush(), dc.flush(), dc.flush()])
    expect(s.events()).toHaveLength(5)
  })
})

describe('consent', () => {
  test('consentBasis in the options goes on every event, exposures included', async () => {
    const s = server()
    const { dc } = client(s, { consentBasis: 'legitimate_interest' })
    dc.capture({ distinctId: 'u_1', event: 'a' })
    dc.capture({ distinctId: 'u_1', event: 'b', consentBasis: 'consent' })
    dc.capture({ distinctId: 'u_1', event: 'c', consentBasis: null })
    await dc.getExperiment('exp', 'u_1')
    dc.captureExposure('exp', 'u_2')
    await dc.flush()
    expect(s.events().map((e) => [e.event, e.consent_basis])).toEqual([
      ['a', 'legitimate_interest'],
      ['b', 'consent'],
      ['c', null],
      ['$experiment_exposure', 'legitimate_interest'],
      ['$experiment_exposure', 'legitimate_interest'],
    ])
  })

  test('a bad default is reported and ignored', async () => {
    const s = server()
    const { dc, errors } = client(s, { consentBasis: 'yes' as never })
    dc.capture({ distinctId: 'u_1', event: 'a' })
    await dc.flush()
    expect(s.events()[0]?.consent_basis).toBeNull()
    expect(errors).toEqual(['bad consentBasis, ignored'])
  })
})

describe('idempotency', () => {
  test('idempotencyKey gives the UUIDv5 of event:key in the datacub namespace', async () => {
    // pinned with python: uuid.uuid5(UUID('5b2f7d0e-3c1a-4e8b-9f6d-2a7c1e0b9d43'), name)
    const s = server()
    const { dc } = client(s)
    dc.capture({ distinctId: 'u', event: 'subscription_created', idempotencyKey: 'sub_123' })
    dc.capture({ distinctId: 'other', event: 'subscription_created', idempotencyKey: 'sub_123' })
    dc.capture({ distinctId: 'u', event: 'invoice_paid', idempotencyKey: 'in_42' })
    await dc.flush()
    expect(s.events().map((e) => e.uuid)).toEqual([
      '10b82cb9-043e-5abf-a32a-74d7e5c369ff',
      '10b82cb9-043e-5abf-a32a-74d7e5c369ff',
      'd3e0a5c1-a4ee-55eb-8e84-817aa557aad3',
    ])
  })

  test('an explicit uuid wins; otherwise a fresh v4 each time', async () => {
    const s = server()
    const { dc } = client(s)
    const uuid = '0f8c2c4e-6d0a-4b8e-9c1d-3e2f1a0b9c8d'
    dc.capture({ distinctId: 'u', event: 'a', uuid, idempotencyKey: 'k' })
    dc.capture({ distinctId: 'u', event: 'a' })
    dc.capture({ distinctId: 'u', event: 'a' })
    await dc.flush()
    const [a, b, c] = s.events().map((e) => e.uuid as string)
    expect(a).toBe(uuid)
    expect(b).toMatch(UUID4)
    expect(c).toMatch(UUID4)
    expect(b).not.toBe(c)
  })
})

describe('retries', () => {
  const unavailable = () => new Response('{"error":"unavailable"}', { status: 503 })

  test('503 then 200: retried with the same body uuids, full jitter under 1, 2 s', async () => {
    instantTimers()
    const s = server([unavailable(), new Error('ECONNRESET'), ok()])
    const { dc, errors } = client(s)
    dc.capture({ distinctId: 'u', event: 'a' })
    dc.capture({ distinctId: 'u', event: 'b', idempotencyKey: 'k' })
    await dc.flush()
    const sent = s
      .batches()
      .map((b) => (b.body?.events as { uuid: string }[] | undefined)?.map((e) => e.uuid))
    expect(sent).toHaveLength(3)
    expect(sent[1]).toEqual(sent[0] as string[])
    expect(sent[2]).toEqual(sent[0] as string[])
    const backoff = delays.filter((d) => d !== 60_000)
    expect(backoff).toHaveLength(2)
    expect(backoff[0]).toBeLessThan(1000)
    expect(backoff[1]).toBeLessThan(2000)
    expect(errors).toEqual([])
  })

  test('429 honours Retry-After', async () => {
    instantTimers()
    const limited = new Response('', { status: 429, headers: { 'retry-after': '7' } })
    const s = server([limited, ok()])
    const { dc } = client(s)
    dc.capture({ distinctId: 'u', event: 'a' })
    await dc.flush()
    expect(s.batches()).toHaveLength(2)
    expect(delays.filter((d) => d !== 60_000)).toEqual([7000])
  })

  test('at most 3 retries, then the batch is dropped and reported', async () => {
    instantTimers()
    const s = server(Array.from({ length: 9 }, unavailable))
    const { dc, errors } = client(s)
    dc.capture({ distinctId: 'u', event: 'a' })
    await dc.flush()
    expect(s.batches()).toHaveLength(4)
    expect(errors).toEqual(['1 events dropped after 3 retries'])
  })

  test('a 400 is dropped at once, not retried', async () => {
    const s = server([new Response('{"error":"schema"}', { status: 400 })])
    const { dc, errors } = client(s)
    dc.capture({ distinctId: 'u', event: 'a' })
    await dc.flush()
    expect(s.batches()).toHaveLength(1)
    expect(errors).toEqual(['1 events dropped: HTTP 400 {"error":"schema"}'])
  })

  test('rejected events in a 200 are reported, not retried', async () => {
    const s = server([
      Response.json({
        accepted: 0,
        rejected: [{ reason: 'consent_missing' }, { reason: 'too_old' }],
      }),
    ])
    const { dc, errors } = client(s)
    dc.capture({ distinctId: 'u', event: 'a' })
    dc.capture({ distinctId: 'u', event: 'b' })
    await dc.flush()
    expect(s.batches()).toHaveLength(1)
    expect(errors).toEqual(['2 events rejected: consent_missing, too_old'])
  })

  for (const status of [401, 403])
    test(`${status}: sending stops, reported once`, async () => {
      const s = server([new Response('{"error":"invalid_key"}', { status })])
      const { dc, errors } = client(s)
      dc.capture({ distinctId: 'u', event: 'a' })
      dc.capture({ distinctId: 'u', event: 'b' })
      await dc.flush()
      dc.capture({ distinctId: 'u', event: 'c' })
      await dc.flush()
      expect(s.batches()).toHaveLength(1)
      expect(errors).toEqual([`key refused (${status}), sending stopped`])
    })
})

describe('never throws', () => {
  test('bad captures are reported and dropped', async () => {
    const s = server()
    const { dc, errors } = client(s)
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    const bad = [
      null,
      {},
      { distinctId: 'u' },
      { distinctId: 'u', event: '  ' },
      { event: 'a' },
      { distinctId: '', event: 'a' },
      { distinctId: 'x'.repeat(129), event: 'a' },
      { distinctId: 'u', event: 'a', anonId: 'not-a-uuid' },
      { distinctId: 'u', event: 'a', uuid: 'nope' },
      { distinctId: 'u', event: 'a', idempotencyKey: 5 },
      { distinctId: 'u', event: 'a', consentBasis: 'yes' },
      { distinctId: 'u', event: 'a', timestamp: 'yesterday' },
      { distinctId: 'u', event: 'a', properties: [1] },
      { distinctId: 'u', event: 'a', properties: cycle },
      { distinctId: 'u', event: 'a', properties: { n: 10n } },
      { distinctId: 'u', event: 'a', properties: { big: 'x'.repeat(600_000) } },
    ]
    for (const b of bad) expect(() => dc.capture(b as never)).not.toThrow()
    dc.capture({ anonId: ANON, event: 'anon_only' })
    await dc.flush()
    expect(errors).toHaveLength(bad.length)
    expect(errors.every((e) => e.startsWith('capture: '))).toBe(true)
    expect(s.events().map((e) => e.event)).toEqual(['anon_only'])
  })

  test('a throwing fetch, a throwing onError and a bad key never throw', async () => {
    const boom = () => {
      throw new Error('boom')
    }
    const dc = new Datacub({ secretKey: KEY, fetch: boom, onError: boom, flagsRefreshMs: 0 })
    dc.capture({ distinctId: 'u', event: 'a' })
    instantTimers()
    await expect(dc.flush()).resolves.toBeUndefined()
    expect(await dc.getFeatureFlag('on', 'u')).toBe(false)
    expect(await dc.getExperiment('exp', 'u')).toBe('A')
    expect(await dc.getBootstrap('u')).toEqual({
      distinctId: 'u',
      flags: {},
      payloads: {},
      experiments: {},
    })

    const s = server()
    const errors: string[] = []
    const bad = new Datacub({
      secretKey: 'phc_public',
      fetch: s.fetch,
      onError: (e) => errors.push(e.message),
    })
    bad.capture({ distinctId: 'u', event: 'a' })
    await bad.flush()
    expect(await bad.isFeatureEnabled('on', 'u')).toBe(false)
    expect(s.calls).toHaveLength(0)
    expect(errors).toEqual(['secretKey must be a datacub server key (sk_live_ and 40 characters)'])
  })

  test('malformed definitions give defaults', async () => {
    for (const body of ['not json', '{"flags":"x","experiments":5}', '{"flags":[null]}']) {
      const s = server([], [new Response(body, { status: 200 })])
      const { dc } = client(s)
      expect(await dc.getFeatureFlag('on', 'u')).toBe(false)
      expect(await dc.getFeatureFlagPayload('on', 'u')).toBeNull()
      expect(await dc.getAllFlags('u')).toEqual({})
      expect(await dc.getExperiment('exp', 'u')).toBe('A')
    }
  })
})

describe('flags', () => {
  test('the definitions request', async () => {
    const s = server()
    const { dc } = client(s)
    await dc.isFeatureEnabled('on', 'u_1')
    const [c] = s.calls
    expect(c?.url).toBe('https://in.datacub.to/v1/flags/definitions')
    expect(new Headers(c?.init.headers).get('authorization')).toBe(`Bearer ${KEY}`)
  })

  test('evaluated locally: one request for many calls', async () => {
    const s = server()
    const { dc } = client(s)
    const [a, b, c] = await Promise.all([
      dc.isFeatureEnabled('on', 'u_1'),
      dc.isFeatureEnabled('off', 'u_1'),
      dc.getFeatureFlag('new_checkout', 'u_1'),
    ])
    expect([a, b, c]).toEqual([true, false, true])
    expect(await dc.getFeatureFlag('new_checkout', 'u_2')).toBe(false) // 6425
    expect(s.calls).toHaveLength(1)
  })

  test('variants and payloads', async () => {
    const { dc } = client(server())
    expect(await dc.getFeatureFlag('v', 'u_1')).toBe('c')
    expect(await dc.isFeatureEnabled('v', 'u_1')).toBe(true)
    expect(await dc.getFeatureFlagPayload('v', 'u_1')).toEqual({ n: 3 })
    expect(await dc.getFeatureFlag('v', 'u_2')).toBe('a')
    expect(await dc.getFeatureFlagPayload('v', 'u_2')).toBe('pa')
    expect(await dc.getFeatureFlagPayload('on', 'u_1')).toEqual({ c: 'green' })
    expect(await dc.getFeatureFlagPayload('off', 'u_1')).toBeNull()
  })

  test('unknown keys: false, null, A', async () => {
    const { dc } = client(server())
    expect(await dc.isFeatureEnabled('nope', 'u_1')).toBe(false)
    expect(await dc.getFeatureFlag('nope', 'u_1')).toBe(false)
    expect(await dc.getFeatureFlagPayload('nope', 'u_1')).toBeNull()
    expect(await dc.getExperiment('nope', 'u_1')).toBe('A')
  })

  test('person and group properties feed the rules', async () => {
    const { dc } = client(server())
    expect(await dc.isFeatureEnabled('pro_only', 'u_1')).toBe(false)
    expect(
      await dc.isFeatureEnabled('pro_only', 'u_1', { personProperties: { plan: 'pro' } }),
    ).toBe(true)
  })

  test('algo 1 needs the anon id; algo 2 buckets by the user id', async () => {
    const { dc } = client(server())
    expect(await dc.isFeatureEnabled('old', 'u_1')).toBe(false)
    expect(await dc.isFeatureEnabled('old', 'u_1', { anonId: ANON })).toBe(true)
    // the same anon id does not move an algo 2 answer: u_1 is in, u_2 is out, either way
    expect(await dc.getFeatureFlag('new_checkout', 'u_1', { anonId: ANON })).toBe(true)
    expect(await dc.getFeatureFlag('new_checkout', 'u_2', { anonId: ANON })).toBe(false)
  })

  test('getAllFlags lists only the flags that are on', async () => {
    const { dc } = client(server())
    expect(await dc.getAllFlags('u_1')).toEqual({ on: true, new_checkout: true, v: 'c' })
    expect(
      await dc.getAllFlags('u_2', { anonId: ANON, personProperties: { plan: 'pro' } }),
    ).toEqual({ on: true, v: 'a', old: true, pro_only: true })
  })

  test('ETag: 304 keeps the definitions; a failure keeps the last good answer', async () => {
    const s = server(
      [],
      [
        Response.json(defs, { headers: { etag: '"d1"' } }),
        new Response(null, { status: 304 }),
        new Response('down', { status: 500 }),
        new Error('ECONNREFUSED'),
        Response.json({ flags: [], experiments: [] }, { headers: { etag: '"d2"' } }),
      ],
    )
    const { dc, errors } = client(s, { flagsRefreshMs: 0 })
    const headers = () =>
      s.calls.map((c) => (c.init.headers as Record<string, string>)['if-none-match'] ?? null)
    expect(await dc.isFeatureEnabled('on', 'u')).toBe(true)
    // stale answers come at once; the refresh runs behind them
    for (let i = 0; i < 3; i++) {
      expect(await dc.isFeatureEnabled('on', 'u')).toBe(true)
      await Bun.sleep(1)
    }
    expect(headers()).toEqual([null, '"d1"', '"d1"', '"d1"'])
    expect(errors).toEqual(['flag definitions: HTTP 500', 'flag definitions: ECONNREFUSED'])
    await dc.isFeatureEnabled('on', 'u')
    await Bun.sleep(1)
    expect(await dc.isFeatureEnabled('on', 'u')).toBe(false)
  })

  test('no definitions yet and the first fetch failed: defaults, retried soon', async () => {
    const s = server([], [new Response('down', { status: 503 })])
    const { dc, errors } = client(s)
    expect(await dc.isFeatureEnabled('on', 'u')).toBe(false)
    expect(await dc.getExperiment('exp', 'u')).toBe('A')
    expect(s.calls).toHaveLength(1)
    expect(errors).toEqual(['flag definitions: HTTP 503'])
  })

  test('refreshed after flagsRefreshMs', async () => {
    const s = server()
    const { dc } = client(s, { flagsRefreshMs: 30 })
    await dc.isFeatureEnabled('on', 'u')
    await dc.isFeatureEnabled('on', 'u')
    expect(s.calls).toHaveLength(1)
    await Bun.sleep(40)
    await dc.isFeatureEnabled('on', 'u')
    expect(s.calls).toHaveLength(2)
  })
})

describe('experiments', () => {
  const exposures = (s: ReturnType<typeof server>) =>
    s.events().filter((e) => e.event === '$experiment_exposure')

  test('variant by weight, one exposure per experiment and user in a process', async () => {
    const s = server()
    const { dc } = client(s)
    expect(await dc.getExperiment('exp', 'u_1')).toBe('A')
    expect(await dc.getExperiment('exp', 'u_1')).toBe('A')
    expect(await dc.getExperiment('exp', 'u_2')).toBe('B')
    expect(await dc.getExperiment('exp', 'u_3')).toBe('C')
    await dc.flush()
    expect(exposures(s).map((e) => [e.user_id, e.properties])).toEqual([
      ['u_1', { $experiment_id: EXP, $variant: 'A' }],
      ['u_2', { $experiment_id: EXP, $variant: 'B' }],
      ['u_3', { $experiment_id: EXP, $variant: 'C' }],
    ])
  })

  test('sendExposure false sends none', async () => {
    const s = server()
    const { dc } = client(s)
    expect(await dc.getExperiment('exp', 'u_2', { sendExposure: false })).toBe('B')
    await dc.flush()
    expect(exposures(s)).toHaveLength(0)
  })

  test('people the rules leave out get the control and no exposure', async () => {
    const s = server()
    const { dc } = client(s)
    expect(await dc.getExperiment('exp_pro', 'u_1')).toBe('control')
    expect(await dc.getExperiment('exp_pro', 'u_1', { personProperties: { plan: 'pro' } })).toBe(
      'test',
    )
    await dc.flush()
    expect(exposures(s).map((e) => e.properties)).toEqual([
      { $experiment_id: '22222222-2222-4222-8222-222222222222', $variant: 'test' },
    ])
  })

  test('algo 1 needs the anon id, and its exposure carries it', async () => {
    const s = server()
    const { dc } = client(s)
    expect(await dc.getExperiment('exp_old', 'u_1')).toBe('A')
    expect(await dc.getExperiment('exp_old', 'u_1', { anonId: ANON })).toBe('A') // e1 3086
    await dc.flush()
    expect(exposures(s).map((e) => [e.user_id, e.anon_id])).toEqual([['u_1', ANON]])
  })

  test('captureExposure sends every time, and flush waits for it', async () => {
    const s = server()
    const { dc } = client(s)
    dc.captureExposure('exp', 'u_2')
    dc.captureExposure('exp', 'u_2')
    await dc.flush()
    expect(exposures(s).map((e) => e.properties)).toEqual([
      { $experiment_id: EXP, $variant: 'B' },
      { $experiment_id: EXP, $variant: 'B' },
    ])
    // already exposed: getExperiment sends no more
    await dc.getExperiment('exp', 'u_2')
    await dc.flush()
    expect(exposures(s)).toHaveLength(2)
  })
})

test('getBootstrap: what the web SDK init({ bootstrap }) takes, with no exposure', async () => {
  const s = server()
  const { dc } = client(s)
  const b = await dc.getBootstrap('u_1', { personProperties: { plan: 'pro' } })
  expect(b).toEqual({
    distinctId: 'u_1',
    flags: { on: true, new_checkout: true, v: 'c', pro_only: true },
    payloads: { on: { c: 'green' }, v: { n: 3 } },
    // exp_old is algo 1: without the anon id the browser decides it
    experiments: { exp: 'A', exp_pro: 'test' },
  })
  expect(JSON.parse(JSON.stringify(b))).toEqual(b)
  const withAnon = await dc.getBootstrap('u_1', { anonId: ANON })
  expect(withAnon.flags).toEqual({ on: true, new_checkout: true, v: 'c', old: true })
  // exp_pro's rules leave this user out: missing, so the browser shows the control, no exposure
  expect(withAnon.experiments).toEqual({ exp: 'A', exp_old: 'A' })
  await dc.flush()
  expect(s.events()).toHaveLength(0)
})
