import type { Page } from '../core/web'

/**
 * How far the page's clock is ahead of this machine's, in ms (behind it, less
 * than 0): a leased browser is on another computer. Asked a few times, and
 * read off the quickest answer, whose half-way point can be out by no more
 * than half of how long it took.
 */
export async function pageClockAhead(
  page: Pick<Page, 'evaluate'>,
  now: () => number = Date.now
): Promise<number> {
  let best = { took: Infinity, ahead: 0 }
  for (let tries = 0; tries < 5; tries++) {
    const asked = now()
    const theirs = (await page.evaluate('Date.now()')) as number
    const answered = now()
    const took = answered - asked
    if (took < best.took)
      best = { took, ahead: theirs - (asked + answered) / 2 }
  }
  return best.ahead
}
