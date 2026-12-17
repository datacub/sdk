import { describe, expect, test } from 'bun:test'
import {
  bucket,
  type ExperimentDef,
  evalExperiment,
  evalFlag,
  type FlagDef,
  flagOn,
  matches,
  type Rule,
  variantOf,
} from './bucket.ts'

const EXP = '11111111-1111-4111-8111-111111111111'
const ANON = 'a0000000-0000-4000-8000-000000000001'
const flag = (over: Partial<FlagDef> = {}): FlagDef => ({
  key: 'new_checkout',
  algo: 2,
  rollout: 100,
  variants: null,
  payload: null,
  rules: null,
  ...over,
})
const exp = (over: Partial<ExperimentDef> = {}): ExperimentDef => ({
  key: 'checkout',
  id: EXP,
  algo: 2,
  variants: [
    { key: 'A', weight: 34 },
    { key: 'B', weight: 33 },
    { key: 'C', weight: 33 },
  ],
  rules: null,
  ...over,
})

test('the server copy is the web source, byte for byte', async () => {
  const web = await Bun.file(`${import.meta.dir}/../../web/src/bucket.ts`).text()
  expect(await Bun.file(`${import.meta.dir}/bucket.ts`).text()).toBe(web)
})

// pinned with an independent implementation (python: FNV-1a 32 over UTF-16 code units, fmix32)
test('buckets match an independent implementation', () => {
  const pins: [string, string, number][] = [
    ['f2:new_checkout', 'u_1', 1165],
    ['f2:new_checkout', 'u_2', 6425],
    ['f2:new_checkout', 'u_3', 4930],
    ['f2:new_checkout', 'u_4', 6121],
    ['v2:new_checkout', 'u_1', 9957],
    ['v2:new_checkout', 'u_2', 2336],
    ['v2:new_checkout', 'u_3', 954],
    ['v2:new_checkout', 'u_4', 1550],
    ['f1:new_checkout', ANON, 722],
    ['f1:new_checkout', 'u_1', 6639],
    ['f2:new_checkout', ANON, 802],
    [`e1:${EXP}`, ANON, 3086],
    [`e2:${EXP}`, 'u_1', 1588],
    [`e2:${EXP}`, 'u_2', 4715],
    [`e2:${EXP}`, 'u_3', 9939],
    [`e2:${EXP}`, 'u_4', 2395],
    ['f2:مرحبا', 'مستخدم', 7865],
  ]
  for (const [seed, id, b] of pins) expect(bucket(seed, id)).toBe(b)
})

