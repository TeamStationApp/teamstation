// React's development build times every render with `performance.measure`, each
// with the props that changed, where a console can show them (`timeStamp`).
// Node keeps them all: over a million, and most of the heap, by the end of a
// long file. Nobody reads them here, and React looks once, as it loads.
console.timeStamp = undefined
const { JSDOM } = require('jsdom')
const { performance: nodePerformance } = require('node:perf_hooks')
const dom = new JSDOM(
  '<!doctype html><html><head></head><body></body></html>',
  { url: 'http://localhost/', pretendToBeVisual: true }
)
for (const key of [
  'window',
  'document',
  'navigator',
  'localStorage',
  'HTMLElement',
  'ShadowRoot',
  'HTMLCanvasElement',
  'Element',
  'Node',
  'MutationObserver',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame'
]) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value:
      typeof dom.window[key] === 'function' &&
      /^(getComputedStyle|request|cancel)/.test(key)
        ? dom.window[key].bind(dom.window)
        : dom.window[key]
  })
}
// Reanimated starts animations with Node's performance clock. JSDOM rAF has
// its own time origin, so supply the same clock to each frame callback.
function installAnimationFrames() {
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    writable: true,
    value: callback =>
      dom.window.requestAnimationFrame(() => callback(performance.now()))
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    writable: true,
    value: dom.window.cancelAnimationFrame.bind(dom.window)
  })
}
installAnimationFrames()
// JSDOM plays no CSS animation: none is ever running, unless a test says so.
dom.window.Element.prototype.getAnimations = () => []
globalThis.IS_REACT_ACT_ENVIRONMENT = true
// A browser that can decode the video (HEVC, through Media Source), so the
// player draws a picture rather than saying it cannot (`playable.ts`). It
// takes nothing hls.js asks about, so hls.js still stays out of a test page.
globalThis.MediaSource = {
  isTypeSupported: type => /hvc1|hev1/.test(type)
}
// JSDOM has no layout. React Native Web's observer stays silent, as before:
// tests deliver its layouts through `__reactLayoutHandler`. A virtualized
// list (Legend List) observes border boxes instead, and a browser reports
// those both when observation starts and whenever layout changes. Report a
// scroll viewport as filling the window at first, then every layout a test
// delivers to an element, to the border-box observers of that element.
const borderBoxObservers = new Map()
/** Forgets an element nothing observes: it would keep its whole page. */
function stopObserving(target, observer) {
  const observers = borderBoxObservers.get(target)
  observers?.delete(observer)
  if (observers?.size === 0) borderBoxObservers.delete(target)
}
function reportBorderBox(target, size) {
  for (const observer of borderBoxObservers.get(target) ?? [])
    observer.callback(
      [
        {
          target,
          contentRect: { left: 0, top: 0, ...size },
          borderBoxSize: [{ blockSize: size.height, inlineSize: size.width }]
        }
      ],
      observer
    )
}
globalThis.ResizeObserver = class {
  constructor(callback) {
    this.callback = callback
  }

  observe(target, options) {
    if (options?.box !== 'border-box') return
    const observers = borderBoxObservers.get(target) ?? new Set()
    observers.add(this)
    borderBoxObservers.set(target, observers)
    if (typeof target.getScrollableNode !== 'function') return
    queueMicrotask(() => {
      if (!borderBoxObservers.get(target)?.has(this)) return
      const rect = target.getBoundingClientRect()
      const root = document.documentElement
      reportBorderBox(
        target,
        rect.width > 0 && rect.height > 0
          ? { width: rect.width, height: rect.height }
          : {
              width: root.clientWidth || window.innerWidth,
              height: root.clientHeight || window.innerHeight
            }
      )
    })
  }

  unobserve(target) {
    stopObserving(target, this)
  }

  disconnect() {
    for (const target of borderBoxObservers.keys()) stopObserving(target, this)
  }
}
window.ResizeObserver = globalThis.ResizeObserver
Object.defineProperty(
  globalThis.HTMLElement.prototype,
  '__reactLayoutHandler',
  {
    configurable: true,
    get() {
      // A view watched only by a border-box observer takes layouts too.
      if (
        this.__testLayoutHandler == null &&
        (borderBoxObservers.get(this)?.size ?? 0) > 0
      )
        return event => {
          const { width, height } = event.nativeEvent.layout
          reportBorderBox(this, { width, height })
        }
      return this.__testLayoutHandler
    },
    set(handler) {
      this.__testLayoutHandler =
        typeof handler !== 'function'
          ? handler
          : event => {
              const result = handler(event)
              const layout = event?.nativeEvent?.layout
              if (layout != null && borderBoxObservers.has(this))
                reportBorderBox(this, {
                  width: layout.width,
                  height: layout.height
                })
              return result
            }
    }
  }
)
// The virtualized list compensates scrolling with `scrollBy`.
globalThis.HTMLElement.prototype.scrollBy ??= function (options) {
  this.scrollTop += options?.top ?? 0
  this.scrollLeft += options?.left ?? 0
}
// The test page prefers reduced motion, so a screen suite sees one screen at
// a time rather than two mid-slide; a suite about motion stubs
// `AccessibilityInfo` for itself.
window.matchMedia = query => ({
  matches: query === '(prefers-reduced-motion: reduce)',
  media: query,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {}
})
globalThis.HTMLElement.prototype.setPointerCapture = function () {}
globalThis.HTMLElement.prototype.releasePointerCapture = function () {}
globalThis.HTMLElement.prototype.hasPointerCapture = function () {
  return false
}
// A test that runs out of time must not fail the tests after it: its body ends
// before mocha goes on to them.
require('./timedOutBody.cjs')
exports.mochaHooks = {
  beforeAll() {
    // Worklets installs a zero-delay timeout rAF while importing in test mode,
    // but leaves JSDOM's cancelAnimationFrame in place. Restore a matching pair
    // after imports: otherwise unmounted frame loops survive cancellation and
    // spin forever when a later test advances fake setTimeout timers.
    installAnimationFrames()
  },
  afterEach() {
    // React's development build writes a timing entry for every component it
    // renders, and nothing else clears them: in a process of many tests they
    // pile up until it runs out of memory. Node's own performance object, so
    // a test that fakes timers or replaces window.performance still clears it.
    nodePerformance.clearMeasures()
    nodePerformance.clearMarks()
    document.body.replaceChildren()
    globalThis.localStorage.clear()
    window.history.replaceState(null, '', '/')
  },
  async afterAll() {
    dom.window.close()
    await testDatabaseDrops(this)
  }
}

/** How long the process's end waits for its queued test database drops. */
const DROPS_WAIT_MS = 60000

/**
 * Waits, once the process's tests are done, for the test database drops it
 * queued (`dropLater`) and its orphan sweep: mocha's `--exit` ends the process
 * as soon as this hook returns, before a drop still queued has run. A slow
 * cluster gets DROPS_WAIT_MS, never a failed hook; what is left then is the
 * next process's orphan sweep's. A process that never loaded the queue queued
 * nothing.
 */
async function testDatabaseDrops(context) {
  const queue =
    require.cache[
      require('node:path').join(__dirname, '../migrate/testDatabase.ts')
    ]
  if (queue == null) return
  context.timeout(DROPS_WAIT_MS + 5000)
  const waited = new AbortController()
  try {
    await Promise.race([
      queue.exports.dropsDone(),
      require('node:timers/promises')
        .setTimeout(DROPS_WAIT_MS, undefined, { signal: waited.signal })
        .then(() => {
          console.error(
            `test database drops still running after ${DROPS_WAIT_MS} ms; the next process sweeps them`
          )
        })
        // Aborted once the drops are done.
        .catch(() => {})
    ])
  } finally {
    waited.abort()
  }
}
