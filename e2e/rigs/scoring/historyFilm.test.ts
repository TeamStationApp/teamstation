import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Picture } from '../app/pageKeyboard'
import { historyFilm } from './historyFilm'

/** A phone of 900 points, two rows a point, with Undo's top at 600. */
const SCALE = 2
const HEIGHT = 900 * SCALE
const UNDO = 600 * SCALE

/**
 * A frame whose scrim takes `dark` of the light down to `scrimTo` points, with
 * the panel's foot at `foot` points when it is drawn.
 */
function frame(
  at: number,
  dark = 0,
  { scrimTo = 900, foot = 596 }: { scrimTo?: number; foot?: number } = {}
): Picture {
  const column = (panel: boolean): Uint8Array =>
    Uint8Array.from({ length: HEIGHT }, (_, row) => {
      const y = row / SCALE
      const light = 100 * (y < scrimTo ? 1 - dark : 1)
      return panel && dark > 0 && y < foot && y > foot - 80
        ? light * (1 - 2 * dark)
        : light
    })
  return { at, columns: [column(false), column(true)] }
}

describe('historyFilm', () => {
  it('finds nothing wrong with a history that comes and goes in place', () => {
    const film = historyFilm(
      [
        frame(0),
        frame(0.1, 0.1),
        frame(0.2, 0.3),
        frame(0.3, 0.4),
        frame(0.4, 0.2),
        frame(0.5),
        frame(0.6, 0.4),
        frame(0.7)
      ],
      UNDO,
      SCALE
    )
    expect(film).deep.equals({ openings: 2, moving: 3, faults: [] })
  })

  it('names a scrim that stops short, and a panel too low or too high', () => {
    const film = historyFilm(
      [
        frame(0),
        frame(1, 0.4, { scrimTo: 826 }),
        frame(2, 0.4, { foot: 640 }),
        frame(3, 0.4, { foot: 580 }),
        frame(4, 0.4),
        frame(5)
      ],
      UNDO,
      SCALE
    )
    expect(film.openings).equals(1)
    expect(film.faults).deep.equals([
      '1.00 s: the scrim stops short of the foot of the screen',
      '2.00 s: the panel reaches into the gap',
      '3.00 s: the panel ends too high above Undo'
    ])
  })
})