describe('evalFlag', () => {
  test('algo 2 rollout follows the f2 bucket', () => {
    // u_1 is 1165: on from 12%, u_2 is 6425: on from 65%
    expect(evalFlag(flag({ rollout: 12 }), 'u_1', {}).value).toBe(true)
    expect(evalFlag(flag({ rollout: 11 }), 'u_1', {}).value).toBe(false)
    expect(evalFlag(flag({ rollout: 65 }), 'u_2', {}).value).toBe(true)
    expect(evalFlag(flag({ rollout: 64 }), 'u_2', {}).value).toBe(false)
    expect(evalFlag(flag({ rollout: 0 }), 'u_1', {}).value).toBe(false)
    expect(evalFlag(flag({ rollout: 100 }), 'u_2', {}).value).toBe(true)
  })

  test('algo 1 is v1 unchanged: flagOn with the f1 seed', () => {
    for (const rollout of [0, 7, 8, 10, 50, 100])
      expect(evalFlag(flag({ algo: 1, rollout }), ANON, {}).value).toBe(
        flagOn('new_checkout', rollout, ANON),
      )
    // f1 is 722, f2 is 802 and 1165 for u_1: at 8% the two algos disagree for the same visitor
    expect(evalFlag(flag({ algo: 1, rollout: 8 }), ANON, {}).value).toBe(true)
    expect(evalFlag(flag({ algo: 2, rollout: 8 }), ANON, {}).value).toBe(false)
    expect(evalFlag(flag({ algo: 2, rollout: 12 }), 'u_1', {}).value).toBe(true)
    expect(evalFlag(flag({ algo: 1, rollout: 12 }), 'u_1', {}).value).toBe(false)
  })

  test('algo 1 ignores variants and rules', () => {
    const r = evalFlag(
      flag({
        algo: 1,
        variants: [{ key: 'x', weight: 100 }],
        rules: [{ type: 'person', property: 'plan', op: 'is_set' }],
        payload: 1,
      }),
      ANON,
      {},
    )
    expect(r).toEqual({ value: true, payload: 1 })
  })

  test('an unknown algo is off', () => {
    expect(evalFlag(flag({ algo: 3 }), 'u_1', {})).toEqual({ value: false, payload: null })
  })

  test('variants by the v2 bucket and cumulative weights', () => {
    // weights 10/20/70: a below 1000, b below 3000, c the rest
    const def = flag({
      variants: [
        { key: 'a', weight: 10 },
        { key: 'b', weight: 20 },
        { key: 'c', weight: 70 },
      ],
    })
    expect(evalFlag(def, 'u_1', {}).value).toBe('c') // 9957
    expect(evalFlag(def, 'u_2', {}).value).toBe('b') // 2336
    expect(evalFlag(def, 'u_3', {}).value).toBe('a') // 954
    expect(evalFlag(def, 'u_4', {}).value).toBe('b') // 1550
  })

  test('weights split people in proportion', () => {
    const def = flag({
      variants: [
        { key: 'a', weight: 20 },
        { key: 'b', weight: 30 },
        { key: 'c', weight: 50 },
      ],
    })
    const n = 20_000
    const count: Record<string, number> = { a: 0, b: 0, c: 0 }
    for (let i = 0; i < n; i++) {
      const v = evalFlag(def, `user_${i}`, {}).value as string
      count[v] = (count[v] ?? 0) + 1
    }
    expect(Math.abs((count.a ?? 0) / n - 0.2)).toBeLessThan(0.015)
    expect(Math.abs((count.b ?? 0) / n - 0.3)).toBeLessThan(0.015)
    expect(Math.abs((count.c ?? 0) / n - 0.5)).toBeLessThan(0.015)
  })

  test('rollout applies before variants, and a zero weight is never picked', () => {
    const def = flag({
      rollout: 12,
      variants: [
        { key: 'a', weight: 0 },
        { key: 'b', weight: 100 },
      ],
    })
    expect(evalFlag(def, 'u_1', {}).value).toBe('b')
    expect(evalFlag(def, 'u_2', {}).value).toBe(false)
  })

  test('weights short of 100 leave the rest off', () => {
    const def = flag({ variants: [{ key: 'a', weight: 50 }] })
    expect(evalFlag(def, 'u_3', {}).value).toBe('a') // 954
    expect(evalFlag(def, 'u_1', {})).toEqual({ value: false, payload: null }) // 9957
  })

  test('payloads: the flag own when on, the variant own, null otherwise', () => {
    expect(evalFlag(flag({ payload: { c: 'green' } }), 'u_1', {})).toEqual({
      value: true,
      payload: { c: 'green' },
    })
    expect(evalFlag(flag({ payload: { c: 'green' }, rollout: 0 }), 'u_1', {})).toEqual({
      value: false,
      payload: null,
    })
    const def = flag({
      payload: 'ignored with variants',
      variants: [
        { key: 'a', weight: 30, payload: [1, 2] },
        { key: 'b', weight: 70 },
      ],
    })
    expect(evalFlag(def, 'u_3', {})).toEqual({ value: 'a', payload: [1, 2] })
    expect(evalFlag(def, 'u_1', {})).toEqual({ value: 'b', payload: null })
  })

  test('rules gate the flag', () => {
    const def = flag({ rules: [{ type: 'person', property: 'plan', op: 'eq', values: ['pro'] }] })
    expect(evalFlag(def, 'u_1', { person: { plan: 'pro' } }).value).toBe(true)
    expect(evalFlag(def, 'u_1', { person: { plan: 'free' } }).value).toBe(false)
    expect(evalFlag(def, 'u_1', {}).value).toBe(false)
  })
})

describe('evalExperiment', () => {
  test('algo 2 by the e2 bucket and weights; variants[0] is the control', () => {
    // 34/33/33: A below 3400, B below 6700, C the rest
    expect(evalExperiment(exp(), 'u_1', {})).toBe('A') // 1588
    expect(evalExperiment(exp(), 'u_2', {})).toBe('B') // 4715
    expect(evalExperiment(exp(), 'u_3', {})).toBe('C') // 9939
    expect(evalExperiment(exp(), 'u_4', {})).toBe('A') // 2395
  })

  test('algo 1 is variantOf unchanged', () => {
    expect(evalExperiment(exp({ algo: 1 }), ANON, {})).toBe(variantOf(EXP, ANON))
    expect(evalExperiment(exp({ algo: 1 }), ANON, {})).toBe('A') // 3086
    for (let i = 0; i < 50; i++)
      expect(evalExperiment(exp({ algo: 1 }), `id_${i}`, {})).toBe(variantOf(EXP, `id_${i}`))
  })

  test('rules not matched, an unknown algo or short weights give the control', () => {
    const rules: Rule[] = [{ type: 'person', property: 'plan', op: 'eq', values: ['pro'] }]
    expect(evalExperiment(exp({ rules }), 'u_2', {})).toBe('A')
    expect(evalExperiment(exp({ rules }), 'u_2', { person: { plan: 'pro' } })).toBe('B')
    expect(evalExperiment(exp({ algo: 9 }), 'u_2', {})).toBe('A')
    expect(
      evalExperiment(
        exp({
          variants: [
            { key: 'ctl', weight: 10 },
            { key: 'x', weight: 10 },
          ],
        }),
        'u_3',
        {},
      ),
    ).toBe('ctl')
  })
})

