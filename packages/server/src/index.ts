// @datacub/server: events and feature flags from a backend. Node 20+, Bun, Deno and Cloudflare
// Workers: it uses only fetch, crypto, setTimeout and TextEncoder, no Node built-ins and no
// dependencies. No public method throws or rejects; problems go to onError.

import {
  type ExperimentDef,
  evalExperiment,
  evalFlag,
  type FlagDef,
  type FlagResult,
  matches,
  type Props,
} from './bucket.ts'

export const VERSION = '0.1.0' // x-release-please-version

export type ConsentBasis = 'consent' | 'consent_elsewhere' | 'contract' | 'legitimate_interest'
export type FlagValue = boolean | string
export type { ExperimentDef, FlagDef, Rule } from './bucket.ts'
export { instrumentMcp, type McpExtra, type McpOptions } from './mcp.ts'

export interface DatacubOptions {
  /** a server key, sk_live_…, from project settings. Keep it on the server. Missing or malformed:
   * reported through onError, and nothing is sent */
  secretKey: string | undefined
  /** default https://in.datacub.to */
  host?: string
  /** send when this many events wait, 1 to 100. Default 20 */
  flushAt?: number
  /** send waiting events after this long. Default 1000 */
  flushIntervalMs?: number
  /** how old flag definitions may get before they are fetched again. Default 30000 */
  flagsRefreshMs?: number
  /** the consent basis for every event this client sends, exposures included; needed when the
   * project asks for consent. capture({ consentBasis }) overrides it */
  consentBasis?: ConsentBasis
  /** your own fetch, for tests or a proxy */
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  /** every problem: a bad input, a dropped or rejected batch, a failed flags request.
   * Default: console.error */
  onError?: (error: Error) => void
}

export interface CaptureInput {
  /** your user id; sent as user_id. Give it, anonId, or both */
  distinctId?: string | number
  event: string
  properties?: Record<string, unknown>
  /** when it happened. Default now; more than 7 days ago is rejected */
  timestamp?: Date | string | number
  /** the event's own uuid; one stored event per uuid */
  uuid?: string
  /** a stable key for this event (an order id, a webhook id): the same key and event name always
   * give the same uuid, so a retried call is stored once */
  idempotencyKey?: string
  /** the browser's anon id (a uuid), to join this event to that visitor */
  anonId?: string
  consentBasis?: ConsentBasis | null
}

export interface FlagOptions {
  /** the browser's anon id: needed for flags and experiments made before algo 2 */
  anonId?: string
  /** for rules on person properties */
  personProperties?: Record<string, unknown>
  /** for rules on group properties, by group type */
  groupProperties?: Record<string, Record<string, unknown>>
  /** getExperiment: false to skip the exposure event */
  sendExposure?: boolean
}

/** What the web SDK's init({ bootstrap }) takes: answers for this user, used at once. */
export interface Bootstrap {
  distinctId: string
  flags: Record<string, true | string>
  payloads: Record<string, unknown>
  experiments: Record<string, string>
}

type Wire = {
  uuid: string
  event: string
  timestamp: string
  user_id: string | null
  anon_id: string | null
  properties: Record<string, unknown>
  consent_basis: ConsentBasis | null
}
type Queued = { ev: Wire; key: string | undefined; size: number }
type Defs = { flags: Map<string, FlagDef>; experiments: Map<string, ExperimentDef> }

