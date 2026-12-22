import { readFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  checkMotion,
  type CheckOptions,
  type MotionFlag,
  type MotionReport,
  type MotionSamples,
  seriesOf
} from '../../core/motion'
import type { WebSession } from '../../core/spec'
import { scriptLiteral } from '../pageScript'
import { STAT_LINE } from './gameHeroLogic'
import { drawnTooSlowly, nameFaults, type NameSeen } from './heroMotionLogic'

/**
 * Watches game pages, and Home's card, follow one change made elsewhere:
 * what each hero comes to say, and how every page moved to say it.
 */

type Page = WebSession['page']

/** What a hero says of its game's status. */
export interface HeroSays {
  /** Its actions, by label. */
  actions: string[]
  /** `Live` or `Replay`, from the button's row. */
  replay: string | null
  /** The status slot's words, as drawn: `FINAL`, `live`. */
  status: string
  /** The side with the star. */
  star: 'away' | 'home' | null
  /** Whether one score is in another colour than the other. */
  winnerColoured: boolean
  /** Whether it has the team stats block. */
  stats: boolean
}

/** The first hero card on the page, whatever screen it is on. */
export async function heroSays(page: Page): Promise<HeroSays | null> {
  const read = (await page.evaluate(`(() => {
    const status = document.querySelector('[data-testid="game-hero-status"]');
    const stars = Array.from(document.querySelectorAll('[data-testid="game-hero-star"]')).slice(0, 2);
    if (status === null || stars.length < 2) return null;
    let card = status;
    while (card !== null && !card.contains(stars[1])) card = card.parentElement;
    const text = node => String(node.textContent).trim();
    const buttons = test => Array.from(document.querySelectorAll('[data-testid="' + test + '"] [role="button"]')).map(text);
    const scores = Array.from(card.querySelectorAll('div'))
      .filter(node => node.children.length === 0 && /^(\\d+|–)$/.test(text(node)));
    const starred = stars.findIndex(node => text(node).includes('★'));
    return {
      actions: buttons('game-hero-actions'),
      replay: buttons('game-hero-replay-row').join(),
      status: text(status),
      star: starred < 0 ? null : starred === 0 ? 'away' : 'home',
      colours: scores.slice(0, 2).map(node => getComputedStyle(node).color),
      words: card.innerText
    };
  })()`)) as
    | (Pick<HeroSays, 'actions' | 'status' | 'star'> & {
        replay: string
        colours: string[]
        words: string
      })
    | null
  if (read == null) return null
  return {
    actions: read.actions,
    replay: read.replay === '' ? null : read.replay,
    status: read.status,
    star: read.star,
    winnerColoured: read.colours[0] !== read.colours[1],
    stats: STAT_LINE.test(read.words)
  }
}

