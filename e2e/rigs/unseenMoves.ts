import type { WebSession } from '../core/spec'
import { expression, waitForExpression } from '../core/webReads'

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

/**
 * The middle of the part of what `css` names that a view held, at no opacity,
 * lies over: null while none does. A part too thin to tap is none.
 */
const UNDER_HELD = (css: string): string => `(() => {
  const under = document.querySelector(${JSON.stringify(css)})
  if (under === null) return null
  const target = under.getBoundingClientRect()
  for (const move of window.__heldMoves) {
    if (getComputedStyle(move.effect.target).opacity !== '0') continue
    const over = move.effect.target.getBoundingClientRect()
    const left = Math.max(target.left, over.left)
    const right = Math.min(target.right, over.right)
    const top = Math.max(target.top, over.top)
    const bottom = Math.min(target.bottom, over.bottom)
    if (right - left >= 8 && bottom - top >= 8)
      return [(left + right) / 2, (top + bottom) / 2]
  }
  return null
})()`

/** Where what `css` names stands, and where each view held does, in words. */
const PLACES = (css: string): string => `(() => {
  const place = node => {
    if (node === null) return 'not on the page'
    const { top, bottom } = node.getBoundingClientRect()
    return 'at ' + Math.round(top) + ' to ' + Math.round(bottom)
  }
  const held = window.__heldMoves
    .filter(move => move.effect.getComputedTiming().progress !== null)
    .map(move => move.effect.target)
  return 'it is ' + place(document.querySelector(${JSON.stringify(css)})) + ', ' +
    (held.length === 0
      ? 'and no view is held'
      : 'and held are ' + held
          .map(view => JSON.stringify(view.textContent.slice(0, 40)) + ' ' + place(view))
          .join(', '))
})()`

/** What takes the next tap says its name. */
const WATCH_TAP = `(() => {
  window.__tapped = 'nothing: no tap came'
  document.addEventListener('click', ({ target }) => {
    const named = target.closest('[aria-label]')
    window.__tapped = named === null
      ? 'nothing named: ' + target.textContent
      : named.getAttribute('aria-label')
  }, { capture: true, once: true })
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
  await expression(web, HOLD(words))
}

/**
 * Taps what `css` names, with the mouse itself, where a view held lies over
 * it; answers the name of what took the tap. When none comes to lie over it
 * no tap is made, and it says so: that is a move the scenario did not bring
 * about, not a tap the page lost.
 */
export async function tapUnderHeld(
  web: WebSession,
  css: string
): Promise<string> {
  try {
    await waitForExpression(web, UNDER_HELD(css), { timeout: 15000 })
  } catch (error) {
    throw new Error(
      `No tap was made: no view held came to lie over ${css}; ${await expression<string>(web, PLACES(css))}`,
      { cause: error }
    )
  }
  await expression(web, WATCH_TAP)
  // The page looks at its moves once a frame: it finds one that `HOLD` has
  // just set there with its next look.
  await web.web.evaluate(async () => {
    await new Promise<void>(resolve => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          resolve()
        })
      })
    })
  })
  const [x, y] = await expression<[number, number]>(web, UNDER_HELD(css))
  await web.m.tapOn({ point: `${Math.round(x)},${Math.round(y)}` })
  return await expression<string>(web, 'window.__tapped')
}

/** Lets the views held go on their way. */
export async function letGo(web: WebSession): Promise<void> {
  await expression(web, LET_GO)
}
