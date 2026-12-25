import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'

import {
  PLACEHOLDER_AWAY,
  PLACEHOLDER_HOME
} from '../../../../src/app/practice/placeholderTeams'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { fakeMicrophone } from '../../../rigs/fakeMicrophone'
import {
  bat,
  canPitch,
  centre,
  discard,
  field,
  fillPlaceholders,
  labelled,
  lineup,
  openRosters,
  openSetup,
  type PracticeWeb,
  signedInWeb,
  starters,
  startGame,
  summary,
  tested,
  turnTo,
  watchForWrites
} from '../../../rigs/scoring/practiceGame'

/**
 * Voice in a practice game: a lineup change that names two players of a
 * built-in team, then a pitch and a single, each said into a faked
 * microphone and heard by the stack's real recogniser and model. Every
 * socket says it is practice, and nothing is written.
 */

const CLIPS = join(__dirname, '../../../../src/app/scoring/fixtures/audio')
const clip = (name: string): string =>
  readFileSync(join(CLIPS, `${name}.wav`)).toString('base64')

/** Keeps what each dictation socket was started for, on the page. */
function keepStarts(): void {
  const page = window as any
  page.__started = []
  const { prototype } = window.WebSocket
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Called on the socket it was read for.
  const send = prototype.send
  prototype.send = function (data) {
    if (this.url.endsWith('/dictation') && typeof data === 'string') {
      const said = JSON.parse(data)
      if (said.kind === 'start') page.__started.push(said)
    }
    send.call(this, data)
  }
}

async function micReads(
  p: PracticeWeb,
  within: string,
  words: string,
  timeout = 30000
): Promise<void> {
  await p.web.waitFor(
    (selector, text) =>
      Array.from(document.querySelectorAll(selector)).some(
        node => node.textContent === text
      ),
    { timeout },
    `${within} ${labelled('Dictation status')}`,
    words
  )
}

/** Turns the microphone in `within` on and waits until it can be talked to. */
async function micOn(p: PracticeWeb, within: string): Promise<void> {
  await p.press(`${within} ${labelled('Dictation')}`, 'Dictation')
  await micReads(p, within, 'Push to talk')
}

/** Holds the microphone in `within` down while the clip `name` is said. */
async function say(
  p: PracticeWeb,
  within: string,
  name: string
): Promise<void> {
  const { x, y } = await centre(p, `${within} ${labelled('Dictation')}`)
  await p.m.pointerDown({ x: Math.round(x), y: Math.round(y) })
  try {
    await micReads(p, within, 'Listening…', 10000)
    await p.web.evaluate(async wav => {
      await (window as any).__playClip(wav)
      return true
    }, clip(name))
    await new Promise(resolve => setTimeout(resolve, 600))
  } finally {
    await p.m.pointerUp({})
  }
}

async function lineupAndPlays(ctx: HarnessContext): Promise<void> {
  await ctx.fixture('league-pair')
  const p = await signedInWeb(ctx, 'emptyHome')
  const writes = await watchForWrites(ctx)
  await openSetup(p)
  await fillPlaceholders(p)
  await startGame(p)
  await p.web.evaluate(fakeMicrophone, clip('ball'))
  await p.web.evaluate(keepStarts)

  await openRosters(p)
  await turnTo(p, 'Home Team')
  await turnTo(p, 'Defense')
  await field(p, starters(PLACEHOLDER_HOME))
  await turnTo(p, 'Away Team')
  await turnTo(p, 'Lineup')
  const spoken = ['Julio Harper', 'Corey Altuve']
  const others = starters(PLACEHOLDER_AWAY)
    .map(({ name }) => name)
    .filter(name => !spoken.includes(name))
  await bat(p, others)

  const talk = async (): Promise<void> => {
    const sheet = tested('Roster mic')
    await micOn(p, sheet)
    await p.eases(
      'chat-arrives',
      async () => {
        await say(p, sheet, 'lineupHarperAltuve')
        await p.see(tested('Roster chat line'), 60000)
      },
      [{ name: 'Roster chat', how: 'in' }]
    )
    await p.see(labelled(`Reorder ${spoken[1]}`))
    expect(await lineup(p), 'the lineup as it was said').deep.equals([
      ...spoken,
      ...others
    ])
    await p.shot('spoken-lineup')
    await p.eases(
      'chat-closes',
      async () => {
        await p.click('Close dictation')
        await p.gone(tested('Roster chat'))
      },
      [{ name: 'Roster chat', how: 'out' }]
    )
    await p.click('Save Rosters')
    await p.gone(labelled('Save Rosters'))
    await canPitch(p)

    // The sheet closed, the scoring screen's own microphone takes over.
    const deck = tested('walk-up-row')
    const on = await p.web.evaluate(
      selector => document.querySelector(selector) != null,
      `${deck} ${labelled('Dictation')}[aria-pressed="true"]`
    )
    if (!on) await micOn(p, deck)
    await micReads(p, deck, 'Push to talk')
    await p.eases(
      'log-arrives',
      async () => {
        await say(p, deck, 'ball')
        await p.see(labelled('Dictated play'), 60000)
      },
      [{ name: 'Dictation log', how: 'in' }]
    )
    expect(await summary(p)).includes('1 ball')
    await micReads(p, deck, 'Push to talk')
    await say(p, deck, 'singleToLeft')
    // The batter who was said to lead off is on first.
    await p.see('[data-nameplate][data-position="R1"]', 90000)
    await p.shot('spoken-single')
  }
  await recordScreen(p.m, ctx.runDir, 'voice-practice', talk)

  const started = await p.web.evaluate(
    () => (window as any).__started as Array<{ target?: any }>
  )
  expect(started.length, 'the sockets that were started').is.above(0)
  for (const { target } of started) {
    expect(target.practice).equals(true)
    expect(target.gameId).equals(undefined)
  }
  await discard(p)
  await writes.check()
}

export default defineHarness({
  id: 'scoring/practice/voice',
  title: 'A practice game takes a spoken lineup change, a pitch and a single',
  kind: 'e2e',
  covers: [
    'src/app/practice/**',
    'src/app/scoring/RosterChat.tsx',
    'src/app/scoring/dictationControls.tsx',
    'src/server/dictation/scopes.ts'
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
  // The stack's real recogniser and dictation model hear the clips.
  services: ['real-dictation'],
  apps: [],
  secrets: ['speech'],
  costUsd: 0.1,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'lineup-and-plays': lineupAndPlays
  }
})
