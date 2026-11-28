import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { narratedScenarios } from './game-replay.e2e'

/**
 * The replay's announcer, read aloud by real text to speech: the stack's
 * dictation points at the caller's `speech` key (real-dictation), which the
 * server's speech settings fall back to. The scenarios themselves live with
 * the rest of the replay in game-replay.e2e.ts.
 */

type Scenario = (ctx: HarnessContext) => Promise<void>

/**
 * `run`, on a stack that really speaks: the runner hands this spec a
 * real-dictation stack, whose health offers narration (a stand-in stack's
 * says it does not), so a stack that cannot narrate fails here rather than
 * at a silent 503 deep in the scenario.
 */
function onRealSpeech(run: Scenario): Scenario {
  return async ctx => {
    const answer = await fetch(`${ctx.stack.origin}/api/v1/health`)
    expect(answer.status, 'the stack is healthy').equals(200)
    const health = (await answer.json()) as { narration?: boolean }
    expect(
      health.narration,
      'the stack the runner gave the announcer offers narration'
    ).equals(true)
    await run(ctx)
  }
}

export default defineHarness({
  id: 'playback/replay-web/game-replay-announcer',
  title:
    'The replay announcer reads each play aloud, live, final, after a rewind and for the scorers',
  kind: 'e2e',
  covers: ['src/app/replay/**', 'src/common/replay/**', 'src/server/replay/**'],
  stack: 'isolated',
  fixtures: ['replay-league'],
  exclusive: false,
  surfaces: {
    // The replay draws the field in 3D (gpu) and plays the announcer's MP3s:
    // the Mac's Chrome for Testing.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['video', 'gpu'], codecs: ['aac'] }
    }
  },
  services: ['real-dictation'],
  apps: [],
  secrets: ['speech'],
  costUsd: 0.05,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: Object.fromEntries(
    Object.entries(narratedScenarios).map(([name, run]) => [
      name,
      onRealSpeech(run)
    ])
  )
})
