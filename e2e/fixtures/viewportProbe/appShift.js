// Diagnostic only: records where the app shell and the scorer stand in every
// frame, and tries two ways of following the window's scroll.
;(() => {
  const query = new URLSearchParams(location.search)
  const run = query.get('shiftRun')
  if (run == null) return
  const variant = query.get('shift') ?? 'none'
  const scorer =
    '#root [style*="--scoring-viewport-height"]:not(#root [style*="--scoring-viewport-height"] [style*="--scoring-viewport-height"])'
  const css = {
    none: '',
    shell:
      'html.scoring-viewport #root{position:relative;top:var(--shift,0px)}',
    scorer:
      'html.scoring-viewport #root{height:calc(var(--scoring-viewport-height) + var(--shift,0px))!important}' +
      scorer +
      '{top:var(--shift,0px)!important}'
  }[variant]
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
  const html = document.documentElement
  const follow = () => {
    if (variant !== 'none')
      html.style.setProperty('--shift', Math.max(0, window.scrollY) + 'px')
  }
  for (const target of [window, window.visualViewport]) {
    target.addEventListener('resize', follow)
    target.addEventListener('scroll', follow)
  }
  const started = performance.now()
  let rows = []
  let was = ''
  const frame = () => {
    const root = document.getElementById('root')?.getBoundingClientRect()
    const own = document.querySelector(scorer)?.getBoundingClientRect()
    const vv = window.visualViewport
    const round = n => (n == null ? null : Math.round(n))
    const now = [
      round(window.scrollY),
      round(vv.offsetTop),
      round(vv.height),
      html.clientHeight,
      html.classList.contains('scoring-viewport') ? 1 : 0,
      round(root?.top),
      round(root?.height),
      round(own?.top),
      round(own?.left),
      document.activeElement?.tagName ?? null,
      html.scrollHeight
    ]
    if (String(now) !== was) {
      was = String(now)
      rows.push([Math.round(performance.now() - started), ...now])
    }
    window.requestAnimationFrame(frame)
  }
  window.requestAnimationFrame(frame)
  let batch = 0
  setInterval(() => {
    const sent = rows.splice(0, 40)
    const body = btoa(
      JSON.stringify({
        batch: batch++,
        clock: Date.now(),
        since: Math.round(performance.now() - started),
        path: location.pathname.split('/').slice(1, 2)[0],
        rows: sent
      })
    )
      .replaceAll('/', '_')
      .replaceAll('+', '-')
    fetch('/api/v1/viewport-observation/' + run + '/app/' + body, {
      method: 'OPTIONS',
      credentials: 'omit',
      cache: 'no-store'
    }).catch(() => {})
  }, 500)
})()
