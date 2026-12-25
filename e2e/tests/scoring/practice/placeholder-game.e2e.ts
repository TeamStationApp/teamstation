import { expect } from 'chai'

import {
  PLACEHOLDER_AWAY,
  PLACEHOLDER_HOME
} from '../../../../src/app/practice/placeholderTeams'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  bat,
  boxLine,
  canPitch,
  field,
  fillPlaceholders,
  FOXES,
  HERONS,
  homeRun,
  labelled,
  lineScore,
  lineup,
  openRosters,
  openSetup,
  pitches,
  pitchingLines,
  scoringMenu,
  signedInWeb,
  starters,
  startGame,
  summary,
  tested,
  turnTo,
  watchForWrites
} from '../../../rigs/scoring/practiceGame'

/**
 * A whole practice game between the built-in teams, in a wide browser: both
 * rosters filled by hand, a half inning scored, the box score beside the
 * field, and the way out, with nothing written to the server.
 */

async function scoreAndDiscard(ctx: HarnessContext): Promise<void> {
  await ctx.fixture('league-pair')
  const p = await signedInWeb(ctx, 'emptyHome')
  const writes = await watchForWrites(ctx)
  await openSetup(p)
  await fillPlaceholders(p)
  await p.reads(HERONS)
  await p.reads(FOXES)
  await p.shot('setup')

  await startGame(p)
  await p.reads('Assign a pitcher')
  const opening = await summary(p)
  expect(opening).includes('Top')
  expect(opening).includes('0 balls')
  const plates = await p.web.evaluate(() =>
    Array.from(document.querySelectorAll('[data-nameplate]')).map(node =>
      String(node.getAttribute('data-nameplate'))
    )
  )
  expect(
    plates.filter(id => !id.startsWith('empty-')),
    'nobody stands on the field'
  ).deep.equals([])
  // The dugouts paint the teams' logos once their pictures are read.
  await new Promise(resolve => setTimeout(resolve, 2000))
  await p.shot('game-start-web')
  const line = await lineScore(p)
  expect(line.away.slice(-3)).deep.equals(['0', '0', '0'])
  expect(line.home.slice(-3)).deep.equals(['0', '0', '0'])

  const away = starters(PLACEHOLDER_AWAY)
  const home = starters(PLACEHOLDER_HOME)
  await openRosters(p)
  await turnTo(p, 'Home Team')
  await turnTo(p, 'Defense')
  await field(p, home)
  await p.click('Save Rosters')
  await p.gone(labelled('Save Rosters'))
  await p.reads('Insufficient batting lineup.')

  await openRosters(p)
  await turnTo(p, 'Home Team')
  await turnTo(p, 'Lineup')
  await bat(
    p,
    home.map(({ name }) => name)
  )
  await turnTo(p, 'Away Team')
  await bat(
    p,
    away.map(({ name }) => name)
  )
  // A man from the bench takes the ninth batter's place.
  const out = away[8].name
  const bench = PLACEHOLDER_AWAY.roster[12].shortName
  await p.click(`Remove ${out}`)
  await p.see(labelled(`Add ${out} to Lineup`))
  await bat(p, [bench])
  expect(await lineup(p)).deep.equals([
    ...away.slice(0, 8).map(({ name }) => name),
    bench
  ])
  await turnTo(p, 'Defense')
  await field(
    p,
    away.map(each => (each.name === out ? { ...each, name: bench } : each))
  )
  await p.shot('rosters')
  await p.click('Save Rosters')
  await p.gone(labelled('Save Rosters'))

  // A home run, a walk and three strikeouts: a run, a hit and three outs.
  await homeRun(p)
  await pitches(p, 'Ball', 4)
  await pitches(p, 'Called Strike', 9)
  await canPitch(p)
  await p.web.waitFor(
    () =>
      Array.from(document.querySelectorAll('[aria-live="polite"]')).some(node =>
        `${String(node.getAttribute('aria-label'))} ${node.textContent}`.includes(
          'Bottom'
        )
      ),
    { timeout: 30000 }
  )
  const scored = await lineScore(p)
  expect(scored.away[0], 'runs in the 1st').equals('1')
  expect(scored.away.slice(-3), 'R, H and E').deep.equals(['1', '1', '0'])
  expect(scored.home.slice(-3)).deep.equals(['0', '0', '0'])
  // AB, R, H, RBI, BB, K for a batter; IP, H, R, ER, BB, K for a pitcher.
  expect(await boxLine(p, away[0].name)).deep.equals([
    '1',
    '1',
    '1',
    '1',
    '0',
    '0'
  ])
  expect(await boxLine(p, away[1].name)).deep.equals([
    '0',
    '0',
    '0',
    '0',
    '1',
    '0'
  ])
  expect(await boxLine(p, away[2].name)).deep.equals([
    '1',
    '0',
    '0',
    '0',
    '0',
    '1'
  ])
  await p.shot('box-score')
  // The home pitcher's half inning: IP, H, R, ER, BB, SO, HBP, #P and S.
  const threw = ['1.0', '1', '1', '1', '1', '3', '0', '14', '10']
  expect(await pitchingLines(p, HERONS, home[0].name)).deep.equals({
    line: threw,
    totals: threw
  })
  await p.shot('box-score-pitching')

  await scoringMenu(p, 'Exit Current Game')
  await p.see(labelled('Discard and Exit'))
  await p.shot('exit-question')
  await p.click('Discard and Exit')
  await p.see(tested('practice-home'))
  await p.reads(HERONS)
  await p.reads(FOXES)
  expect(new URL(await p.web.url()).pathname).equals('/practice-scoring')
  await writes.check()
}

export default defineHarness({
  id: 'scoring/practice/placeholder-game',
  title:
    'A practice game between the built-in teams is scored and thrown away, and nothing is saved',
  kind: 'e2e',
  covers: [
    'src/app/practice/**',
    'src/app/scoring/**',
    'src/app/field/**',
    'src/app/replay/ReplayBoxScore.tsx'
  ],
  stack: 'isolated',
  fixtures: ['league-pair'],
  // It counts every row and request of its stack.
  exclusive: true,
  surfaces: {
    // The scoring screen draws in 3D.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'score-and-discard': scoreAndDiscard
  }
})
