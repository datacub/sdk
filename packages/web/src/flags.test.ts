import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Datacub } from '../../server/src/index.ts'
import {
  type ExperimentDef,
  evalExperiment,
  evalFlag,
  type FlagDef,
  flagOn,
  variantOf,
} from './bucket.ts'
import { makeFlags } from './flags.ts'

// The flags module against a stand-in core bridge and network.

const EXP = '6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const KEY = 'pk_test_abcdefghijklmnopqrstuvwx'
const ENDPOINT = 'https://ingest.example/v1/batch'

type Sent = [string, Record<string, unknown>]
function fakeCore(
  o: {
    state?: string
    cookies?: boolean
    anon?: string
    key?: string
    user?: string | null
    boot?: unknown
  } = {},
) {
  const sent: Sent[] = []
  const me = {
    state: o.state ?? 'granted',
    cookies: o.cookies ?? true,
    anon: o.anon ?? crypto.randomUUID(),
    key: o.key ?? KEY,
    user: o.user ?? null,
    boot: o.boot,
    sent,
    _fb: () => [
      me.state,
      me.cookies,
      me.key,
      ENDPOINT,
      me.anon,
      me.user,
      's',
      (e: string, p: Record<string, unknown>) => sent.push([e, p]),
      null,
      undefined,
      me.boot,
    ],
  }
  return me
}

let answer: () => Promise<Response>
let calls: string[] = []
const saved = globalThis.fetch
const ok = (body: object) => () => Promise.resolve(Response.json(body))

beforeEach(() => {
  ;(globalThis as { window?: unknown }).window = globalThis
  calls = []
  answer = ok({ flags: { on: 100, quarter: 25, half: 50 }, experiments: { checkout: EXP } })
  globalThis.fetch = ((url: string) => {
    calls.push(url)
    return answer()
  }) as unknown as typeof fetch
})
afterEach(() => {
  globalThis.fetch = saved
  delete (globalThis as { window?: unknown }).window
})

