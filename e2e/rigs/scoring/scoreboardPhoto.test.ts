import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  DEMO_SCOREBOARD,
  type ScoreboardState
} from '../../../src/app/field/scoreboardModel'
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  makeScoreboardPixels
} from '../../../src/app/field/scoreboardTexture'
import {
  boardLine,
  boardOnScreen,
  type OnScreen,
  type Picture,
  readScoreboard
} from './scoreboardPhoto'

/** The board as the app paints it, top row first, `dx`, `dy` to the side. */
function painted(
  state: Partial<ScoreboardState>,
  dx = 0,
  dy = 0,
  dim = 1
): Picture {
  const rows = makeScoreboardPixels({ ...DEMO_SCOREBOARD, ...state })
  const width = BOARD_WIDTH + 40
  const height = BOARD_HEIGHT + 40
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < BOARD_HEIGHT; y++)
    for (let x = 0; x < BOARD_WIDTH; x++) {
      const from = ((BOARD_HEIGHT - 1 - y) * BOARD_WIDTH + x) * 4
      const to = ((y + 20 + dy) * width + x + 20 + dx) * 4
      for (let c = 0; c < 4; c++) data[to + c] = rows[from + c] * dim
    }
  return { width, height, data }
}
const flat: OnScreen = (x, y) => ({ x: x + 20.5, y: y + 20.5 })
const team = { firstName: 'Team', lastName: '' }

describe('scoreboardPhoto', function () {
  it('reads every figure and word of the board', function () {
    expect(readScoreboard(painted({}), flat)).deep.equals({
      away: { name: 'VISITORS', runs: 2 },
      home: { name: 'PIONEERS', runs: 3 },
      balls: 2,
      strikes: 1,
      outs: 1,
      half: 'Top',
      inning: 5,
      batter: 'ALEX R.',
      pitcher: 'JAMES W.',
      pitches: 64
    })
  })

  it('says it in the words of the spoken summary', function () {
    const read = readScoreboard(
      painted({
        awayTeam: 'Visitors C',
        homeTeam: 'Hosts C',
        awayScore: 1,
        homeScore: 12,
        balls: 3,
        strikes: 0,
        outs: 2,
        half: 'bottom',
        inning: 12,
        batter: { firstName: 'Judge', lastName: '' },
        batterJersey: '1',
        pitcher: team
      }),
      flat
    )!
    expect(boardLine(read)).equals(
      'VISITORS C 1 · HOSTS C 12 · Bottom 12th · 3 balls 0 strikes 2 outs · Batter #1 JUDGE · Pitcher TEAM'
    )
  })

  for (const [inning, word] of [
    [1, '1st'],
    [2, '2nd'],
    [3, '3rd'],
    [4, '4th'],
    [11, '11th'],
    [21, '21st']
  ] as const)
    it(`says inning ${inning} as ${word}`, function () {
      const read = readScoreboard(painted({ inning }), flat)!
      expect(boardLine(read)).contains(` · Top ${word} · `)
    })

  it('finds a board some pixels off its place, dimmed behind a sheet', function () {
    const read = readScoreboard(painted({ pitcher: team }, -6, 5, 0.6), flat)
    expect(read?.pitcher).equals('TEAM')
    expect(read?.balls).equals(2)
  })

  it('reads nothing where no board is drawn whole', function () {
    const message = painted({ instruction: 'TAP THE BASE' })
    expect(readScoreboard(message, flat)).equals(undefined)
    const lights = painted({
      celebration: { id: 'one', kind: 'over-fence' as never, paused: true }
    })
    expect(readScoreboard(lights, flat)).equals(undefined)
    const off: OnScreen = (x, y) => ({ x: x - 5000, y })
    expect(readScoreboard(painted({}), off)).equals(undefined)
  })

  it('refuses a line a card covers rather than guess at it', function () {
    const covered = painted({})
    for (let y = 200; y < 260; y++)
      for (let x = 200; x < 420; x++)
        covered.data.fill(
          255,
          (y * covered.width + x) * 4,
          (y * covered.width + x) * 4 + 4
        )
    expect(readScoreboard(covered, flat)).equals(undefined)
  })

  it('places the board by where the screen draws the field', function () {
    const at = boardOnScreen((x, _z, y = 0) => ({ x, y: -y }), 2)
    const middle = at(511.5, 127.5)
    expect(middle.x).closeTo(0, 0.001)
    expect(at(1023, 127).x).greaterThan(middle.x)
    expect(at(511, 255).y).greaterThan(middle.y)
    expect(at(1023, 127).x).closeTo(2 * 1.8 * 32, 0.3)
  })
})
