import type { WebSession } from '../core/spec'

/**
 * With Reduce Motion on, a view that something else on the page moves fades
 * out where it was and in where it goes, and lies unseen over what took its
 * place in between. These hold it there for a tap on what lies under it.
 */

/** Holds the moves of views that read `words` where they can't be seen. */
const HOLD = (words: string): string => `(() => {
  window.__heldMoves = []
  const look = () => {
    if (window.__heldMoves === undefined) return
    for (const move of document.getAnimations()) {
      if (
        !String(move.animationName).startsWith('REA-LAYOUT') ||
        !String(move.effect.target.textContent).includes(${JSON.stringify(words)})
      )
        continue
      // At every frame: what paces the move would play it on.
      move.pause()
      const { duration, delay } = move.effect.getComputedTiming()
      move.currentTime = delay + duration * 0.21
      if (window.__heldMoves.includes(move)) continue
      window.__heldMoves.push(move)
      // Reanimated takes a move's keyframes away once it should be over,
      // which would end this one: it goes on by a copy of them.
      const frames = [...document.styleSheets]
        // Not the icon font's, from another origin, which can't be read.
        .filter(sheet => sheet.href === null)
        .flatMap(sheet => [...sheet.cssRules])
        .find(rule => rule.name === move.animationName)
      const copy = document.createElement('style')
      copy.textContent = frames.cssText
      copy.className = 'held-move'
      document.head.append(copy)
    }
    requestAnimationFrame(look)
  }
  look()
})()`

/** Whether a view held lies over the middle of what `css` names. */
const UNDER_HELD = (css: string): string => `(() => {
  const under = document.querySelector(${JSON.stringify(css)})
  if (under === null) return false
  const { left, top, width, height } = under.getBoundingClientRect()
  return window.__heldMoves.some(move => {
    const over = move.effect.target.getBoundingClientRect()
    const x = left + width / 2, y = top + height / 2
    return (
      getComputedStyle(move.effect.target).opacity === '0' &&
      over.left < x && x < over.right && over.top < y && y < over.bottom
    )
  })
})()`

/** The middle of what `css` names; what takes the next tap says its name. */
const WATCH_TAP = (css: string): string => `(() => {
  document.addEventListener('click', ({ target }) => {
    const named = target.closest('[aria-label]')
    window.__tapped = named === null
      ? 'nothing named: ' + target.textContent
      : named.getAttribute('aria-label')
  }, { capture: true, once: true })
  const { left, top, width, height } = document
    .querySelector(${JSON.stringify(css)})
    .getBoundingClientRect()
  return [left + width / 2, top + height / 2]
})()`

const LET_GO = `(() => {
  const held = window.__heldMoves
  window.__heldMoves = undefined
  for (const move of held) move.play()
  // Past the end of what is left of them.
  setTimeout(() => {
    for (const copy of document.querySelectorAll('.held-move')) copy.remove()
  }, 2000)
})()`

/**
 * From now until `letGo`, stops each view that reads `words` as it moves,
 * where it can't be seen and still lies about where it was.
 */
export async function holdUnseen(
  web: WebSession,
  words: string
): Promise<void> {
  await web.page.evaluate(HOLD(words))
}

/**
 * Taps the middle of what `css` names, once a view held lies over it, with
 * the mouse itself; answers the name of what took the tap.
 */
export async function tapUnderHeld(
  web: WebSession,
  css: string
): Promise<string> {
  await web.page.waitForFunction(UNDER_HELD(css), { timeout: 15000 })
  const [x, y] = (await web.page.evaluate(WATCH_TAP(css))) as number[]
  await web.page.mouse.click(x, y)
  return String(await web.page.evaluate('window.__tapped'))
}

/** Lets the views held go on their way. */
export async function letGo(web: WebSession): Promise<void> {
  await web.page.evaluate(LET_GO)
}
