import { expect } from 'chai'

import type { PlaysApp } from '../plays/playsApp'
import type { LinkedSentence } from './clipGame'

/** The Recap page with a clip open, as a browser draws it. */
export interface ClipView {
  /** The page's own scroll, and the farthest it goes. */
  scroll: number
  scrollEnd: number
  /** The band the pills are in, its lower edge, and the glass over it. */
  pillsBottom: number
  bandBottom: number
  glassBottom: number
  /** The player's picture, or null with none open. */
  player: { x: number; y: number; w: number; h: number } | null
  video: {
    at: number
    paused: boolean
    muted: boolean
    rate: number
    ready: number
  } | null
  /** Drawn over the picture: a cover, a spinner, a message in its place. */
  covered: boolean
  waiting: boolean
  message: string | null
  /** Each sentence's own box: a link's, or a plain paragraph's. */
  tops: Record<string, number>
  links: string[]
}

// Sucrase would compile `?.` and `??` to helpers the page does not have, so
// nothing read in the page uses them.
export async function clipView(app: PlaysApp): Promise<ClipView> {
  return await app.web.page.evaluate(() => {
    const one = (id: string): Element | null =>
      document.querySelector('[data-testid="' + id + '"]')
    const article = one('recap-article')
    let page: Element | null = article
    while (page != null) {
      const { overflowY } = getComputedStyle(page)
      if (overflowY === 'auto' || overflowY === 'scroll') break
      page = page.parentElement
    }
    const bottom = (id: string): number => {
      const node = one(id)
      return node == null ? 0 : node.getBoundingClientRect().bottom
    }
    const strip = document.querySelector(
      '[data-testid="gameSection"] [role="tablist"]'
    )
    const film = document.querySelector<HTMLVideoElement>(
      '[data-testid="recap-player"] video'
    )
    const frame = film == null ? null : film.parentElement
    const picture = frame == null ? null : frame.getBoundingClientRect()
    const said = one('recap-clip-message')
    const tops: Record<string, number> = {}
    const links: string[] = []
    if (article != null)
      for (const node of Array.from(
        article.querySelectorAll('[role="link"], [dir="auto"]')
      )) {
        const words = String(node.textContent)
        if (node.getAttribute('role') === 'link') links.push(words)
        // A paragraph and the sentence it is made of read alike: the first.
        if (!(words in tops)) tops[words] = node.getBoundingClientRect().top
      }
    return {
      scroll: page == null ? 0 : page.scrollTop,
      scrollEnd: page == null ? 0 : page.scrollHeight - page.clientHeight,
      pillsBottom: strip == null ? 0 : strip.getBoundingClientRect().bottom,
      bandBottom: bottom('pill-band'),
      glassBottom: bottom('pill-band-glass'),
      player:
        picture == null
          ? null
          : {
              x: picture.left,
              y: picture.top,
              w: picture.width,
              h: picture.height
            },
      video:
        film == null
          ? null
          : {
              at: film.currentTime,
              paused: film.paused,
              muted: film.muted,
              rate: film.playbackRate,
              ready: film.readyState
            },
      covered: one('recap-clip-cover') != null,
      waiting: one('recap-clip-waiting') != null,
      message: said == null ? null : String(said.textContent),
      tops,
      links
    }
  })
}

/** Notes, on every frame from here, how opaque each copy of a sentence is. */
export async function watchCopies(app: PlaysApp, text: string): Promise<void> {
  await app.web.page.evaluate((wanted: string) => {
    const frames: number[][] = []
    ;(window as unknown as { copies: number[][] }).copies = frames
    const read = (): void => {
      const article = document.querySelector('[data-testid="recap-article"]')
      const copies: number[] = []
      if (article != null)
        for (const node of Array.from(article.querySelectorAll('[dir="auto"]')))
          // A paragraph's own node, not that of the link inside it.
          if (
            node.textContent === wanted &&
            node.getAttribute('role') !== 'link'
          ) {
            let opacity = 1
            let at: Element | null = node
            while (at != null && at !== article) {
              opacity *= Number(getComputedStyle(at).opacity)
              at = at.parentElement
            }
            copies.push(opacity)
          }
      frames.push(copies)
      requestAnimationFrame(read)
    }
    requestAnimationFrame(read)
  }, text)
}

/** What `watchCopies` noted: the copies' opacities, frame by frame. */
export async function copiesSeen(app: PlaysApp): Promise<number[][]> {
  return await app.web.page.evaluate(
    () => (window as unknown as { copies: number[][] }).copies
  )
}

/** Turns the page once, and waits for it to stop, whatever plays on it. */
export async function turnPage(
  app: PlaysApp,
  direction: 'up' | 'down'
): Promise<void> {
  await app.m.scroll({ direction })
  let last = -1
  await app.until('the page to stop', async () => {
    const { scroll } = await clipView(app)
    const stopped = scroll === last
    last = scroll
    return stopped ? true : undefined
  })
}

/** Taps a linked sentence where it is drawn, which must be in view. */
export async function tapSentence(app: PlaysApp, text: string): Promise<void> {
  const point = await app.web.page.evaluate((wanted: string) => {
    const link = Array.from(
      document.querySelectorAll('[data-testid="recap-article"] [role="link"]')
    ).find(node => node.textContent === wanted)
    if (link == null) return null
    const { left, top, width, height } = link.getClientRects()[0]
    const x = Math.round(left + width / 2)
    const y = Math.round(top + height / 2)
    return { x, y, clear: link.contains(document.elementFromPoint(x, y)) }
  }, text)
  if (point == null) expect.fail(`"${text}" is not a link`)
  if (!point.clear) expect.fail(`something lies over "${text}"`)
  await app.m.tapOn({ point: `${point.x},${point.y}` })
}

