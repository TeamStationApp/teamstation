import { expect } from 'chai'
import { describe, it } from 'mocha'

import { recordGame, SPONSOR_ANGLES } from './sponsorRecordings'

describe('the sponsor scenarios’ recordings', function () {
  it('records each angle through the stack’s recording action, by title', async function () {
    const sent: Array<Record<string, unknown>> = []
    let made = 0
    const control = {
      remux: async (body: unknown) => {
        const ask = body as Record<string, unknown>
        sent.push(ask)
        if (ask.action === 'recording') return { job: `mj${++made}` }
        return {
          id: ask.id,
          action: 'recording',
          state: 'done',
          done: 3,
          total: 3,
          startedAt: 1,
          updatedAt: 2,
          result: { videoId: `vid_${String(ask.id)}`, durationSec: 1, bytes: 1 }
        }
      }
    }
    const startAt = new Date('2026-12-02T09:00:00Z')
    expect(await recordGame(control, { gameId: 'gam_1', startAt })).deep.equals(
      {
        'Home Plate': 'vid_mj1',
        'First Base': 'vid_mj2',
        'Third Base': 'vid_mj3',
        Outfield: 'vid_mj4'
      }
    )
    const asks = sent.filter(one => one.action === 'recording')
    expect(asks.map(one => [one.title, one.seconds])).deep.equals(
      SPONSOR_ANGLES.map(angle => [angle.title, angle.durationSec])
    )
    expect(asks[0]).deep.include({
      gameId: 'gam_1',
      startAt: '2026-12-02T09:00:00.000Z',
      wait: false
    })
    expect(
      await recordGame(control, {
        gameId: 'gam_2',
        startAt,
        angles: [{ title: 'Home Plate', durationSec: 120 }]
      })
    ).deep.equals({ 'Home Plate': 'vid_mj5' })
  })
})
