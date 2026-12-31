import { expect } from 'chai'
import { describe, it } from 'mocha'

import { onExplicitSeek, seekTo } from './explicitSeek'
import type { VideoHandle } from './videoHandle'
import { seekBy } from './zones'

describe('a seek the viewer made', function () {
  it('tells every party waiting on the player, then moves it', function () {
    const video = { currentTime: 10 }
    const heard: string[] = []
    const stopA = onExplicitSeek(video, () =>
      heard.push(`a@${video.currentTime}`)
    )
    onExplicitSeek(video, () => heard.push(`b@${video.currentTime}`))
    seekTo(video, 42)
    expect(heard).deep.equals(['a@10', 'b@10'])
    expect(video.currentTime).equals(42)
    stopA()
    seekTo(video, 7)
    expect(heard).deep.equals(['a@10', 'b@10', 'b@42'])
    // A player nobody waits on just moves.
    const other = { currentTime: 0 }
    seekTo(other, 3)
    expect(other.currentTime).equals(3)
  })

  it('says how far a step was asked to go, whatever room there is for it', function () {
    const video = { currentTime: 0, duration: 4 }
    const heard: Array<number | undefined> = []
    onExplicitSeek(video, stepSec => heard.push(stepSec))
    seekBy(video as VideoHandle, -10)
    seekBy(video as VideoHandle, 10)
    seekTo(video, 2, 'scrub')
    expect(heard).deep.equals([-10, 10, undefined])
  })
})
