// Feature flags and experiments. Opt-in: the core SDK never imports this file; a site gets it from
// /v1/flags.js (flags-global.ts) or `@datacub/web/flags` (flags-npm.ts). It talks to the core only
// through datacub._fb(), so the core stays the same with or without it.
// No public function throws or rejects; anything unresolved is off, or the control ('A').

// beside this file, never from a package name: the server builds the module at runtime in an image
// installed without dev dependencies, where a package would not resolve from here
import {
  type ExperimentDef,
  evalExperiment,
  evalFlag,
  type FlagDef,
  type FlagResult,
  matches,
  type Props,
} from './bucket.ts'

type Client = { _fb?: () => unknown[] } | unknown[] | undefined
/** An experiment's variant key: 'A' or 'B' for an A/B test, the control first. */
export type Variant = string
export type { Props as FlagProperties }
/** What `@datacub/server`'s getBootstrap() returns, for init({ bootstrap }). */
export type Bootstrap = {
  distinctId: string
  flags: Record<string, true | string>
  payloads: Record<string, unknown>
  experiments: Record<string, string>
}
type Config = { flags: Map<string, FlagDef>; experiments: Map<string, ExperimentDef> }
type Emit = (event: string, properties: Record<string, unknown>) => void

const TTL = 30_000 // a running page picks up a change within this, plus 15 s on the server and 15 s
// in the browser's HTTP cache
const RETRY = 10_000 // after a failed request with nothing cached, answer at once until this passes
const WAIT = 2_000 // the longest a call waits for the SDK to start or the network to answer
const OFF: FlagResult = { value: false, payload: null }
const AB = [
  { key: 'A', weight: 50 },
  { key: 'B', weight: 50 },
]
const has = (o: unknown, k: string): o is Record<string, unknown> =>
  !!o && typeof o === 'object' && Object.hasOwn(o, k)
const byKey = <T extends { key: string }>(v: unknown) =>
  new Map((Array.isArray(v) ? (v as T[]) : []).map((d) => [d.key, d]))

