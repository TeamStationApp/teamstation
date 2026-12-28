// Loaded only by the isolated, staged fixture. Send measurements in OPTIONS
// paths so the suite can read them from the stack's existing forwarded-request
// log even when the phone browser exposes no DOM text through accessibility.
;(() => {
  const query = new URLSearchParams(window.location.search)
  const run = query.get('run')
  const reference = window.location.pathname.endsWith('/reference.html')
  const game = query.get('game')
  if (
    !/^[a-f0-9-]{36}$/.test(run) ||
    (!reference && !/^[\w-]+$/.test(game ?? ''))
  ) {
    throw new Error('Invalid scoring viewport fixture')
  }
  // `cold` begins on the game's page. What scoring asks the server for when it
  // is then opened waits, so its loading view is what slides in. The wait is
  // well under the 1.5 s after which scoring opens without a roster.
  const cold = query.has('cold')
  if (!reference)
    window.history.replaceState(
      null,
      '',
      '/games/' + game + (cold ? '' : '/score')
    )
  if (cold) {
    const send = window.fetch.bind(window)
    window.fetch = async (...request) => {
      if (document.querySelector('[data-testid="scoring-loading"]'))
        await new Promise(resolve => setTimeout(resolve, 700))
      return await send(...request)
    }
  }
  const documentId = crypto.randomUUID()
  const probe = document.createElement('div')
  probe.style.cssText =
    'position:fixed;top:0;left:0;height:100svh;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);box-sizing:border-box'
  if (document.body != null) document.body.append(probe)
  else
    document.addEventListener(
      'DOMContentLoaded',
      () => document.body.append(probe),
      {
        once: true
      }
    )
  const rectOf = selector => {
    const rect = document.querySelector(selector)?.getBoundingClientRect()
    if (!rect) return undefined
    const { top, bottom, left, right, width, height } = rect
    return { top, bottom, left, right, width, height }
  }
  const box = id => rectOf('[data-testid="' + id + '"]')
  // How far the scorer has been from the visible top, in any frame so far:
  // its place in its scene, which slides, against the window's scroll. It is
  // 0 for a scorer that follows the scroll, also under a pushed page. Frames
  // in which the scorer is animated are left out: it is then off the scroll on
  // purpose, against Safari's own slide, which no page can see.
  let rootDrift
  // What an open scoring menu has kept in every frame since it opened: the
  // least and the greatest space between its foot and the deck, and how far
  // its submenu has been from its row. A panel's box stands where it settles
  // from its first frame. One on its way out has no name, and does not count.
  // Both stay as they were once the menu has closed, until one opens again.
  let menuGaps
  let submenuDrift
  let menuOpen = false
  // Where the deck has stood in the scorer from the frame before the last
  // carry began to the first frame after it: the least and the greatest
  // distance of its top from the scorer's. The carry moves both alike.
  let deckPlaces
  let deckPlace
  let carried = false
  const watchDeck = scorer => {
    const deck = box('scoring-deck')
    if (!scorer || !deck) return
    const place = deck.top - scorer.getBoundingClientRect().top
    const carries = scorer.getAnimations().length > 0
    if (carries && !carried) {
      const before = deckPlace ?? place
      deckPlaces = { least: before, greatest: before }
    }
    if (carries || carried)
      deckPlaces = {
        least: Math.min(deckPlaces.least, place),
        greatest: Math.max(deckPlaces.greatest, place)
      }
    carried = carries
    deckPlace = place
  }
  const watchMenus = () => {
    const panel = rectOf(
      '[aria-label="More scoring actions"], [aria-label$=" in Play outcomes"]'
    )
    const deck = box('scoring-deck')
    if (!panel || !deck) {
      menuOpen = false
      return
    }
    if (!menuOpen) {
      menuOpen = true
      menuGaps = undefined
      submenuDrift = undefined
    }
    const gap = deck.top - panel.bottom
    menuGaps = {
      least: Math.min(menuGaps?.least ?? gap, gap),
      greatest: Math.max(menuGaps?.greatest ?? gap, gap)
    }
    for (const [submenu, row] of [
      ['Batter base', '[data-more="Put Batter on Base"]'],
      ['Batter Out options', '[data-outcome="Batter Out"]']
    ]) {
      const from = rectOf(row)
      const to = rectOf('[aria-label="' + submenu + '"]')
      if (from && to)
        submenuDrift = Math.max(submenuDrift ?? 0, Math.abs(to.top - from.top))
    }
  }
  const follow = () => {
    watchMenus()
    const scorer =
      document.querySelector('[data-testid="scoring-viewport"]') ??
      document.querySelector('[data-testid="scoring-loading"]')
    watchDeck(scorer)
    const scene = scorer?.closest('[data-scene]')
    if (scene && !scorer.getAnimations().length) {
      const place =
        scorer.getBoundingClientRect().top - scene.getBoundingClientRect().top
      rootDrift = Math.max(rootDrift ?? 0, Math.abs(place - window.scrollY))
    }
    window.requestAnimationFrame(follow)
  }
  window.requestAnimationFrame(follow)
  const matrix = query.has('geometry')
  const timer = setInterval(() => {
    if (document.hidden) return
    const root = box('scoring-viewport')
    const strip = box('scoring-notice-strip')
    const deck = box('scoring-deck')
    if (
      !reference &&
      (!root ||
        !deck ||
        !strip ||
        !document.querySelector('canvas[data-field-ready="true"]'))
    )
      return
    const viewport = window.visualViewport
    const insets = window.getComputedStyle(probe)
    // The visible top as the boxes are read, from the window's own top. While
    // iOS 27 hides a Top toolbar, `offsetTop` is 103 with that top visible.
    const top = viewport ? viewport.pageTop - window.scrollY : 0
    const bottom = top + (viewport?.height ?? window.innerHeight)
    let exposed
    if (root && bottom > root.bottom + 2) {
      let el = document.elementFromPoint(
        window.innerWidth / 2,
        (bottom + root.bottom) / 2
      )
      while (
        el &&
        window.getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)'
      )
        el = el.parentElement
      exposed = el && window.getComputedStyle(el).backgroundColor
    }
    const data = {
      menu: rectOf('[aria-label="Open scoring menu"]'),
      ...(matrix && {
        holder: box('scoring-field-holder'),
        face: rectOf('[data-position="C"]'),
        side: box('scoring-side'),
        boxScore: box('replay-box-score'),
        logText: document.querySelector(
          '[data-testid="remote-scoring-update-lines"]'
        )?.textContent,
        undo: document
          .querySelector('[aria-label^="Undo "]')
          ?.getAttribute('aria-label'),
        collapsed: !!document.querySelector(
          '[aria-label="Expand scoring updates"]'
        ),
        landmarks: window.scoringLandmarks?.(
          Number(query.get('radius')),
          Number(query.get('angle'))
        ),
        buttons: Object.fromEntries(
          [
            'Ball',
            'Called Strike',
            'Collapse scoring updates',
            'Expand scoring updates',
            'Dismiss scoring updates',
            'Open scoring menu',
            'Set Team Rosters',
            'Cancel'
          ].map(label => [
            label,
            rectOf(
              '[aria-label="' +
                label +
                '"]:not([aria-disabled="true"]):not(:disabled)'
            )
          ])
        )
      }),
      documentId,
      width: window.innerWidth,
      small: probe.getBoundingClientRect().height,
      top,
      bottom,
      scrollY: window.scrollY,
      root,
      rootDrift,
      menuGaps,
      submenuDrift,
      deckPlaces,
      strip,
      deck,
      layers: {
        more: rectOf('[aria-label="More scoring actions"]'),
        baseRow: rectOf('[data-more="Put Batter on Base"]'),
        basePanel: rectOf('[aria-label="Batter base"]'),
        outcomes: rectOf('[aria-label="Swing in Play outcomes"]'),
        outRow: rectOf('[data-outcome="Batter Out"]'),
        outPanel: rectOf('[aria-label="Batter Out options"]'),
        history: box('scoring-tag-history'),
        undo: rectOf('[aria-label^="Undo "]')
      },
      catcher: document
        .querySelector('[data-position="C"]')
        ?.getBoundingClientRect().bottom,
      log: box('remote-scoring-updates'),
      logBand: box('scoring-log-band'),
      notice: box('scoringNotice'),
      noticeText: document.querySelector('[data-testid="scoringNotice"]')
        ?.textContent,
      noticeTextBottom: document
        .querySelector('[data-testid="scoringNotice"] [aria-label]')
        ?.getBoundingClientRect().bottom,
      page: window.getComputedStyle(document.documentElement).backgroundColor,
      exposed,
      insets: [
        insets.paddingTop,
        insets.paddingRight,
        insets.paddingBottom,
        insets.paddingLeft
      ].map(parseFloat)
    }
    const channel = reference ? 'reference' : 'scoring'
    const payload = btoa(
      String.fromCharCode(...new TextEncoder().encode(JSON.stringify(data)))
    )
      .replaceAll('/', '_')
      .replaceAll('+', '-')
    fetch(
      '/api/v1/viewport-observation/' + run + '/' + channel + '/' + payload,
      { method: 'OPTIONS', credentials: 'omit', cache: 'no-store' }
    ).catch(() => {})
  }, 500)
  window.addEventListener('pagehide', () => clearInterval(timer), {
    once: true
  })
})()
