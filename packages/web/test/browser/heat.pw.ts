import { expect, type Page, test } from '@playwright/test'
import { events, hide, log, newRun, start, waitFor } from './helpers.ts'

// Heatmap detail: the click spot ($ex, $ey) and page height ($ph) in the core, and the heat module
// (attention $at, pointer rest $hv, non-control clicks $oc) the core loads only when a batch answer
// says heat: 1.
type Heat = { heatJs: number }
const heatJs = async (page: Page, run: string) => ((await log(page, run)) as unknown as Heat).heatJs
const heatOn = (page: Page, run: string) => page.request.post(`/r/${run}/heat`)
const leaves = async (page: Page, run: string) =>
  (await events(page, run)).filter((e) => e.event === '$pageleave')
const most = (a: unknown) => Math.max(...(a as number[]))

// a centre-left or centre-right point of an element, `inset` px from the named edge
async function clickAt(page: Page, sel: string, edge: 'left' | 'right', inset: number) {
  const b = (await page.locator(sel).boundingBox()) as {
    x: number
    y: number
    width: number
    height: number
  }
  await page.mouse.click(edge === 'left' ? b.x + inset : b.x + b.width - inset, b.y + b.height / 2)
  return b
}

test('clicks carry their spot in the element, from its inline start', async ({ page }) => {
  const run = newRun()
  await start(page, run)
  await waitFor(page, run, 2)
  await page.evaluate(() => {
    const b = document.createElement('button')
    b.id = 'ltr'
    b.dir = 'ltr'
    b.style.cssText = 'display:block;width:200px;height:40px'
    b.textContent = 'ltr'
    document.body.prepend(b)
  })
  // 10 px from the left edge: the start of an LTR button, the far end of an RTL one
  const l = await clickAt(page, '#ltr', 'left', 10)
  await clickAt(page, '#buy', 'left', 10)
  await clickAt(page, '#buy', 'right', 10)
  // a script click has no position
  await page.evaluate(() => document.getElementById('buy')?.click())
  await hide(page)
  const c = (await waitFor(page, run, 4, '$click')).filter((e) => e.event === '$click')
  const p = c.map((e) => e.properties)
  expect(l.width).toBe(200)
  expect(p[0]?.$el_x).toBe(5)
  expect(Math.abs((p[0]?.$el_y as number) - 50)).toBeLessThan(10)
  expect(p[1]?.$el_x).toBeGreaterThan(80) // left edge of an RTL button is its end
  expect(p[2]?.$el_x).toBeLessThan(20) // right edge of an RTL button is its start
  for (const q of p.slice(0, 3)) {
    expect(Number.isInteger(q?.$el_x)).toBe(true)
    expect(q?.$el_y).toBeGreaterThanOrEqual(0)
    expect(q?.$el_y).toBeLessThanOrEqual(100)
  }
  expect(p[3]?.$el_x).toBeUndefined()
  expect(p[3]?.$el_y).toBeUndefined()
})

test('every $pageleave carries the document height', async ({ page }) => {
  const run = newRun()
  await start(page, run)
  await waitFor(page, run, 2)
  await hide(page)
  await expect.poll(async () => (await leaves(page, run)).length).toBe(1)
  const h = (await leaves(page, run))[0]?.properties.$page_h
  expect(Number.isInteger(h)).toBe(true)
  expect(h).toBeGreaterThan(4000)
})

test('without heat: 1 the module never loads and $pageleave has no heat keys', async ({ page }) => {
  const run = newRun()
  await start(page, run)
  await waitFor(page, run, 2)
  await page.mouse.move(100, 100)
  await clickAt(page, '#plain', 'left', 2)
  await page.waitForTimeout(1200)
  await hide(page)
  await expect.poll(async () => (await leaves(page, run)).length).toBe(1)
  expect(await heatJs(page, run)).toBe(0)
  const p = (await leaves(page, run))[0]?.properties ?? {}
  for (const k of ['$attention_ms', '$hover', '$oclick']) expect(p[k]).toBeUndefined()
})