// These first tests answer as a capture server from before flags v2 (no defs): rollouts and ids,
// which must keep working exactly as before.
describe('flags', () => {
  test('on a server (SSR): defaults, no request', async () => {
    delete (globalThis as { window?: unknown }).window
    const core = fakeCore()
    const f = makeFlags(() => core)
    expect(await f.flag('on')).toBe(false)
    expect(await f.experiment('checkout')).toBe('A')
    expect(calls).toHaveLength(0)
    expect(core.sent).toHaveLength(0)
  })

  test('asks the capture host once, with the public key only', async () => {
    const f = makeFlags(() => fakeCore())
    await Promise.all([f.flag('on'), f.flag('half'), f.experiment('checkout'), f.flag('x')])
    expect(calls).toEqual([`https://ingest.example/v1/flags?api_key=${KEY}&v=2`])
  })

  test('rollout follows the shared assignment; 100% is on for everyone', async () => {
    for (let i = 0; i < 200; i++) {
      const core = fakeCore()
      const f = makeFlags(() => core)
      expect(await f.flag('on')).toBe(true)
      expect(await f.flag('quarter')).toBe(flagOn('quarter', 25, core.anon))
      expect(await f.flag('half')).toBe(flagOn('half', 50, core.anon))
    }
  })

  test('unknown, off and odd keys are off', async () => {
    const f = makeFlags(() => fakeCore())
    expect(await f.flag('nope')).toBe(false)
    expect(await f.flag('constructor')).toBe(false)
    expect(await f.flag('__proto__')).toBe(false)
    expect(await f.experiment('constructor')).toBe('A')
    expect(await f.experiment('nope')).toBe('A')
  })

  test('before consent: only a 100% flag is on, experiments show A, nothing is recorded', async () => {
    const core = fakeCore({ state: 'pending', anon: '' })
    const f = makeFlags(() => core)
    // an experiment needs no request before consent
    expect(await f.experiment('checkout')).toBe('A')
    expect(calls).toHaveLength(0)
    // a rollout to everyone needs no visitor; a partial one does
    expect(await f.flag('on')).toBe(true)
    expect(await f.flag('half')).toBe(false)
    expect(core.sent).toHaveLength(0)
    // consent granted later on the same page: assigned from then on
    core.state = 'granted'
    core.anon = crypto.randomUUID()
    expect(await f.experiment('checkout')).toBe(variantOf(EXP, core.anon))
    expect(core.sent).toHaveLength(1)
  })

  test('cookies refused: the id lasts one page, so nothing is split', async () => {
    const core = fakeCore({ cookies: false })
    const f = makeFlags(() => core)
    expect(await f.flag('half')).toBe(false)
    expect(await f.experiment('checkout')).toBe('A')
    expect(core.sent).toHaveLength(0)
  })

  test('an experiment records one exposure per page with its id and version', async () => {
    const core = fakeCore()
    const f = makeFlags(() => core)
    const v = await f.experiment('checkout')
    expect(v).toBe(variantOf(EXP, core.anon))
    await Promise.all([f.experiment('checkout'), f.experiment('checkout')])
    expect(core.sent).toEqual([['$experiment_exposure', { $experiment_id: EXP, $variant: v }]])
    // reading a flag records nothing
    await f.flag('half')
    expect(core.sent).toHaveLength(1)
  })

  test('identity: identify keeps the version; logout is a new visitor with its own exposure', async () => {
    const core = fakeCore()
    const f = makeFlags(() => core)
    const before = await f.experiment('checkout')
    // identify() keeps the anon_id, so nothing changes and nothing new is recorded
    expect(await f.experiment('checkout')).toBe(before)
    expect(core.sent).toHaveLength(1)
    // reset() at logout: a new anon_id, assigned and recorded afresh
    core.anon = crypto.randomUUID()
    expect(await f.experiment('checkout')).toBe(variantOf(EXP, core.anon))
    expect(core.sent).toHaveLength(2)
  })

  test('both versions occur, about half each', async () => {
    let b = 0
    for (let i = 0; i < 2000; i++) {
      const f = makeFlags(() => fakeCore())
      if ((await f.experiment('checkout')) === 'B') b++
    }
    expect(b).toBeGreaterThan(900)
    expect(b).toBeLessThan(1100)
  })

  test('network failure with nothing cached: off and A; an error answer too', async () => {
    answer = () => Promise.reject(new TypeError('offline'))
    const core = fakeCore()
    const f = makeFlags(() => core)
    expect(await f.flag('on')).toBe(false)
    expect(await f.experiment('checkout')).toBe('A')
    // a failure is remembered for 10 s: the next calls answer at once, with no new request
    expect(calls).toHaveLength(1)
    answer = () => Promise.resolve(Response.json({ error: 'origin_not_allowed' }, { status: 403 }))
    const g = makeFlags(() => core)
    expect(await g.flag('on')).toBe(false)
    expect(core.sent).toHaveLength(0)
  })

  test('a change arrives after the cache expires; a failed refresh keeps the last answer', async () => {
    const realNow = Date.now
    let t = realNow()
    Date.now = () => t
    try {
      const f = makeFlags(() => fakeCore())
      expect(await f.flag('on')).toBe(true)
      answer = ok({ flags: {}, experiments: {} })
      t += 10_000
      expect(await f.flag('on')).toBe(true) // fresh: no request
      expect(calls).toHaveLength(1)
      t += 25_000
      // stale: answered at once from the cache, refreshed behind it
      expect(await f.flag('on')).toBe(true)
      expect(calls).toHaveLength(2)
      await new Promise((r) => setTimeout(r, 10))
      expect(await f.flag('on')).toBe(false) // turned off
      answer = ok({ flags: { on: 100 }, experiments: {} })
      t += 31_000
      await f.flag('on')
      await new Promise((r) => setTimeout(r, 10))
      expect(await f.flag('on')).toBe(true) // turned back on
      answer = () => Promise.reject(new TypeError('offline'))
      t += 31_000
      await f.flag('on')
      await new Promise((r) => setTimeout(r, 10))
      expect(await f.flag('on')).toBe(true) // offline: the last good answer stays
    } finally {
      Date.now = realNow
    }
  })

  test('a stopped experiment shows A and records nothing more', async () => {
    const realNow = Date.now
    let t = realNow()
    Date.now = () => t
    try {
      const core = fakeCore()
      const f = makeFlags(() => core)
      await f.experiment('checkout')
      answer = ok({ flags: {}, experiments: {} })
      t += 31_000
      await f.experiment('checkout')
      await new Promise((r) => setTimeout(r, 10))
      expect(await f.experiment('checkout')).toBe('A')
      expect(core.sent).toHaveLength(1)
    } finally {
      Date.now = realNow
    }
  })

  test('called before the SDK starts: waits for init()', async () => {
    let core: ReturnType<typeof fakeCore> | unknown[] = []
    const f = makeFlags(() => core)
    const pending = f.flag('on')
    setTimeout(() => {
      core = fakeCore()
    }, 120)
    expect(await pending).toBe(true)
  })

  test('the SDK never starts: off after the wait, never a rejection', async () => {
    const f = makeFlags(() => undefined)
    expect(await f.flag('on')).toBe(false)
    expect(await f.experiment('checkout')).toBe('A')
    expect(calls).toHaveLength(0)
  }, 15_000)
})