/**
 * The linked sentences in view, top to bottom, clear of a player opened under
 * the pills and of the app's bar at the foot.
 */
export async function linksInView(
  app: PlaysApp,
  links: LinkedSentence[]
): Promise<LinkedSentence[]> {
  const view = await clipView(app)
  const height = await app.web.page.evaluate(() => window.innerHeight)
  const from = Math.max(view.pillsBottom + 40, view.bandBottom + 8)
  return links
    .filter(({ text }) => {
      const top = view.tops[text]
      return view.links.includes(text) && top > from && top < height - 130
    })
    .sort((a, b) => view.tops[a.text] - view.tops[b.text])
}

/** Waits until the clip plays, its picture uncovered, near where it starts. */
export async function playsFrom(
  app: PlaysApp,
  clip: { start: number; end: number },
  ms = 45_000
): Promise<ClipView> {
  return await app.until(
    `a clip playing from ${clip.start.toFixed(1)} s`,
    async () => {
      const view = await clipView(app)
      const { video } = view
      return video != null &&
        !video.paused &&
        !view.covered &&
        !view.waiting &&
        video.ready >= 2 &&
        video.at >= clip.start - 0.5 &&
        video.at < clip.end + 1
        ? view
        : undefined
    },
    ms
  )
}

/** A place in the picture, as shares of it, as a tap point. */
export async function inPicture(
  app: PlaysApp,
  across: number,
  down: number
): Promise<string> {
  const { player } = await clipView(app)
  if (player == null) expect.fail('there is no player')
  const { x, y, w, h } = player
  return `${Math.round(x + w * across)},${Math.round(y + h * down)}`
}

/** Whether the picture's controls show wholly, not at all, or are fading. */
export async function controls(
  app: PlaysApp
): Promise<'shown' | 'hidden' | 'fading'> {
  const drawn = await app.web.page.evaluate(() => {
    const icon = document.querySelector(
      '[data-testid="recap-player"] [data-testid^="zoneIcon-"]'
    )
    const layer = icon == null ? null : icon.parentElement
    return layer == null ? '0' : getComputedStyle(layer).opacity
  })
  return drawn === '1' ? 'shown' : drawn === '0' ? 'hidden' : 'fading'
}

/** The recording's frames a second, whose number is burned into each. */
const RECORDING_FPS = 30

/**
 * The digits of `testsrc2`'s own font, 8 by 16, a byte a row from the top:
 * read by their shape, since an OCR takes its 9 for a 3.
 */
const DIGITS = [
  '00003c66c3c3dbdbc3c3663c00000000',
  '00001838781818181818187e00000000',
  '00007cc6060c183060c0c6fe00000000',
  '00007cc606063c060606c67c00000000',
  '00000c1c3c6cccfe0c0c0c1e00000000',
  '0000fec0c0c0fc060606c67c00000000',
  '00003860c0c0fcc6c6c6c67c00000000',
  '0000fec606060c183030303000000000',
  '00007cc6c6c67cc6c6c6c67c00000000',
  '00007cc6c6c67e0606060c7800000000'
]

/**
 * The second of the recording that is on screen, to a third, read off the
 * frame number burned into the picture: the second line of `testsrc2`'s own
 * clock, orange on a dark box in the corner, 12 characters wide. The last
 * digit is left out, since two frames can be blended there. Undefined for a
 * picture whose digits do not read.
 */
export async function burnedSecond(app: PlaysApp): Promise<number | undefined> {
  const frames = await app.web.page.evaluate((digits: string[]) => {
    const film = document.querySelector<HTMLVideoElement>(
      '[data-testid="recap-player"] video'
    )
    if (film == null) return null
    if (film.videoWidth !== 640) return null
    const canvas = document.createElement('canvas')
    canvas.width = 96
    canvas.height = 16
    const drawn = canvas.getContext('2d')
    if (drawn == null) return null
    drawn.drawImage(film, 4, 20, 96, 16, 0, 0, 96, 16)
    const { data } = drawn.getImageData(0, 0, 96, 16)
    let read = ''
    for (let cell = 0; cell < 11; cell++) {
      const inked: boolean[] = []
      for (let y = 0; y < 16; y++)
        for (let x = 0; x < 8; x++) {
          const at = (y * 96 + cell * 8 + x) * 4
          inked.push(data[at] > 140 && data[at + 2] < 110)
        }
      if (inked.filter(Boolean).length < 8) continue
      const misses = digits.map(
        shape =>
          inked.filter((on, at) => {
            const row = Number.parseInt(
              shape.slice((at >> 3) * 2, (at >> 3) * 2 + 2),
              16
            )
            return on !== (((row >> (7 - (at & 7))) & 1) === 1)
          }).length
      )
      const least = Math.min(...misses)
      if (least > 12) return null
      read += String(misses.indexOf(least))
    }
    return read === '' ? null : Number(read) * 10
  }, DIGITS)
  return frames == null ? undefined : frames / RECORDING_FPS
}
