import { expect, type Page, test } from '@playwright/test'
import type { Bootstrap } from '../../src/index.ts'
import { events, KEY, newRun, start, waitFor } from './helpers.ts'

// Flags v2 in a real browser: the script-tag module against capture's definitions, init's bootstrap
// (no request, the server's answer at once) and getAnonId under consent.

const EXP = '0d9c8b7a-6f5e-4d3c-8b2a-1f0e9d8c7b6a'
const DEFS = {
  flags: [
    {
      key: 'theme',
      algo: 2,
      rollout: 100,
      variants: [
        { key: 'light', weight: 50, payload: { bg: '#fff' } },
        { key: 'dark', weight: 50, payload: { bg: '#000' } },
      ],
      payload: null,
      rules: null,
    },
    {
      key: 'pro_only',
      algo: 2,
      rollout: 100,
      variants: null,
      payload: 1,
      rules: [{ type: 'person', property: 'plan', op: 'eq', values: ['pro'] }],
    },
  ],
  experiments: [
    {
      key: 'pricing',
      id: EXP,
      algo: 2,
      variants: [
        { key: 'control', weight: 50 },
        { key: 'annual', weight: 50 },
      ],
      rules: null,
    },
  ],
}

// the /v1/flags requests the run's capture got
const asks = async (page: Page, run: string) =>
  ((await (await page.request.get(`/r/${run}/log`)).json()) as { flagAsks: string[] }).flagAsks

async function flagsModule(page: Page) {
  await page.evaluate(
    () =>
      new Promise((ok) => {
        const s = document.createElement('script')
        s.src = '/flags.js'
        s.onload = ok
        document.head.appendChild(s)
      }),
  )
}

type Flags = {
  flag(k: string): Promise<boolean>
  flagValue(k: string): Promise<boolean | string>
  flagPayload(k: string): Promise<unknown>
  setFlagProperties(p: unknown): void
  experiment(k: string): Promise<string>
}

test('variants, payloads, rules and an experiment from the definitions', async ({ page }) => {
  const run = newRun()
  await page.request.post(`/r/${run}/flags`, { data: { flags: {}, experiments: {}, defs: DEFS } })
  await start(page, run, { init: { requireConsent: false } })
  await flagsModule(page)
  const r = await page.evaluate(async () => {
    const d = window.datacub as unknown as Flags
    const before = await d.flag('pro_only')
    d.setFlagProperties({ person: { plan: 'pro' } })
    return {
      theme: await d.flagValue('theme'),
      payload: await d.flagPayload('theme'),
      on: await d.flag('theme'),
      before,
      after: await d.flag('pro_only'),
      v: await d.experiment('pricing'),
    }
  })
  expect(['light', 'dark']).toContain(r.theme)
  expect(r.payload).toEqual({ bg: r.theme === 'light' ? '#fff' : '#000' })
  expect(r).toMatchObject({ on: true, before: false, after: true })
  const ex = await waitFor(page, run, 1, '$experiment_exposure')
  const e = ex.find((x) => x.event === '$experiment_exposure')
  expect(e?.properties).toMatchObject({ $experiment_id: EXP, $variant: r.v })
  expect(await asks(page, run)).toEqual([`?api_key=${KEY}&v=2`])
})

test('bootstrap: the server answer at once, with no request; the exposure still goes', async ({
  page,
}) => {
  const run = newRun()
  await page.request.post(`/r/${run}/flags`, { data: { flags: {}, experiments: {}, defs: DEFS } })
  await page.goto('/page.html')
  const r = await page.evaluate(
    async ([key, run]) => {
      const bootstrap: Bootstrap = {
        distinctId: 'u_42',
        flags: { theme: 'dark', pro_only: true },
        payloads: { theme: { bg: '#000' }, pro_only: 1 },
        experiments: { pricing: 'annual' },
      }
      window.datacub.init(key as string, { apiHost: `${location.origin}/r/${run}`, bootstrap })
      window.datacub.identify('u_42')
      await new Promise((ok) => {
        const s = document.createElement('script')
        s.src = '/flags.js'
        s.onload = ok
        document.head.appendChild(s)
      })
      const d = window.datacub as unknown as Flags
      const t = performance.now()
      const out = {
        theme: await d.flagValue('theme'),
        payload: await d.flagPayload('theme'),
        pro: await d.flag('pro_only'),
        off: await d.flag('nope'),
      }
      return { ...out, ms: performance.now() - t, v: await d.experiment('pricing') }
    },
    [KEY, run] as const,
  )
  expect(r).toMatchObject({ theme: 'dark', payload: { bg: '#000' }, pro: true, off: false })
  expect(r.v).toBe('annual')
  expect(r.ms).toBeLessThan(50)
  const ex = (await waitFor(page, run, 1, '$experiment_exposure')).filter(
    (e) => e.event === '$experiment_exposure',
  )
  expect(ex.map((e) => [e.user_id, e.properties.$variant])).toEqual([['u_42', 'annual']])
  // asked only for the exposure's experiment id, after the answer
  expect(await asks(page, run)).toHaveLength(1)
})

test('getAnonId: null before consent and after a revoke, the events anon id while tracking', async ({
  page,
}) => {
  const run = newRun()
  await start(page, run, { grant: false })
  expect(await page.evaluate(() => window.datacub.getAnonId())).toBe(null)
  await page.evaluate(() => window.datacub.consent.grant())
  const id = await page.evaluate(() => window.datacub.getAnonId())
  expect(id).toMatch(/^[0-9a-f-]{36}$/)
  const all = await waitFor(page, run, 1, '$pageview')
  expect(all.every((e) => e.anon_id === id)).toBe(true)
  await page.evaluate(() => window.datacub.consent.revoke())
  expect(await page.evaluate(() => window.datacub.getAnonId())).toBe(null)
  expect((await events(page, run)).length).toBeGreaterThan(0)
})

test('bootstrap before consent: the server answer at once, nothing asked or sent', async ({
  page,
}) => {
  const run = newRun()
  await page.request.post(`/r/${run}/flags`, { data: { flags: {}, experiments: {}, defs: DEFS } })
  await page.goto('/page.html')
  const r = await page.evaluate(
    async ([key, run]) => {
      const bootstrap: Bootstrap = {
        distinctId: 'u_42',
        flags: { theme: 'dark' },
        payloads: {},
        experiments: { pricing: 'annual' },
      }
      window.datacub.init(key as string, {
        apiHost: `${location.origin}/r/${run}`,
        requireConsent: true,
        bootstrap,
      })
      await new Promise((ok) => {
        const s = document.createElement('script')
        s.src = '/flags.js'
        s.onload = ok
        document.head.appendChild(s)
      })
      const d = window.datacub as unknown as Flags
      return { theme: await d.flagValue('theme'), v: await d.experiment('pricing') }
    },
    [KEY, run] as const,
  )
  expect(r).toEqual({ theme: 'dark', v: 'annual' })
  await page.waitForTimeout(500)
  expect(await asks(page, run)).toEqual([])
  expect(await events(page, run)).toEqual([])
})