// Flags v2: capture sends the definitions (defs) beside the old fields.
const EXP2 = '0d9c8b7a-6f5e-4d3c-8b2a-1f0e9d8c7b6a'
const PRO = [{ type: 'person' as const, property: 'plan', op: 'eq' as const, values: ['pro'] }]
const DEFS: { flags: FlagDef[]; experiments: ExperimentDef[] } = {
  flags: [
    { key: 'on', algo: 2, rollout: 100, variants: null, payload: { color: 'teal' }, rules: null },
    { key: 'half', algo: 2, rollout: 50, variants: null, payload: null, rules: null },
    { key: 'old', algo: 1, rollout: 50, variants: null, payload: null, rules: null },
    {
      key: 'theme',
      algo: 2,
      rollout: 100,
      variants: [
        { key: 'light', weight: 34, payload: { bg: '#fff' } },
        { key: 'dark', weight: 33, payload: { bg: '#000' } },
        { key: 'sepia', weight: 33 },
      ],
      payload: null,
      rules: null,
    },
    { key: 'pro_only', algo: 2, rollout: 100, variants: null, payload: 1, rules: PRO },
  ],
  experiments: [
    {
      key: 'checkout',
      id: EXP,
      algo: 1,
      variants: [
        { key: 'A', weight: 50 },
        { key: 'B', weight: 50 },
      ],
      rules: null,
    },
    {
      key: 'pricing',
      id: EXP2,
      algo: 2,
      variants: [
        { key: 'control', weight: 40 },
        { key: 'cheap', weight: 30 },
        { key: 'annual', weight: 30 },
      ],
      rules: null,
    },
    {
      key: 'pro_test',
      id: '7e6d5c4b-3a29-4817-8f6e-5d4c3b2a1908',
      algo: 2,
      variants: [
        { key: 'control', weight: 50 },
        { key: 'new', weight: 50 },
      ],
      rules: PRO,
    },
  ],
}
const v2 = ok({ flags: { on: 100 }, experiments: { checkout: EXP }, defs: DEFS })
const def = (k: string) => DEFS.flags.find((d) => d.key === k) as FlagDef
const exp = (k: string) => DEFS.experiments.find((d) => d.key === k) as ExperimentDef

