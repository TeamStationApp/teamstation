// Throwaway trial, never merged: what the page reads in each frame as Safari's
// Top toolbar hides and shows, with one variant per hide (`?ease=a,b,…`).
// `asis`: the code as built. `nogrow`: `#root` without the carry. `hold`: the
// viewport height kept at what it was at rest. `holdnogrow`: both.
// `holdlate`: `hold`, and `#root` grows for 250 ms after the step only.
;(() => {
  const list = (new URLSearchParams(location.search).get('ease') ?? '')
    .split(',')
    .filter(Boolean)
  if (list.length === 0) return
  const OFFSET = '--scoring-viewport-offset'
  const html = document.documentElement
  const sheet = document.createElement('style')
  document.head.append(sheet)
  const ruler = document.createElement('div')
  ruler.style.cssText =
    'position:absolute;top:0;left:0;width:0;height:100svh;visibility:hidden;contain:strict'
  const NOGROW =
    'html.scoring-viewport #root{height:calc(var(--scoring-viewport-height) + var(--scoring-viewport-offset, 0px)) !important}'
  let rest = 0
  let turn = -1
  let last = 0
  let stepAt = 0
  let rows = []
  let seen = ''
  // Trial 4: `asis`; `cut`: `#root` grows only for 100 ms as the toolbar
  // shows; `cuthold`: that, and the insets held while the scorer is carried.
  const use = () => {
    window.holdInsets = list[Math.max(0, turn) % list.length] === 'cuthold'
  }
  use()
  const raw = document.createElement('div')
  raw.style.cssText =
    'position:absolute;width:0;height:0;visibility:hidden;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)'
  const bar = document.createElement('div')
  bar.style.cssText =
    'position:absolute;top:0;left:0;height:8px;width:0;background:#f0f;z-index:99;pointer-events:none'
  const row = tag => {
    const scorer = document.querySelector('[data-testid="scoring-viewport"]')
    const values = [
      Math.round(scrollY * 10) / 10,
      Math.round(visualViewport.pageTop * 10) / 10,
      Math.round(visualViewport.height),
      html.clientHeight,
      innerHeight,
      ruler.offsetHeight,
      document.querySelector('#root')?.offsetHeight ?? 0,
      scorer?.offsetHeight ?? 0,
      parseFloat(getComputedStyle(raw).paddingTop) || 0,
      parseFloat(getComputedStyle(raw).paddingBottom) || 0,
      parseFloat(
        getComputedStyle(
          document.querySelector('[data-field-insets]') ?? document.body
        ).paddingBottom
      ) || 0,
      Math.round(
        (document
          .querySelector('[data-testid="scoring-deck"]')
          ?.getBoundingClientRect().bottom ?? 0) -
          (scorer?.getBoundingClientRect().top ?? 0)
      ),
      scorer?.getAnimations().length ?? 0,
      parseFloat(html.style.getPropertyValue(OFFSET)) || 0,
      parseFloat(html.style.getPropertyValue('--scoring-viewport-carry')) || 0
    ]
    const key = values.join()
    if (key === seen || rows.length > 70) return
    seen = key
    rows.push([tag, Math.round(performance.now() - stepAt), ...values])
  }
  const tick = now => {
    const scorer = document.querySelector('[data-testid="scoring-viewport"]')
    if (scorer) {
      if (bar.parentElement !== scorer) scorer.append(bar, ruler, raw)
      if (rest === 0 && scrollY === 0) rest = scorer.offsetHeight
      const ms = now - stepAt
      bar.style.width =
        (stepAt > 0 && ms < 600 ? 4 + Math.max(0, ms) / 4 : 0) + 'px'
      row('f')
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  for (const target of [window, visualViewport])
    for (const type of ['resize', 'scroll'])
      target.addEventListener(type, () =>
        row((target === window ? 'w' : 'v') + type[0])
      )
  window.trialRows = () => ({
    mode: list[Math.max(0, turn) % list.length],
    turn,
    rest,
    rows
  })
  new MutationObserver(() => {
    const now = parseFloat(html.style.getPropertyValue(OFFSET)) || 0
    const step = now - last
    if (step === 0) return
    last = now
    if (Math.abs(step) < 40) return
    stepAt = performance.now()
    if (now !== 0) {
      rows = rows.slice(-6)
      sheet.textContent = ''
      if (turn < 0) turn = 0
      return
    }
    if (list[Math.max(0, turn) % list.length] !== 'asis')
      setTimeout(() => {
        sheet.textContent = NOGROW
      }, 100)
    // The next hide is the next variant's.
    setTimeout(() => {
      turn += 1
      use()
    }, 1900)
  }).observe(html, { attributes: true, attributeFilter: ['style'] })
})()