/** Waits until `read` answers `wanted`, and fails with what it last answered. */
export async function comesTo<T>(
  what: string,
  read: () => Promise<T>,
  wanted: T,
  timeout = 20000
): Promise<void> {
  const end = Date.now() + timeout
  let last: T | undefined
  for (;;) {
    last = await read().catch(() => undefined)
    if (JSON.stringify(last) === JSON.stringify(wanted)) return
    if (Date.now() > end) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(
    `${what}: ${JSON.stringify(last)}, not ${JSON.stringify(wanted)}`
  )
}

/** One page watched, and what tells that it has followed the change. */
export interface Watched {
  name: string
  page: Page
  follows: () => Promise<void>
}

/**
 * A name whose spoken label gained or lost the winner's star: the star is
 * drawn beside it, and is watched as itself.
 */
function onlySpoken({ kind, elements }: MotionFlag): boolean {
  const [from, to] = elements.map(label => label.replace(/ ★$/, ''))
  return kind === 'swap' && from === to
}

export type Accepts = (
  name: string,
  flag: MotionFlag,
  all: readonly MotionFlag[],
  samples: MotionSamples
) => boolean

/**
 * Samples every page around one change until each has followed it and come
 * to rest, and fails on any that jumped, or never moved. Given `faults`, a
 * jump is added to them instead, for a scenario that reports all of its own
 * at its end.
 */
export async function watchChange(
  label: string,
  watched: readonly Watched[],
  change: () => Promise<unknown>,
  options: CheckOptions,
  more: {
    /** A flag on `name`'s page, one of `all`, that is no fault of the change. */
    accepts?: Accepts
    faults?: string[]
  } = {}
): Promise<Map<string, MotionReport>> {
  let settled = 0
  let made = (): void => undefined
  let failed = (_error: unknown): void => undefined
  const changed = new Promise<void>((resolve, reject) => {
    made = resolve
    failed = reject
  })
  // Made once, when the last page is sampled from rest.
  const act = async (): Promise<void> => {
    settled++
    if (settled === watched.length) change().then(made, failed)
    await changed
  }
  const reports = await Promise.all(
    watched.map(async ({ name, page, follows }) => {
      try {
        return await checkMotion(
          page,
          `${label} ${name}`,
          async () => {
            await act()
            await follows()
          },
          // No screencast: those of several pages at once cost the browser the
          // very frames that are sampled.
          { quietMs: 500, maxMs: 4000, strip: false, ...options }
        )
      } catch (error) {
        failed(error)
        throw error
      }
    })
  )
  const found = new Map<string, MotionReport>()
  const flags: string[] = []
  watched.forEach(({ name }, index) => {
    const report = reports[index]
    found.set(name, report)
    expect(report.changed, `${label}: ${name}'s page never changed`).equals(
      true
    )
    const samples = samplesOf(report)
    for (const flag of report.flags)
      if (
        !onlySpoken(flag) &&
        !drawnTooSlowly(flag, samples) &&
        more.accepts?.(name, flag, report.flags, samples) !== true
      )
        flags.push(`${name}: ${flag.detail}`)
  })
  if (more.faults == null) expect(flags, label).deep.equals([])
  else more.faults.push(...flags.map(flag => `${label}: ${flag}`))
  return found
}

function samplesOf(report: MotionReport): MotionSamples {
  const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
    samples: MotionSamples
  }
  return samples
}

/**
 * How far the right edge of `text`, on its way out of the status slot, went
 * from where it stood before the change; 0 when it was never drawn.
 */
export function rightEdgeDrift(report: MotionReport, text: string): number {
  const samples = samplesOf(report)
  let drift = 0
  for (const [id, series] of seriesOf(samples)) {
    const first = series[0]
    if (samples.tracks[id].label !== text || first === undefined) continue
    for (const box of series)
      if (box !== undefined)
        drift = Math.max(
          drift,
          Math.abs(box[0] + box[2] - (first[0] + first[2]))
        )
  }
  return drift
}

/**
 * Reads the first hero's two names, their marks and their stars in every
 * frame, until the function it answers is called. The name and its star are in
 * one font and size, whose text boxes a browser measures by that font alone,
 * whichever font draws the star: their tops are as far apart as their
 * baselines. All but that is measured inside the side's own row, which a date
 * or the side above moves as one.
 */
export async function watchNames(
  page: Page
): Promise<() => Promise<NameSeen[]>> {
  await page.evaluate(`(() => {
    const sides = [];
    window.__names = { sides, on: true };
    const lineTop = node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const [line] = range.getClientRects();
      return line === undefined ? null : line.top;
    };
    const drawn = (node, star) => {
      for (let up = node; up !== star; up = up.parentElement)
        if (Number(getComputedStyle(up).opacity) === 0) return false;
      return true;
    };
    const look = () => {
      if (!window.__names.on) return;
      const stars = Array.from(document.querySelectorAll('[data-testid="game-hero-star"]')).slice(0, 2);
      stars.forEach((star, index) => {
        const name = star.previousElementSibling;
        // Where it stood, on its way out with Reduce Motion on.
        if (getComputedStyle(name).transform !== 'none') return;
        const top = lineTop(name);
        if (top === null) return;
        const column = star.parentElement.parentElement;
        // The row the mark is first in.
        let row = column;
        while (row.firstElementChild.contains(star)) row = row.parentElement;
        const mark = row.firstElementChild.getBoundingClientRect();
        const middle = mark.top + mark.height / 2;
        const rowTop = row.getBoundingClientRect().top;
        const now = {
          inColumn: top - column.getBoundingClientRect().top,
          inRow: top - rowTop,
          markInRow: middle - rowTop,
          fromMark: top - middle
        };
        const has = star.textContent.includes('★');
        const { first, seen } = (sides[index] ??= {
          first: { ...now, has },
          seen: { starred: false, changed: false, apart: 0, moved: 0, parted: 0, travelled: 0 }
        });
        const off = part => Math.abs(now[part] - first[part]);
        seen.changed ||= has !== first.has;
        seen.moved = Math.max(seen.moved, off('inColumn'));
        seen.parted = Math.max(seen.parted, off('fromMark'));
        seen.travelled = Math.max(seen.travelled, off('inRow'), off('markInRow'));
        for (const mark of star.querySelectorAll('*')) {
          if (mark.children.length > 0 || !mark.textContent.includes('★') || !drawn(mark, star)) continue;
          seen.starred = true;
          seen.apart = Math.max(seen.apart, Math.abs(lineTop(mark) - top));
        }
      });
      requestAnimationFrame(look);
    };
    look();
  })()`)
  return async () =>
    (await page.evaluate(
      `(() => { window.__names.on = false; return window.__names.sides.map(({ seen }) => seen); })()`
    )) as NameSeen[]
}