describe('flags v2', () => {
  beforeEach(() => {
    answer = v2
  })

  test('variants and payloads follow the shared decision function', async () => {
    const counts: Record<string, number> = {}
    for (let i = 0; i < 600; i++) {
      const core = fakeCore()
      const f = makeFlags(() => core)
      const want = evalFlag(def('theme'), core.anon, {})
      expect(await f.flagValue('theme')).toBe(want.value)
      expect(await f.flagPayload('theme')).toEqual(want.payload)
      // flag() is true for any variant
      expect(await f.flag('theme')).toBe(true)
      counts[want.value as string] = (counts[want.value as string] ?? 0) + 1
      expect(await f.flagValue('half')).toBe(evalFlag(def('half'), core.anon, {}).value)
    }
    expect(Object.keys(counts).sort()).toEqual(['dark', 'light', 'sepia'])
    const f = makeFlags(() => fakeCore())
    expect(await f.flagValue('on')).toBe(true)
    expect(await f.flagPayload('on')).toEqual({ color: 'teal' })
    expect(await f.flagValue('nope')).toBe(false)
    expect(await f.flagPayload('nope')).toBe(null)
    expect(await f.flagPayload('half')).toBe(null)
  })

  test('algo 2 assigns by the user id once identified, algo 1 by the anon id', async () => {
    for (let i = 0; i < 200; i++) {
      const core = fakeCore({ user: `u_${i}` })
      const f = makeFlags(() => core)
      expect(await f.flagValue('half')).toBe(evalFlag(def('half'), `u_${i}`, {}).value)
      expect(await f.flag('old')).toBe(flagOn('old', 50, core.anon))
      expect(await f.experiment('pricing')).toBe(evalExperiment(exp('pricing'), `u_${i}`, {}))
      expect(await f.experiment('checkout')).toBe(variantOf(EXP, core.anon))
    }
  })

  test('rules: off without properties, on once they match', async () => {
    const core = fakeCore()
    const f = makeFlags(() => core)
    expect(await f.flag('pro_only')).toBe(false)
    expect(await f.flagPayload('pro_only')).toBe(null)
    // left out: the control, and no exposure
    expect(await f.experiment('pro_test')).toBe('control')
    expect(core.sent).toHaveLength(0)
    f.setFlagProperties({ person: { plan: 'free' } })
    expect(await f.flag('pro_only')).toBe(false)
    f.setFlagProperties({ person: { plan: 'pro' } })
    expect(await f.flag('pro_only')).toBe(true)
    expect(await f.flagPayload('pro_only')).toBe(1)
    const v = await f.experiment('pro_test')
    expect(v).toBe(evalExperiment(exp('pro_test'), core.anon, { person: { plan: 'pro' } }))
    expect(core.sent).toEqual([
      ['$experiment_exposure', { $experiment_id: exp('pro_test').id, $variant: v }],
    ])
    // a bad argument never throws and clears them
    f.setFlagProperties(null as never)
    expect(await f.flag('pro_only')).toBe(false)
  })

  test('experiments: every variant, one exposure per page with its key', async () => {
    const counts: Record<string, number> = {}
    for (let i = 0; i < 1000; i++) {
      const core = fakeCore()
      const f = makeFlags(() => core)
      const v = await f.experiment('pricing')
      await f.experiment('pricing')
      expect(v).toBe(evalExperiment(exp('pricing'), core.anon, {}))
      expect(core.sent).toEqual([['$experiment_exposure', { $experiment_id: EXP2, $variant: v }]])
      counts[v] = (counts[v] ?? 0) + 1
    }
    expect(counts.control).toBeGreaterThan(330)
    expect(counts.cheap).toBeGreaterThan(230)
    expect(counts.annual).toBeGreaterThan(230)
  })

  test('before tracking: a 100% flag is on, the rest off, experiments ask nothing', async () => {
    const core = fakeCore({ state: 'pending', anon: '' })
    const f = makeFlags(() => core)
    expect(await f.experiment('pricing')).toBe('A') // nothing loaded yet, and no request
    expect(calls).toHaveLength(0)
    expect(await f.flag('on')).toBe(true)
    expect(await f.flagPayload('on')).toEqual({ color: 'teal' })
    expect(await f.flag('half')).toBe(false)
    expect(await f.flag('theme')).toBe(false) // variants need an id
    // with the definitions already here: the experiment's control
    expect(await f.experiment('pricing')).toBe('control')
    expect(calls).toHaveLength(1)
    expect(core.sent).toHaveLength(0)
  })

  test('properties are cleared at logout or a user switch, kept at identify and consent', async () => {
    const core = fakeCore({ state: 'pending', anon: '' })
    const f = makeFlags(() => core)
    f.setFlagProperties({ person: { plan: 'pro' } })
    expect(await f.flag('pro_only')).toBe(true) // before tracking: a 100% flag, rules apply
    core.state = 'granted'
    core.anon = crypto.randomUUID()
    expect(await f.flag('pro_only')).toBe(true) // consent: the same person
    core.user = 'u_1'
    expect(await f.flag('pro_only')).toBe(true) // identify keeps the anon id
    core.anon = crypto.randomUUID()
    core.user = null
    expect(await f.flag('pro_only')).toBe(false) // reset() at logout: a new anon id
    expect(await f.experiment('pro_test')).toBe('control')
    f.setFlagProperties({ person: { plan: 'pro' } })
    expect(await f.flag('pro_only')).toBe(true)
  })

  test('an algo 1 experiment ignores rules, as the server does', async () => {
    const withRules = { ...exp('checkout'), rules: PRO }
    answer = ok({ defs: { flags: [], experiments: [withRules] } })
    const core = fakeCore()
    const f = makeFlags(() => core)
    const v = await f.experiment('checkout')
    expect(v).toBe(variantOf(EXP, core.anon))
    expect(core.sent).toEqual([['$experiment_exposure', { $experiment_id: EXP, $variant: v }]])
  })

  test('malformed definitions never throw', async () => {
    answer = ok({
      defs: { flags: [{ key: 'x', algo: 2, rollout: 100, variants: 5 }], experiments: 3 },
    })
    const f = makeFlags(() => fakeCore())
    expect(await f.flagValue('x')).toBe(false)
    expect(await f.experiment('x')).toBe('A')
  })
})