export function makeFlags(client: () => Client) {
  let cfg: Config | null = null
  let at = 0
  let loading: Promise<void> | null = null
  let failed = 0
  let props: Props = {}
  // the anon id the properties belong to
  let owner = ''
  // exposures already recorded on this page, by experiment and visitor
  const seen = new Set<string>()

  // [state, cookies, key, endpoint, anon, user, sid, emit, claim, look, bootstrap] from the core,
  // or null before it loads
  const core = () => {
    const c = client() as { _fb?: () => unknown[] } | undefined
    return typeof c?._fb === 'function' ? c._fb() : null
  }

  // Waits up to WAIT for init(): a call made in the page's first script still gets an answer.
  async function started(): Promise<unknown[] | null> {
    for (let t = 0; t < WAIT; t += 50) {
      const b = core()
      if (b?.[2]) return b
      await new Promise((r) => setTimeout(r, 50))
    }
    return null
  }

  async function fetchConfig() {
    const b = await started()
    if (!b) return
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), WAIT)
    try {
      const url = `${(b[3] as string).replace(/batch$/, 'flags')}?api_key=${b[2]}&v=2`
      const r = await fetch(url, { credentials: 'omit', signal: ctl.signal })
      if (!r.ok) failed = Date.now()
      else {
        const j = await r.json()
        // the definitions (v=2); a capture server from before flags v2 sends only rollouts and ids,
        // which are algo 1 flags and A/B experiments
        const d = j.defs ?? {
          flags: Object.entries(j.flags || {}).map(([key, rollout]) => ({
            key,
            algo: 1,
            rollout,
          })),
          experiments: Object.entries(j.experiments || {}).map(([key, id]) => ({
            key,
            id,
            algo: 1,
            variants: AB,
          })),
        }
        cfg = { flags: byKey(d.flags), experiments: byKey(d.experiments) }
        at = Date.now()
      }
      // an error answer or a failed network keeps the last good answer; with none, defaults
    } catch {
      failed = Date.now()
    }
    clearTimeout(timer)
  }

  // Every call in a burst shares one request. A stale answer is used at once and refreshed behind
  // it, so only the first call on a page waits for the network.
  async function config(): Promise<Config | null> {
    if (!cfg && Date.now() - failed < RETRY) return null
    if (!cfg || Date.now() - at > TTL) {
      loading ??= fetchConfig().finally(() => {
        loading = null
      })
      if (!cfg) await loading
    }
    return cfg
  }

  // The anon id: only while tracking, and only when the browser keeps it (the core sets anon only
  // while tracking). Without it (consent pending, revoked, or cookies refused so the id lasts one
  // page) an assignment could not stay the same. Algo 1 assigns by it.
  const visitor = (b: unknown[] | null): string | null =>
    b?.[1] && typeof b[4] === 'string' && b[4] ? b[4] : null
  // Algo 2 assigns by the user id once identified (the core keeps it only while tracking), else
  // the anon id: the id @datacub/server decides by.
  const who = (b: unknown[] | null): string | null =>
    (b?.[4] && typeof b[5] === 'string' && b[5] ? b[5] : null) || visitor(b)
  const idFor = (algo: number, b: unknown[] | null) => (algo === 1 ? visitor(b) : who(b))
  // init's bootstrap, while it is for this visitor, or before tracking (consent pending, GPC):
  // then there is no id to check, and no exposure can be sent
  const boot = (b: unknown[] | null) => {
    const x = b?.[10] as Bootstrap | undefined
    const id = who(b)
    return x && typeof x === 'object' && (!id || x.distinctId === id) ? x : null
  }

  // The properties belong to one person: a new anon id (logout, another user) clears them. Set
  // before tracking, they belong to the first anon id.
  const mine = (b: unknown[] | null) => {
    const a = (b?.[4] as string) || ''
    if (a && a !== owner) {
      if (owner) props = {}
      owner = a
    }
    return props
  }

  function expose(b: unknown[] | null, def: ExperimentDef, v: string) {
    const id = idFor(def.algo, b)
    const once = `${def.id}:${id}`
    if (b && id && !seen.has(once)) {
      ;(b[7] as Emit)('$experiment_exposure', { $experiment_id: def.id, $variant: v })
      seen.add(once)
    }
  }

  async function result(key: string): Promise<FlagResult> {
    try {
      // on a server (SSR) there is nothing to ask
      if (typeof window === 'undefined') return OFF
      const x = boot(await started())
      // a bootstrap lists every flag that is on for this user, at once
      if (x && has(x.flags, key)) {
        const value = (x.flags[key] || false) as boolean | string
        return { value, payload: has(x.payloads, key) ? x.payloads[key] : null }
      }
      const def = (await config())?.flags.get(key)
      // an algo 2 flag missing from it is off; an algo 1 flag is missing when the server had no
      // anon id, so the page decides it
      if (x && def?.algo !== 1) return OFF
      const id = def && idFor(def.algo, core())
      // without an id only a flag on for everyone, without variants, can be on
      if (!def || (!id && (def.rollout < 100 || def.variants))) return OFF
      return evalFlag(def, id || '', mine(core()))
    } catch {
      return OFF
    }
  }

  /** Is this flag on for this visitor (with any variant)? false when it is unknown, off, or
   * cannot be decided. */
  const flag = async (key: string): Promise<boolean> => (await result(key)).value !== false

  /** false, true, or this visitor's variant key. */
  const flagValue = async (key: string): Promise<boolean | string> => (await result(key)).value

  /** The flag's payload (the on flag's, or its variant's); null when off or none. */
  const flagPayload = async (key: string): Promise<unknown> => (await result(key)).payload

  /** The properties rules are checked against: { person, groups: { company: {...} } }. They stay
   * in the page; datacub never looks up stored ones. */
  function setFlagProperties(p: Props) {
    props = p && typeof p === 'object' ? p : {}
    owner = (core()?.[4] as string) || ''
  }

  /** This visitor's variant of a running experiment, recorded once per page as an exposure.
   * The control when the rules leave them out (nothing recorded); 'A' when it is not running,
   * unknown, or cannot be decided. */
  async function experiment(key: string): Promise<Variant> {
    try {
      if (typeof window === 'undefined') return 'A'
      const b = await started()
      const x = boot(b)
      if (x && has(x.experiments, key)) {
        // at once; the exposure needs the experiment's id, so it goes when the definitions arrive
        const v = String(x.experiments[key])
        if (who(b))
          config()
            .then((c) => {
              const def = c?.experiments.get(key)
              if (def) expose(b, def, v)
            })
            .catch(() => {})
        return v
      }
      // before tracking there is nobody to assign: no request, the control
      const def = (who(b) ? await config() : cfg)?.experiments.get(key)
      if (!def) return 'A'
      const c = core()
      const id = idFor(def.algo, c)
      if (!id) return def.variants[0]?.key ?? 'A'
      const p = mine(c)
      const v = evalExperiment(def, id, p)
      // as @datacub/server decides: algo 1 has no rules
      if (def.algo === 1 || !def.rules || matches(def.rules, p)) expose(c, def, v)
      return v
    } catch {
      return 'A'
    }
  }

  return { flag, flagValue, flagPayload, setFlagProperties, experiment }
}
