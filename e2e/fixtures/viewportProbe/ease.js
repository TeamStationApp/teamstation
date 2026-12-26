// Throwaway trial, never merged: carries each step of the scorer's offset
// along the curve Safari slides the page by. `?ease=a,b,…` takes the next
// variant each time the toolbar starts to hide: `today` (no offset), `fix`
// (one step), or `<lag ms>` (the curve, that far along at the step).
;(() => {
  const list = (new URLSearchParams(location.search).get('ease') ?? '')
    .split(',')
    .filter(Boolean)
  if (list.length === 0) return
  const NAME = '--scoring-viewport-offset'
  const html = document.documentElement
  const sheet = document.createElement('style')
  document.head.append(sheet)
  // Taller than the offset, so nothing opens above the scorer as it is carried.
  const band =
    '[data-testid="scoring-viewport"]{box-shadow:0 calc(-130px - var(' +
    NAME +
    ', 0px)) 0 0 rgb(79,121,56) !important}'
  const W = 0.0195
  const left = ms => (1 + W * ms) * Math.exp(-W * ms)
  let turn = -1
  let mode = list[0]
  let last = 0
  const use = next => {
    mode = next
    sheet.textContent =
      mode === 'today'
        ? ':root{' + NAME + ':0px !important}'
        : mode === 'fix'
          ? ''
          : band
  }
  use(mode)
  const carry = (from, curve, ms) => {
    const scorer = document.querySelector('[data-testid="scoring-viewport"]')
    const frames = Array.from({ length: 31 }, (_, i) => ({
      transform: 'translateY(' + from * curve((ms * i) / 30) + 'px)'
    }))
    frames[30] = { transform: 'translateY(0px)' }
    scorer?.animate(frames, { duration: ms, composite: 'add' })
  }
  new MutationObserver(() => {
    const now = parseFloat(html.style.getPropertyValue(NAME)) || 0
    const step = now - last
    if (step === 0) return
    if (last === 0) {
      turn += 1
      use(list[turn % list.length])
    }
    last = now
    const lag = Number(mode)
    if (!(lag >= 0) || mode === '') return
    // The small step is not Safari's slide: it only has to be eased.
    if (Math.abs(step) < 40) carry(-step, left, 420)
    else carry(-step, t => left(t + lag), 420)
  }).observe(html, { attributes: true, attributeFilter: ['style'] })
})()