describe('bootstrap', () => {
  const props = { person: { plan: 'pro' } }
  // @datacub/server, against the same definitions
  async function server() {
    const s = new Datacub({
      secretKey: `sk_live_${'a'.repeat(40)}`,
      fetch: (async () => Response.json(DEFS)) as unknown as typeof fetch,
    })
    await s.getAllFlags('warm')
    return s
  }

  test('answers at once, with no request, while the id is its distinctId', async () => {
    answer = v2
    const s = await server()
    const boot = await s.getBootstrap('u_1', { personProperties: props.person })
    const core = fakeCore({ user: 'u_1', boot })
    const f = makeFlags(() => core)
    expect(await f.flagValue('theme')).toBe(boot.flags.theme as string)
    expect(await f.flagPayload('on')).toEqual({ color: 'teal' })
    expect(await f.flag('pro_only')).toBe(true) // the server had the properties
    expect(await f.flag('nope')).toBe(false)
    expect(await f.experiment('pricing')).toBe(boot.experiments.pricing as string)
    expect(calls).toHaveLength(1) // only for the exposure, after the answer
    await new Promise((r) => setTimeout(r, 10))
    // the bootstrapped experiment still records its exposure, once
    await f.experiment('pricing')
    await new Promise((r) => setTimeout(r, 10))
    expect(core.sent).toEqual([
      ['$experiment_exposure', { $experiment_id: EXP2, $variant: boot.experiments.pricing }],
    ])
    await s.shutdown()
  })

  test('flags never wait for the network', async () => {
    let asked = 0
    answer = () => {
      asked++
      return new Promise(() => {}) // never answers
    }
    const core = fakeCore({
      user: 'u_9',
      boot: {
        distinctId: 'u_9',
        flags: { on: true, theme: 'dark' },
        payloads: { theme: 1 },
        experiments: {},
      },
    })
    const f = makeFlags(() => core)
    const t = performance.now()
    expect(await f.flagValue('theme')).toBe('dark')
    expect(await f.flagPayload('theme')).toBe(1)
    expect(await f.flag('on')).toBe(true)
    expect(performance.now() - t).toBeLessThan(50)
    expect(asked).toBe(0)
  })

  test('algo 1 flags the server could not decide (no anonId) are decided in the page', async () => {
    answer = v2
    const s = await server()
    const boot = await s.getBootstrap('u_5') // no anonId: algo 1 flags are left out
    expect(boot.flags.old).toBeUndefined()
    const all = { ...DEFS, flags: [...DEFS.flags, { ...def('old'), key: 'old_all', rollout: 100 }] }
    answer = ok({ defs: all })
    for (let i = 0; i < 100; i++) {
      const core = fakeCore({ user: 'u_5', boot })
      const f = makeFlags(() => core)
      expect(await f.flag('old_all')).toBe(true)
      expect(await f.flag('old')).toBe(flagOn('old', 50, core.anon))
      // an algo 2 flag missing from the bootstrap stays off
      expect(await f.flag('pro_only')).toBe(false)
    }
    await s.shutdown()
  })

  test('before tracking (consent pending): the bootstrap answers, nothing is asked or sent', async () => {
    answer = v2
    const boot = {
      distinctId: 'u_7',
      flags: { theme: 'dark' },
      payloads: {},
      experiments: { pricing: 'annual' },
    }
    const core = fakeCore({ state: 'pending', anon: '', boot })
    const f = makeFlags(() => core)
    expect(await f.flagValue('theme')).toBe('dark')
    expect(await f.experiment('pricing')).toBe('annual')
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toHaveLength(0)
    expect(core.sent).toHaveLength(0)
    // tracking starts and the user is identified: the same answers, and now the exposure
    core.state = 'granted'
    core.anon = crypto.randomUUID()
    core.user = 'u_7'
    expect(await f.experiment('pricing')).toBe('annual')
    await new Promise((r) => setTimeout(r, 10))
    expect(core.sent).toEqual([
      ['$experiment_exposure', { $experiment_id: EXP2, $variant: 'annual' }],
    ])
  })

  test('another visitor (logout, other user) is decided from the definitions', async () => {
    answer = v2
    const boot = {
      distinctId: 'u_1',
      flags: { half: true },
      payloads: {},
      experiments: { pricing: 'annual' },
    }
    const core = fakeCore({ user: 'u_2', boot })
    const f = makeFlags(() => core)
    expect(await f.flagValue('half')).toBe(evalFlag(def('half'), 'u_2', {}).value)
    expect(await f.experiment('pricing')).toBe(evalExperiment(exp('pricing'), 'u_2', {}))
    expect(calls).toHaveLength(1)
  })

  test('an experiment missing from the bootstrap is decided locally: rules without properties give the control, no exposure', async () => {
    answer = v2
    const s = await server()
    const boot = await s.getBootstrap('u_3') // no properties: not eligible for pro_test
    expect(boot.experiments.pro_test).toBeUndefined()
    const core = fakeCore({ user: 'u_3', boot })
    const f = makeFlags(() => core)
    expect(await f.experiment('pro_test')).toBe('control')
    expect(core.sent).toHaveLength(0)
    await s.shutdown()
  })

  test('the browser and @datacub/server agree on 1,000 users', async () => {
    answer = v2
    const s = await server()
    for (let i = 0; i < 1000; i++) {
      const user = `user_${i}`
      const anon = crypto.randomUUID()
      const o = { personProperties: props.person, anonId: anon }
      const boot = await s.getBootstrap(user, o)
      // decided in the browser from the definitions, with the same properties
      const core = fakeCore({ user, anon })
      const f = makeFlags(() => core)
      f.setFlagProperties(props)
      const flags: Record<string, unknown> = {}
      const payloads: Record<string, unknown> = {}
      for (const d of DEFS.flags) {
        const v = await f.flagValue(d.key)
        if (v !== false) flags[d.key] = v
        const p = await f.flagPayload(d.key)
        if (v !== false && p !== null) payloads[d.key] = p
      }
      const experiments: Record<string, string> = {}
      for (const d of DEFS.experiments) experiments[d.key] = await f.experiment(d.key)
      expect({ flags, payloads, experiments }).toEqual({
        flags: boot.flags,
        payloads: boot.payloads,
        experiments: boot.experiments,
      })
      // and from the bootstrap, the same
      const g = makeFlags(() => fakeCore({ user, anon, boot }))
      for (const d of DEFS.flags)
        expect(await g.flagValue(d.key)).toEqual((flags[d.key] as string) ?? false)
      for (const d of DEFS.experiments)
        expect(await g.experiment(d.key)).toBe(experiments[d.key] as string)
    }
    await s.shutdown()
  }, 30_000)
})