test('with heat: 1 the module adds attention, pointer rest and other clicks', async ({
  page,
}, info) => {
  const run = newRun()
  await heatOn(page, run)
  await start(page, run)
  await expect.poll(() => heatJs(page, run)).toBe(1)
  const desktop = await page.evaluate(() => matchMedia('(pointer: fine)').matches)
  const b = (await page.locator('#buy').boundingBox()) as {
    x: number
    y: number
    width: number
    height: number
  }
  if (desktop) {
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.waitForTimeout(900)
    await page.mouse.move(b.x + b.width / 2 + 1, b.y + b.height / 2)
  } else await page.waitForTimeout(900)
  // a click on plain text: a non-control click, element and spot only
  await clickAt(page, '#plain', 'left', 2)
  await page.waitForTimeout(700)
  await hide(page)
  await expect.poll(async () => (await leaves(page, run)).length).toBe(1)
  const l = (await leaves(page, run))[0]
  const p = l?.properties ?? {}
  // attention: 10 tenths, the first on screen, the last not (a 4000 px page)
  const at = p.$attention_ms as number[]
  expect(at).toHaveLength(10)
  expect(at.every(Number.isInteger)).toBe(true)
  expect(at[0]).toBeGreaterThan(1000)
  expect(at[9]).toBe(0)
  expect(Math.max(...at)).toBeLessThan(5000)
  // pointer rest: desktop only
  if (desktop) {
    const hv = p.$hover as [string, number, number, number][]
    const row = hv.find((r) => r[0].includes('[buy_now]'))
    expect(row, JSON.stringify(hv)).toBeTruthy()
    expect(row?.[1]).toBeGreaterThan(500)
    expect(row?.[1]).toBeLessThan(4000)
    expect(row?.[2]).toBeGreaterThan(30)
    expect(row?.[2]).toBeLessThan(70)
    expect(hv.length).toBeLessThanOrEqual(30)
  } else expect(p.$hover).toBeUndefined()
  // non-control click
  const oc = p.$oclick as [string, number, number, string][]
  expect(oc).toHaveLength(1)
  expect(oc[0]?.[0]).toContain('div#plain')
  expect(oc[0]?.[3]).toBe('div')
  // never text
  expect(JSON.stringify(l)).not.toContain('نص عادي')
  info.annotations.push({ type: 'heat', description: JSON.stringify(p) })
})

test('a new page view starts fresh and keys without data are left out', async ({ page }) => {
  const run = newRun()
  await heatOn(page, run)
  await start(page, run)
  await expect.poll(() => heatJs(page, run)).toBe(1)
  await page.waitForTimeout(2500)
  await page.evaluate(() => history.pushState({}, '', '/next'))
  await page.waitForTimeout(200)
  await hide(page)
  await expect.poll(async () => (await leaves(page, run)).length).toBe(2)
  const [a, b] = (await leaves(page, run)).map((e) => e.properties)
  expect(most(a?.$attention_ms)).toBeGreaterThan(1200)
  expect(most(b?.$attention_ms ?? [0])).toBeLessThan(most(a?.$attention_ms))
  expect(a?.$oclick).toBeUndefined()
  expect(b?.$oclick).toBeUndefined()
  expect(b?.$hover).toBeUndefined()
})

test('fields and no-capture regions are not read', async ({ page }) => {
  const run = newRun()
  await heatOn(page, run)
  await start(page, run)
  await expect.poll(() => heatJs(page, run)).toBe(1)
  await page.locator('#name').scrollIntoViewIfNeeded()
  for (const s of ['#name', '#msg', '#secret-btn']) await clickAt(page, s, 'left', 3)
  await page.waitForTimeout(500)
  await hide(page)
  await expect.poll(async () => (await leaves(page, run)).length).toBe(1)
  const p = (await leaves(page, run))[0]?.properties ?? {}
  expect(p.$oclick).toBeUndefined()
  // the form's own blank area may be rested on; a field or the masked region never is
  expect(JSON.stringify(p.$hover ?? [])).not.toMatch(/input|textarea|select|#name|#msg|secret/)
})

test('consent pending: nothing loads and nothing is sent', async ({ page }) => {
  const run = newRun()
  await heatOn(page, run)
  await start(page, run, { grant: false })
  await page.mouse.click(50, 300)
  await page.waitForTimeout(1500)
  await hide(page)
  await page.waitForTimeout(300)
  expect((await log(page, run)).requests).toBe(0)
  expect(await heatJs(page, run)).toBe(0)
})

test('revoke stops the module: nothing more is sent', async ({ page }) => {
  const run = newRun()
  await heatOn(page, run)
  await start(page, run)
  await expect.poll(() => heatJs(page, run)).toBe(1)
  await page.evaluate(() => window.datacub.consent.revoke())
  const before = (await log(page, run)).requests
  await clickAt(page, '#plain', 'left', 2)
  await page.waitForTimeout(1200)
  await hide(page)
  await page.waitForTimeout(500)
  expect((await log(page, run)).requests).toBe(before)
  expect((await events(page, run)).filter((e) => e.event === '$pageleave')).toHaveLength(0)
})
