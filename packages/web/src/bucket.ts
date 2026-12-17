// Assignment for feature flags and experiments. One function, shared by
// the web SDK and the ingestion server, so every runtime puts a
// visitor in the same bucket.
//
// Algorithm v1, fixed forever (a change is a new version with a new seed prefix, never an edit):
//   bucket = fmix32(FNV-1a 32 over the UTF-16 code units of `${seed}:${id}`) mod 10,000
// FNV-1a alone mixes its low bits poorly; MurmurHash3's 32-bit finalizer fixes that. The modulo
// bias over 2^32 is below 1 in 400,000. Not a secret and not a security control.

export function bucket(seed: string, id: string): number {
  const s = `${seed}:${id}`
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) % 10_000
}

/** Is a flag on for this visitor? rollout is a whole percentage. Raising it only adds visitors. */
export const flagOn = (key: string, rollout: number, id: string) =>
  rollout >= 100 || (rollout > 0 && bucket(`f1:${key}`, id) < rollout * 100)

/** An experiment's version for this visitor: 50/50, seeded by the experiment's id, so a new
 * experiment under an old key starts a fresh split. */
export const variantOf = (experimentId: string, id: string): 'A' | 'B' =>
  bucket(`e1:${experimentId}`, id) < 5_000 ? 'A' : 'B'

// Flags v2 and experiments v2: the decision function. This file is the source copy; the ingestion
// server and @datacub/server carry it byte for byte. The caller picks the id: algo 2 uses the user id
// when known, else the anon id; algo 1 always the anon id. v1 above stays untouched. An algo this
// version does not know is off, or control.

export type Rule = {
  type: 'person' | 'group'
  group?: string
  property: string
  op:
    | 'eq'
    | 'neq'
    | 'in'
    | 'not_in'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'contains'
    | 'is_set'
    | 'is_not_set'
  values?: unknown[]
}
/** The caller's properties for rules: datacub never looks up stored ones. */
export type Props = {
  person?: Record<string, unknown>
  groups?: Record<string, Record<string, unknown>>
}
export type VariantDef = { key: string; weight: number; payload?: unknown }
export type FlagDef = {
  key: string
  algo: number
  rollout: number
  variants: VariantDef[] | null
  payload: unknown
  rules: Rule[] | null
}
export type ExperimentDef = {
  key: string
  id: string
  algo: number
  variants: VariantDef[]
  rules: Rule[] | null
}
/** false, true, or a variant key; payload null when there is none. */
export type FlagResult = { value: boolean | string; payload: unknown }

/** Do these properties pass every rule? A missing (or null) property matches only is_not_set.
 * eq, neq, in, not_in and contains compare String(x) with any of the values; gt, gte, lt and lte
 * compare Number(x) with Number(values[0]), and NaN never matches. */
export function matches(rules: Rule[], props: Props): boolean {
  return rules.every((r) => {
    const from = r.type === 'group' ? props.groups?.[r.group ?? ''] : props.person
    const x = from && Object.hasOwn(from, r.property) ? from[r.property] : undefined
    if (x === undefined || x === null) return r.op === 'is_not_set'
    const vs = r.values ?? []
    const s = String(x)
    const n = Number(x)
    const m = Number(vs[0])
    switch (r.op) {
      case 'is_set':
        return true
      case 'eq':
      case 'in':
        return vs.some((v) => String(v) === s)
      case 'neq':
      case 'not_in':
        return !vs.some((v) => String(v) === s)
      case 'contains':
        return vs.some((v) => s.includes(String(v)))
      case 'gt':
        return n > m
      case 'gte':
        return n >= m
      case 'lt':
        return n < m
      case 'lte':
        return n <= m
      default:
        return false
    }
  })
}

// cumulative weights over buckets: weight 50 takes 5,000 of the 10,000
function pick(variants: VariantDef[], b: number): VariantDef | undefined {
  let acc = 0
  for (const v of variants) {
    acc += v.weight * 100
    if (b < acc) return v
  }
}

/** A flag's value and payload for this id. */
export function evalFlag(def: FlagDef, id: string, props: Props): FlagResult {
  const off = { value: false, payload: null }
  if (def.algo === 1)
    return flagOn(def.key, def.rollout, id) ? { value: true, payload: def.payload ?? null } : off
  if (def.algo !== 2 || (def.rules && !matches(def.rules, props))) return off
  if (def.rollout < 100 && bucket(`f2:${def.key}`, id) >= def.rollout * 100) return off
  if (!def.variants) return { value: true, payload: def.payload ?? null }
  const v = pick(def.variants, bucket(`v2:${def.key}`, id))
  return v ? { value: v.key, payload: v.payload ?? null } : off
}

/** An experiment's variant key for this id. Never throws on a valid def, never null:
 * variants[0] is the control, the answer when the rules do not match. */
export function evalExperiment(def: ExperimentDef, id: string, props: Props): string {
  if (def.algo === 1) return variantOf(def.id, id)
  const control = def.variants[0]?.key ?? 'A'
  if (def.algo !== 2 || (def.rules && !matches(def.rules, props))) return control
  return pick(def.variants, bucket(`e2:${def.id}`, id))?.key ?? control
}
