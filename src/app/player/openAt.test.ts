import { expect } from 'chai'
import { describe, it } from 'mocha'

import { cardOpenSec, type CardVideo } from './openAt'

const START = '2026-05-01T18:00:00.000Z'

const recorded = (id = 'v1', startAt: string | null = START): CardVideo => ({
  id,
  status: 'ready',
  startAt,
  syncOffsetSec: 0,
  durationSec: 3600
})

describe('where the card opens a new source', function () {
  it('opens at the switch’s unrounded second over the resume’s own', function () {
    expect(
      cardOpenSec({ videoId: 'v1', openSec: 61.37, sec: 61 }, recorded())
    ).equals(61.37)
    expect(
      cardOpenSec(
        { videoId: 'v1', openSec: 42.5, wallMs: Date.parse(START) + 99000 },
        recorded()
      )
    ).equals(42.5)
  })

  it('opens at the resume’s second alone', function () {
    expect(cardOpenSec({ videoId: 'v1', sec: 125.25 }, recorded())).equals(
      125.25
    )
  })

  it('converts a wall-time resume into this recording', function () {
    expect(
      cardOpenSec(
        { videoId: 'v1', wallMs: Date.parse(START) + 90500 },
        recorded()
      )
    ).equals(90.5)
    // A recording that started 30 s after the moment's clock.
    expect(
      cardOpenSec(
        { videoId: 'v1', wallMs: Date.parse(START) + 90000 },
        recorded('v1', '2026-05-01T18:00:30.000Z')
      )
    ).equals(60)
  })

  it('opens a resume at or near the recording’s end a second short of it', function () {
    // An angle switch to a camera that stopped earlier, clamped to its end.
    expect(cardOpenSec({ videoId: 'v1', openSec: 3600 }, recorded())).equals(
      3599
    )
    expect(cardOpenSec({ videoId: 'v1', sec: 3599.5 }, recorded())).equals(3599)
    // A wall time past the recording's end, clamped there.
    expect(
      cardOpenSec(
        { videoId: 'v1', wallMs: Date.parse(START) + 4_000_000 },
        recorded()
      )
    ).equals(3599)
    // Short of the last second: as it was.
    expect(cardOpenSec({ videoId: 'v1', sec: 3598.5 }, recorded())).equals(
      3598.5
    )
    // A length unknown: as it was.
    expect(
      cardOpenSec(
        { videoId: 'v1', sec: 3600 },
        { ...recorded(), durationSec: null }
      )
    ).equals(3600)
    // A recording under a second long has nothing to open into.
    expect(
      cardOpenSec(
        { videoId: 'v1', sec: 0.5 },
        { ...recorded(), durationSec: 1 }
      )
    ).equals(null)
  })

  it('opens as before for another video’s resume', function () {
    expect(cardOpenSec({ videoId: 'v2', sec: 30 }, recorded())).equals(null)
  })

  it('opens as before for a live video', function () {
    expect(
      cardOpenSec({ videoId: 'v1', sec: 30 }, { ...recorded(), status: 'live' })
    ).equals(null)
  })

  it('opens as before with no resume or no video', function () {
    expect(cardOpenSec(undefined, recorded())).equals(null)
    expect(cardOpenSec({ videoId: 'v1', sec: 30 }, undefined)).equals(null)
    expect(cardOpenSec({ videoId: 'v1' }, recorded())).equals(null)
  })

  it('opens as before at or before the start', function () {
    expect(cardOpenSec({ videoId: 'v1', sec: 0 }, recorded())).equals(null)
    expect(cardOpenSec({ videoId: 'v1', openSec: -2 }, recorded())).equals(null)
    // A wall time before the recording began is clamped to its start.
    expect(
      cardOpenSec(
        { videoId: 'v1', wallMs: Date.parse(START) - 5000 },
        recorded()
      )
    ).equals(null)
  })
})