describe('matches', () => {
  const one = (op: Rule['op'], x: unknown, values?: unknown[]) =>
    matches([{ type: 'person', property: 'p', op, ...(values && { values }) }], {
      person: x === undefined ? {} : { p: x },
    })

  test('eq, neq, in, not_in compare String(x)', () => {
    expect(one('eq', 'pro', ['pro'])).toBe(true)
    expect(one('eq', 10, ['10'])).toBe(true)
    expect(one('eq', true, ['true'])).toBe(true)
    expect(one('eq', 'Pro', ['pro'])).toBe(false)
    expect(one('neq', 'pro', ['free'])).toBe(true)
    expect(one('neq', 'pro', ['pro'])).toBe(false)
    expect(one('in', 'b', ['a', 'b'])).toBe(true)
    expect(one('in', 'c', ['a', 'b'])).toBe(false)
    expect(one('not_in', 'c', ['a', 'b'])).toBe(true)
    expect(one('not_in', 'a', ['a', 'b'])).toBe(false)
  })

  test('contains looks for any value inside String(x)', () => {
    expect(one('contains', 'team@acme.sa', ['acme'])).toBe(true)
    expect(one('contains', 12345, ['234'])).toBe(true)
    expect(one('contains', 'free', ['pro', 'x'])).toBe(false)
  })

  test('gt, gte, lt, lte compare Number(x); NaN never matches', () => {
    expect(one('gt', 11, [10])).toBe(true)
    expect(one('gt', 10, [10])).toBe(false)
    expect(one('gte', '10', [10])).toBe(true)
    expect(one('gte', 9, ['10'])).toBe(false)
    expect(one('lt', 9, [10])).toBe(true)
    expect(one('lt', 10, [10])).toBe(false)
    expect(one('lte', 10, [10])).toBe(true)
    expect(one('lte', 11, [10])).toBe(false)
    for (const op of ['gt', 'gte', 'lt', 'lte'] as const) {
      expect(one(op, 'ten', [10])).toBe(false)
      expect(one(op, 10, ['ten'])).toBe(false)
      expect(one(op, 10, [])).toBe(false)
    }
  })

  test('a missing property matches only is_not_set', () => {
    for (const op of ['eq', 'neq', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'contains'] as const)
      expect(one(op, undefined, ['x'])).toBe(false)
    expect(one('is_set', undefined)).toBe(false)
    expect(one('is_not_set', undefined)).toBe(true)
    expect(one('is_set', null)).toBe(false)
    expect(one('is_not_set', null)).toBe(true)
    expect(one('is_set', 0)).toBe(true)
    expect(one('is_not_set', '')).toBe(false)
    // inherited members are not properties
    const inherited: Rule[] = [{ type: 'person', property: 'constructor', op: 'is_set' }]
    expect(matches(inherited, { person: {} })).toBe(false)
  })

  test('group rules read that group type; all rules must match', () => {
    const rules: Rule[] = [
      { type: 'person', property: 'plan', op: 'eq', values: ['pro'] },
      { type: 'group', group: 'company', property: 'seats', op: 'gte', values: [10] },
    ]
    const person = { plan: 'pro' }
    expect(matches(rules, { person, groups: { company: { seats: 12 } } })).toBe(true)
    expect(matches(rules, { person, groups: { company: { seats: 5 } } })).toBe(false)
    expect(matches(rules, { person, groups: { team: { seats: 12 } } })).toBe(false)
    expect(matches(rules, { person })).toBe(false)
    expect(matches([], {})).toBe(true)
  })

  test('an unknown op never matches', () => {
    expect(one('regex' as Rule['op'], 'x', ['x'])).toBe(false)
  })
})
