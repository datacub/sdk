// Heat module (heatmap detail): what each page view adds to its $pageleave, as the change since the
// previous $pageleave of the same view. The core loads it only when the project turned heatmap detail
// on (the batch answer says heat: 1) and hands over window.__datacub; without that handshake it
// does nothing. It never reads text, a value or a field, and never throws into the page.
//   $at  10 integers: ms each tenth of the document was in the viewport while the page was visible
//   $hv  [[sig, ms, x, y]]: desktop pointer rest time per element and the average spot inside it
//   $oc  [[sig, x, y, tag]]: clicks on things that are not controls (the core sends them in)
// Nothing is collected while tracking is off (consent pending, revoked).
// biome-ignore lint/suspicious/noExplicitAny: the core's hook object
type A = any

export {}

const h: A = (window as A).__datacub

if (h?.s && !h.m)
  try {
    const R = Math.round
    const now = () => performance.now()
    const visible = () => document.visibilityState === 'visible'
    const on = () => !!h.a()

    // ---- attention: which tenths of the page were on screen
    let at: number[] = Array(10).fill(0)
    let lastAt = 0 // when the attention timer last ran, 0 while the page was hidden
    const attend = () => {
      const t = now()
      const dt = lastAt ? Math.min(t - lastAt, 1000) : 0
      lastAt = visible() ? t : 0
      if (!on()) {
        at.fill(0)
        return
      }
      if (!dt) return
      // the module's only layout reads
      const H = document.documentElement.scrollHeight
      if (!H) return
      const top = scrollY
      const bottom = top + innerHeight
      for (let i = 0; i < 10; i++)
        if (top < ((i + 1) * H) / 10 && bottom > (i * H) / 10) at[i] = (at[i] ?? 0) + dt
    }
    setInterval(attend, 500)
    document.addEventListener('visibilitychange', () => {
      attend()
      lastAt = visible() ? now() : 0
      sample()
    })

    // ---- pointer: rest time per element, desktop only
    // per element: [ms, sum of x * ms, sum of y * ms]
    let hv = new Map<string, [number, number, number]>()
    const fine = matchMedia('(pointer: fine)').matches
    const cache = new WeakMap<Element, string>()
    let px = -1
    let py = -1
    let moved = 0 // when the pointer last moved
    let lastS = 0 // when the pointer timer last ran
    // the rest since the last move: counted only if the pointer moves again within 5 s of settling
    let pend: [string, number, number, number] | undefined
    let timer = 0
    const commit = () => {
      if (pend) {
        const e = hv.get(pend[0])
        if (e) {
          e[0] += pend[1]
          e[1] += pend[2]
          e[2] += pend[3]
        } else if (hv.size < 200) hv.set(pend[0], [pend[1], pend[2], pend[3]])
      }
      pend = undefined
    }
    const tick = () => {
      try {
        const t = now()
        const dt = Math.min(t - lastS, 500)
        lastS = t
        if (px < 0 || !visible() || !on()) return
        if (t - moved > 5000) {
          pend = undefined // a pause over 5 s says nothing about interest
          clearInterval(timer) // the next move starts it again
          timer = 0
          return
        }
        const under = document.elementFromPoint(px, py)
        const el = under && (under.closest(h.c) || under)
        if (!el || el.closest(h.n) || el === document.body || el === document.documentElement)
          return commit()
        const g: string = cache.get(el) ?? h.s(el)
        cache.set(el, g)
        const s = g && h.p(el, px, py)
        if (!s) return commit()
        if (pend && pend[0] !== g) commit()
        const q: [string, number, number, number] = pend ?? [g, 0, 0, 0]
        pend = q
        q[1] += dt
        q[2] += s[0] * dt
        q[3] += s[1] * dt
      } catch {}
    }
    const sample = () => {
      if (px >= 0 && visible() && !timer) {
        lastS = now()
        timer = setInterval(tick, 100) as unknown as number
      } else if ((px < 0 || !visible()) && timer) {
        commit()
        clearInterval(timer)
        timer = 0
      }
    }
    if (fine) {
      document.addEventListener(
        'pointermove',
        (e) => {
          if (e.pointerType !== 'mouse' || !on()) return
          commit()
          px = e.clientX
          py = e.clientY
          moved = now()
          sample()
        },
        { passive: true },
      )
      // the pointer left the window
      document.addEventListener(
        'pointerout',
        (e) => {
          if (!e.relatedTarget) {
            commit()
            px = py = -1
            sample()
          }
        },
        { passive: true },
      )
    }

    // ---- clicks on things that are not controls (called by the core's click handler)
    let oc: [string, number, number, string][] = []
    h.o = (g: string, x: number, y: number, tag: string) => {
      if (g && oc.length < 30) oc.push([g, x, y, tag])
    }

    // ---- what $pageleave carries, then a fresh start for the next one
    h.m = () => {
      const r: A = {}
      attend()
      commit()
      if (on()) {
        if (at.some((v) => v > 0)) r.$at = at.map(R)
        if (hv.size)
          r.$hv = [...hv]
            .sort((a, b) => b[1][0] - a[1][0])
            .slice(0, 30)
            .map(([g, [ms, sx, sy]]) => [g, R(ms), R(sx / ms), R(sy / ms)])
        if (oc.length) r.$oc = oc
      }
      at = Array(10).fill(0)
      hv = new Map()
      oc = []
      return r
    }
  } catch {}