/** Fails if a star left its name's baseline, or a name its place (`nameFaults`). */
export function expectNamesStill(
  what: string,
  sides: readonly NameSeen[],
  star: boolean
): void {
  if (star)
    expect(
      sides.some(({ starred }) => starred),
      `${what}: a star was drawn`
    ).equals(true)
  const faults = nameFaults(sides)
  expect(faults, `${what}: ${faults.join('; ')}`).deep.equals([])
}

/** Opens the game's `label` section from its pill. */
export async function openSection(
  session: WebSession,
  label: string
): Promise<void> {
  await session.m.tapOn({
    css: `[aria-label="Game sections"] [role="tab"][aria-label="${label}"]`
  })
}

/** The label of the game section on show. */
export async function sectionOn(page: Page): Promise<string | null> {
  return (await page.evaluate(`(() => {
    const tab = document.querySelector('[aria-label="Game sections"] [role="tab"][aria-selected="true"]');
    return tab === null ? null : tab.getAttribute('aria-label');
  })()`)) as string | null
}

/**
 * Crosses to `there` and back to `here`, and fails if anything in the hero
 * moved: its height and what stands in it are the same in every frame, and
 * no browser animation runs in it.
 */
export async function crossSections(
  session: WebSession,
  there: string,
  here: string
): Promise<void> {
  await session.page.evaluate(`(() => {
    const seen = new Set();
    window.__hero = { seen, on: true };
    const look = () => {
      if (!window.__hero.on) return;
      const card = document.querySelector('[data-testid="event-hero"]');
      if (card !== null) {
        const parts = ['game-hero-status', 'game-hero-star', 'game-hero-actions', 'game-hero-replay-row'];
        const sizes = parts.map(part => Array.from(card.querySelectorAll('[data-testid="' + part + '"]')).map(node => {
          let opacity = 1;
          for (let up = node; up !== card; up = up.parentElement) opacity *= Number(getComputedStyle(up).opacity);
          const box = node.getBoundingClientRect();
          return part + ' ' + Math.round(box.width) + 'x' + Math.round(box.height) + ' at ' + opacity.toFixed(2);
        }).join());
        const moving = card.getAnimations({ subtree: true })
          .filter(each => each.effect.getComputedTiming().iterations !== Infinity).length;
        seen.add(Math.round(card.getBoundingClientRect().height) + ' high, ' + sizes.join('; ') + '; ' + moving + ' moving');
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  })()`)
  for (const label of [there, here]) {
    await openSection(session, label)
    await comesTo(
      `the ${label} section`,
      async () => await sectionOn(session.page),
      label
    )
    // Longer than any of the hero's own transitions.
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  const seen = (await session.page.evaluate(
    `(() => { window.__hero.on = false; return Array.from(window.__hero.seen); })()`
  )) as string[]
  expect(seen, `the hero while crossing to ${there} and back`).length(1)
}

/** Whether the page shows an element with the test id, at full strength or not. */
export async function has(page: Page, selector: string): Promise<boolean> {
  return (await page.evaluate(
    `document.querySelector(${scriptLiteral(selector)}) !== null`
  )) as boolean
}