const NAMESPACE = '5b2f7d0e-3c1a-4e8b-9f6d-2a7c1e0b9d43' // UUIDv5 for idempotencyKey, fixed forever
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEY = /^sk_live_[A-Za-z0-9]{40}$/
const BASES = ['consent', 'consent_elsewhere', 'contract', 'legitimate_interest']
const MAX_BODY = 500_000 // capture takes 512 KB; the rest is the envelope
const MAX_QUEUE = 10_000
const RETRIES = 3
const TIMEOUT = 10_000
const OFF: FlagResult = { value: false, payload: null }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const bytes = (s: string) => new TextEncoder().encode(s).length
const parse = (s: string): unknown => {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

/** UUIDv5 (RFC 4122, SHA-1) of `name` in datacub's namespace. */
async function uuidv5(name: string): Promise<string> {
  const ns = NAMESPACE.replace(/-/g, '')
  const n = new TextEncoder().encode(name)
  const buf = new Uint8Array(16 + n.length)
  for (let i = 0; i < 16; i++) buf[i] = Number.parseInt(ns.slice(i * 2, i * 2 + 2), 16)
  buf.set(n, 16)
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', buf)).slice(0, 16)
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x50
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80
  const x = [...h].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`
}

// algo 1 buckets by the browser's anon id only; algo 2 by the user id, else the anon id
const idFor = (algo: number, user: unknown, anon: string | undefined) =>
  (algo === 1 ? anon : user != null && user !== '' ? String(user) : anon) || null

// people the rules leave out see the control and are not counted
const eligible = (def: ExperimentDef, props: Props) =>
  def.algo === 1 || !def.rules || matches(def.rules, props)

const propsOf = (o: FlagOptions | undefined): Props => ({
  ...(o?.personProperties && { person: o.personProperties }),
  ...(o?.groupProperties && { groups: o.groupProperties }),
})

export class Datacub {
  private readonly key: string
  private readonly host: string
  private readonly flushAt: number
  private readonly interval: number
  private readonly refresh: number
  private readonly consent: ConsentBasis | null
  private readonly request: (url: string, init: RequestInit) => Promise<Response>
  private readonly report: (error: Error) => void
  private queue: Queued[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private sending: Promise<void> = Promise.resolve()
  private readonly tasks = new Set<Promise<void>>()
  private stopped = false // a refused key: nothing more is sent
  private closed = false
  private defs: Defs | null = null
  private etag = ''
  private checkedAt = 0
  private loading: Promise<void> | null = null
  private readonly exposed = new Set<string>()

  constructor(o: DatacubOptions) {
    const num = (v: unknown, d: number, min: number, max = Number.POSITIVE_INFINITY) =>
      typeof v === 'number' && v >= min ? Math.min(v, max) : d
    this.key = String(o?.secretKey ?? '')
    let host = o?.host || 'https://in.datacub.to'
    while (host.endsWith('/')) host = host.slice(0, -1)
    this.host = host
    this.flushAt = Math.floor(num(o?.flushAt, 20, 1, 100))
    this.interval = num(o?.flushIntervalMs, 1000, 0)
    this.refresh = num(o?.flagsRefreshMs, 30_000, 0)
    // wrapped, never stored bare: Workers throw "Illegal invocation" for fetch called on an object
    const f = o?.fetch
    this.request = f ? (u, i) => f(u, i) : (u, i) => fetch(u, i)
    // biome-ignore lint/suspicious/noConsole: the default report when the app gives no onError
    const onError = o?.onError ?? ((e: Error) => console.error(`[datacub] ${e.message}`))
    this.report = (e) => {
      try {
        onError(e)
      } catch {}
    }
    this.consent = o?.consentBasis ?? null
    if (this.consent !== null && !BASES.includes(this.consent)) {
      this.consent = null
      this.report(new Error('bad consentBasis, ignored'))
    }
    if (!KEY.test(this.key)) {
      this.stopped = true
      this.report(new Error('secretKey must be a datacub server key (sk_live_ and 40 characters)'))
    }
  }

  /** Queues an event. Returns at once and never throws: a bad input goes to onError. */
  capture(input: CaptureInput): void {
    try {
      if (this.stopped) return
      if (this.closed) throw new Error('capture after shutdown()')
      const { distinctId: user, event, properties, timestamp, uuid, idempotencyKey, anonId } = input
      if (typeof event !== 'string' || !event.trim()) throw new Error('event must be a name')
      const userId = user == null || user === '' ? null : String(user).trim()
      if (userId === '' || (userId && userId.length > 128)) throw new Error('bad distinctId')
      if (anonId != null && !UUID.test(anonId)) throw new Error('anonId must be a uuid')
      if (!userId && !anonId) throw new Error('distinctId or anonId is needed')
      if (uuid != null && !UUID.test(uuid)) throw new Error('uuid must be a uuid')
      if (idempotencyKey != null && (typeof idempotencyKey !== 'string' || !idempotencyKey))
        throw new Error('idempotencyKey must be a string')
      const basis = input.consentBasis === undefined ? this.consent : input.consentBasis
      if (basis !== null && !BASES.includes(basis)) throw new Error('bad consentBasis')
      const at = timestamp == null ? new Date() : new Date(timestamp)
      if (Number.isNaN(+at)) throw new Error('bad timestamp')
      if (properties != null && (typeof properties !== 'object' || Array.isArray(properties)))
        throw new Error('properties must be an object')
      const ev: Wire = {
        uuid: uuid ?? (idempotencyKey ? '' : crypto.randomUUID()),
        event,
        timestamp: at.toISOString(),
        user_id: userId,
        anon_id: anonId ?? null,
        // a copy as JSON, so a later change by the caller is not sent; throws on a cycle or BigInt
        properties: JSON.parse(JSON.stringify(properties ?? {})),
        consent_basis: basis,
      }
      const size = bytes(JSON.stringify(ev)) + 40 // room for the uuid filled in later
      if (size > MAX_BODY) throw new Error(`event too large: ${size} bytes`)
      if (this.queue.length >= MAX_QUEUE) throw new Error('queue full, event dropped')
      this.queue.push({ ev, key: uuid ? undefined : idempotencyKey, size })
      if (this.queue.length >= this.flushAt) void this.flush()
      else this.timer ??= setTimeout(() => void this.flush(), this.interval)
    } catch (e) {
      this.report(new Error(`capture: ${(e as Error)?.message ?? e}`))
    }
  }

  /** Sends everything queued. Resolves when it is sent, dropped or refused; never rejects. */
  flush(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    const done = this.sending
      .then(async () => {
        await Promise.all(this.tasks)
        while (this.queue.length && !this.stopped) {
          let n = 0
          let size = 0
          while (n < this.queue.length && n < 100 && size + (this.queue[n]?.size ?? 0) <= MAX_BODY)
            size += this.queue[n++]?.size ?? 0
          await this.send(this.queue.splice(0, n))
        }
      })
      .catch((e) => this.report(e))
    this.sending = done
    return done
  }

  /** Sends what is queued and stops: later captures are dropped. */
  async shutdown(): Promise<void> {
    this.closed = true
    await this.flush()
  }

  // One batch: retried at most 3 times with the same uuids, so the server stores each event once.
  private async send(batch: Queued[]): Promise<void> {
    try {
      for (const q of batch) if (!q.ev.uuid) q.ev.uuid = await uuidv5(`${q.ev.event}:${q.key}`)
      const events = batch.map((q) => q.ev)
      for (let attempt = 0; ; attempt++) {
        let wait = 0
        try {
          const res = await this.request(`${this.host}/v1/batch`, {
            method: 'POST',
            headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              sent_at: new Date().toISOString(),
              lib: { name: '@datacub/server', version: VERSION },
              events,
            }),
            signal: AbortSignal.timeout(TIMEOUT),
          })
          const text = await res.text().catch(() => '')
          if (res.ok) {
            const rejected = (parse(text) as { rejected?: { reason?: string }[] } | null)?.rejected
            if (rejected?.length)
              this.report(
                new Error(
                  `${rejected.length} events rejected: ${[...new Set(rejected.map((r) => r.reason))].join(', ')}`,
                ),
              )
            return
          }
          if (res.status === 401 || res.status === 403) {
            if (!this.stopped)
              this.report(new Error(`key refused (${res.status}), sending stopped`))
            this.stopped = true
            this.queue = []
            return
          }
          if (res.status !== 429 && res.status < 500) {
            this.report(new Error(`${events.length} events dropped: HTTP ${res.status} ${text}`))
            return
          }
          wait = Number(res.headers.get('retry-after')) * 1000
        } catch {} // a network error or timeout: retried like a 503
        if (attempt >= RETRIES) {
          this.report(new Error(`${events.length} events dropped after ${RETRIES} retries`))
          return
        }
        // Retry-After when given (at most a minute), else full jitter: 0 to 1, 2, 4 s
        await sleep(wait > 0 ? Math.min(wait, 60_000) : Math.random() * 1000 * 2 ** attempt)
      }
    } catch (e) {
      this.report(e as Error)
    }
  }

  // Flag definitions, fetched again once older than flagsRefreshMs (5 s while none ever arrived).
  // A stale answer is used at once and refreshed behind it; only the very first call waits.
  private async definitions(): Promise<Defs | null> {
    if (this.stopped) return this.defs
    const every = this.defs ? this.refresh : Math.min(5_000, this.refresh)
    if (!this.loading && Date.now() - this.checkedAt >= every) {
      this.checkedAt = Date.now()
      this.loading = this.load().finally(() => {
        this.loading = null
      })
    }
    if (!this.defs && this.loading) await this.loading
    return this.defs
  }

  private async load(): Promise<void> {
    try {
      const res = await this.request(`${this.host}/v1/flags/definitions`, {
        headers: {
          authorization: `Bearer ${this.key}`,
          ...(this.etag && this.defs && { 'if-none-match': this.etag }),
        },
        signal: AbortSignal.timeout(TIMEOUT),
      })
      if (res.status === 304) return
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const j = (await res.json()) as { flags?: unknown; experiments?: unknown }
      const list = <T extends { key: string }>(v: unknown) =>
        new Map((Array.isArray(v) ? (v as T[]) : []).map((d) => [d.key, d]))
      this.defs = { flags: list<FlagDef>(j.flags), experiments: list<ExperimentDef>(j.experiments) }
      this.etag = res.headers.get('etag') ?? ''
    } catch (e) {
      // the last good definitions stay
      this.report(new Error(`flag definitions: ${(e as Error)?.message ?? e}`))
    }
  }

  private decide(def: FlagDef, distinctId: unknown, o: FlagOptions | undefined): FlagResult {
    try {
      const id = idFor(def.algo, distinctId, o?.anonId)
      return id ? evalFlag(def, id, propsOf(o)) : OFF
    } catch (e) {
      this.report(e as Error)
      return OFF
    }
  }

  private async flag(key: string, distinctId: unknown, o?: FlagOptions): Promise<FlagResult> {
    const def = (await this.definitions())?.flags.get(key)
    return def ? this.decide(def, distinctId, o) : OFF
  }

  /** true when the flag is on, with any variant. */
  async isFeatureEnabled(key: string, distinctId: string, o?: FlagOptions): Promise<boolean> {
    return (await this.flag(key, distinctId, o)).value !== false
  }

  /** false, true, or the variant key. */
  async getFeatureFlag(key: string, distinctId: string, o?: FlagOptions): Promise<FlagValue> {
    return (await this.flag(key, distinctId, o)).value
  }

  /** The on flag's payload, or its variant's; null when off or none. */
  async getFeatureFlagPayload(key: string, distinctId: string, o?: FlagOptions): Promise<unknown> {
    return (await this.flag(key, distinctId, o)).payload
  }

  private async all(distinctId: unknown, o: FlagOptions | undefined) {
    const on: [string, FlagResult][] = []
    for (const def of (await this.definitions())?.flags.values() ?? []) {
      const r = this.decide(def, distinctId, o)
      if (r.value !== false) on.push([def.key, r])
    }
    return on
  }

  /** Every flag that is on for this user: true or the variant key. */
  async getAllFlags(distinctId: string, o?: FlagOptions): Promise<Record<string, true | string>> {
    return Object.fromEntries(
      (await this.all(distinctId, o)).map(([k, r]) => [k, r.value]),
    ) as Record<string, true | string>
  }

  // mode: 'once' sends the first exposure per experiment and user, 'always' every time
  private async experiment(
    key: string,
    distinctId: unknown,
    o: FlagOptions | undefined,
    mode: 'once' | 'always' | 'never',
  ): Promise<string> {
    let def: ExperimentDef | undefined
    try {
      def = (await this.definitions())?.experiments.get(key)
      const id = def && idFor(def.algo, distinctId, o?.anonId)
      if (!def || !id) return def?.variants[0]?.key ?? 'A'
      const props = propsOf(o)
      const v = evalExperiment(def, id, props)
      const seen = `${def.id}:${distinctId}`
      if (
        eligible(def, props) &&
        (mode === 'always' || (mode === 'once' && !this.exposed.has(seen)))
      ) {
        if (this.exposed.size >= 100_000) this.exposed.clear()
        this.exposed.add(seen)
        this.capture({
          ...(distinctId != null && { distinctId: distinctId as string }),
          ...(o?.anonId && { anonId: o.anonId }),
          event: '$experiment_exposure',
          properties: { $experiment_id: def.id, $variant: v },
        })
      }
      return v
    } catch (e) {
      this.report(e as Error)
      return def?.variants?.[0]?.key ?? 'A'
    }
  }

  /** This user's variant key; the control when the experiment is unknown or the rules leave them
   * out. Sends one exposure per experiment and user in this process, unless sendExposure is false. */
  getExperiment(key: string, distinctId: string, o?: FlagOptions): Promise<string> {
    return this.experiment(key, distinctId, o, o?.sendExposure === false ? 'never' : 'once')
  }

  /** Sends an exposure for this user's variant now; flush() waits for it. */
  captureExposure(key: string, distinctId: string, o?: FlagOptions): void {
    const t = this.experiment(key, distinctId, o, 'always').then(() => {
      this.tasks.delete(t)
    })
    this.tasks.add(t)
  }

  /** Flags, payloads and experiments for this user, for the web SDK's init({ bootstrap }): the page
   * renders the right version at once. Sends no exposure; the browser does when it shows one.
   * Only experiments this user is in: the browser decides the rest (algo 1 without the anon id, and
   * people the rules leave out, who see the control with no exposure). */
  async getBootstrap(distinctId: string, o?: FlagOptions): Promise<Bootstrap> {
    const on = await this.all(distinctId, o)
    const props = propsOf(o)
    const experiments: [string, string][] = []
    for (const def of this.defs?.experiments.values() ?? []) {
      try {
        const id = idFor(def.algo, distinctId, o?.anonId)
        if (id && eligible(def, props)) experiments.push([def.key, evalExperiment(def, id, props)])
      } catch (e) {
        this.report(e as Error)
      }
    }
    return {
      distinctId: String(distinctId),
      flags: Object.fromEntries(on.map(([k, r]) => [k, r.value])) as Record<string, true | string>,
      payloads: Object.fromEntries(
        on.filter(([, r]) => r.payload !== null).map(([k, r]) => [k, r.payload]),
      ),
      experiments: Object.fromEntries(experiments),
    }
  }
}
