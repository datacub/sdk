import { expect, test } from '@playwright/test'
import { KEY, log, newRun } from './helpers.ts'

// The heatmap view: the dashboard opens a site with #datacub-heatmap=<token>. That tab loads the
// layer from the ingestion host and tracks nothing, on this page and the next ones of the tab.
const TOKEN = 'eyJwIjoiYWJjIn0.c2lnbmF0dXJlLXNpZ25hdHVyZQ'
declare global {
  interface Window {
    __heatmap?: number
  }
}

const init = (run: string) =>
  `window.datacub.init(${JSON.stringify(KEY)}, { apiHost: location.origin + '/r/${run}' })`

test('a heatmap link loads the layer, leaves the address and sends nothing', async ({ page }) => {
  const run = newRun()
  await page.goto(`/page.html#datacub-heatmap=${TOKEN}`)
  await page.evaluate(init(run))
  await expect.poll(() => page.evaluate(() => window.__heatmap)).toBe(1)
  expect(new URL(page.url()).hash).toBe('')
  // handed to the layer, and a flag for the next pages of this tab; never a cookie, and the token
  // itself is never stored
  expect(
    await page.evaluate(() => (window as { __datacub_heatmap?: string }).__datacub_heatmap),
  ).toBe(TOKEN)
  expect(await page.evaluate(() => sessionStorage.getItem('datacub_heatmap'))).toBe('1')
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(TOKEN)
  expect(await page.evaluate(() => document.cookie)).not.toContain('heatmap')
  expect(await page.evaluate(() => document.cookie)).not.toContain(TOKEN)
  await page.evaluate(() => window.datacub.track('in_heatmap'))
  // a new page in the same tab keeps the view
  await page.goto('/page.html')
  await page.evaluate(init(run))
  await expect.poll(() => page.evaluate(() => window.__heatmap)).toBe(1)
  await page.waitForTimeout(1500)
  const l = await log(page, run)
  expect(l.requests).toBe(0)
  expect((l as unknown as { heatmap: number }).heatmap).toBe(2)
})

test('an ordinary visit never loads the layer', async ({ page }) => {
  const run = newRun()
  await page.goto('/page.html#datacub-heatmap=short')
  await page.evaluate(init(run))
  await page.evaluate(() => window.datacub.track('ordinary'))
  await expect.poll(async () => (await log(page, run)).requests).toBeGreaterThan(0)
  expect(await page.evaluate(() => window.__heatmap)).toBeUndefined()
  expect(((await log(page, run)) as unknown as { heatmap: number }).heatmap).toBe(0)
})

test('a tab that refuses storage still opens the heatmap view', async ({ page }) => {
  const run = newRun()
  await page.addInitScript(() => {
    for (const m of ['getItem', 'setItem'] as const)
      Storage.prototype[m] = () => {
        throw new Error('blocked')
      }
  })
  await page.goto(`/page.html#datacub-heatmap=${TOKEN}`)
  await page.evaluate(init(run))
  await expect.poll(() => page.evaluate(() => window.__heatmap)).toBe(1)
  await page.waitForTimeout(1000)
  expect((await log(page, run)).requests).toBe(0)
})
