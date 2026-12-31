import { expect } from 'chai'
import { describe, it } from 'mocha'

import { REEL_LEAD_MS, reelRecording, reelStart } from './sponsorGame'

const NOW = Date.parse('2026-12-21T20:00:00.000Z')

/**
 * A stack control that answers the logo read with `acceptedAt` and the
 * `recording` action with a finished media job, recording what it was asked.
 */
function fakeControl(acceptedAt: unknown): {
  sql: (
    text: string,
    values?: unknown[]
  ) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }>
  remux: (body: unknown) => Promise<unknown>
  queries: Array<{ text: string; values?: unknown[] }>
  bodies: Array<Record<string, unknown>>
} {
  const queries: Array<{ text: string; values?: unknown[] }> = []
  const bodies: Array<Record<string, unknown>> = []
  return {
    queries,
    bodies,
    sql: async (text, values) => {
      queries.push({ text, values })
      return { rows: [{ accepted_at: acceptedAt }], rowCount: 1 }
    },
    remux: async asked => {
      const body = asked as Record<string, unknown>
      bodies.push(body)
      if (body.action === 'recording') return { job: 'job-1' }
      return {
        id: 'job-1',
        action: 'recording',
        state: 'done',
        done: 3,
        total: 3,
        result: { videoId: 'vid_reel1', durationSec: 300, bytes: 1 },
        startedAt: NOW,
        updatedAt: NOW
      }
    }
  }
}

describe('sponsorGame: the recorded reel game’s recording', function () {
  it('begins a minute ago when no logo is accepted, or it was before that', function () {
    expect(reelStart(NOW)).equals(NOW - REEL_LEAD_MS)
    expect(reelStart(NOW, NOW - 5 * 60_000)).equals(NOW - REEL_LEAD_MS)
    expect(reelStart(NOW, NOW - REEL_LEAD_MS - 1000)).equals(NOW - REEL_LEAD_MS)
  })

  it('begins just after a logo accepted within the last minute', function () {
    expect(reelStart(NOW, NOW - 5000)).equals(NOW - 4000)
    expect(reelStart(NOW, NOW - REEL_LEAD_MS)).equals(NOW - REEL_LEAD_MS + 1000)
  })

  it('reads the league’s logo and asks the stack’s ingest for five minutes from after it', async function () {
    const control = fakeControl(new Date(NOW - 10_000))
    const made = await reelRecording(
      { control, gameId: 'game-1', league: 'league-1' },
      NOW
    )
    expect(made).deep.equals({ videoId: 'vid_reel1', startAt: NOW - 9000 })
    expect(control.queries).length(1)
    expect(control.queries[0].text).match(/from sponsor_logos/)
    expect(control.queries[0].values).deep.equals(['league-1'])
    expect(control.bodies[0]).deep.equals({
      action: 'recording',
      gameId: 'game-1',
      title: 'Sponsor camera',
      startAt: new Date(NOW - 9000).toISOString(),
      seconds: 300,
      wait: false
    })
    expect(control.bodies[1]).deep.equals({ action: 'media-job', id: 'job-1' })
  })

  it('begins a minute ago when the league has no logo, and takes the time as text', async function () {
    const none = fakeControl(null)
    expect(
      await reelRecording(
        { control: none, gameId: 'game-1', league: 'league-1' },
        NOW
      )
    ).deep.equals({ videoId: 'vid_reel1', startAt: NOW - REEL_LEAD_MS })
    expect(none.bodies[0].startAt).equals(
      new Date(NOW - REEL_LEAD_MS).toISOString()
    )

    const text = fakeControl(new Date(NOW - 2000).toISOString())
    const made = await reelRecording(
      { control: text, gameId: 'game-1', league: 'league-1' },
      NOW
    )
    expect(made.startAt).equals(NOW - 1000)
  })

  it('waits for a logo accepted by a clock ahead of this one', async function () {
    const before = Date.now()
    const { startAt } = await reelRecording(
      {
        control: fakeControl(new Date(before + 200)),
        gameId: 'game-1',
        league: 'league-1'
      },
      before
    )
    expect(startAt).equals(before + 1200)
    expect(Date.now()).at.least(startAt - 1)
  })
})
