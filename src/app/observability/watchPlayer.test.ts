import { expect } from 'chai'
import type { OnLoadData, VideoRef } from 'react-native-video'

import type { EventName, Property } from '../../common/observability/contract'
import { SecureRandomUnavailable } from '../../common/secureRandom'
import { NativeVideoHandle } from '../player/nativeVideoHandle'
import { endLanding, startLanding } from '../player/seekLanding'
import type { VideoEventName, VideoHandle } from '../player/videoHandle'
import { watchPlayer } from './watchPlayer'

describe('Passive player analytics', () => {
  it('counts no watch whose id cannot be made, leaves the player playing, and counts the next', async () => {
    let time = 0
    let source = false
    const player = new NativeVideoHandle(
      () => {},
      () => time
    )
    const rows: EventName[] = []
    const observer = watchPlayer(
      player,
      'vid_example',
      true,
      true,
      () => {
        if (!source) throw new SecureRandomUnavailable('refused')
        return '00000000-0000-4000-8000-000000000001'
      },
      event => rows.push(event),
      () => time
    )
    await player.play()
    player.handlePlaybackState({ isPlaying: true, isSeeking: false })
    time += 2000
    expect(player.actuallyPlaying).equals(true)
    player.handleEnd()
    expect(rows).deep.equals([])

    source = true
    player.handlePlaybackState({ isPlaying: true, isSeeking: false })
    expect(rows).deep.equals(['video_started'])
    observer.close()
  })
  it('resumes counting after Android confirms a playing seek through progress alone', async () => {
    let time = 0
    const player = new NativeVideoHandle(
      () => {},
      () => time
    )
    const rows: Array<{
      event: EventName
      properties: Record<string, Property>
    }> = []
    const observer = watchPlayer(
      player,
      'vid_example',
      true,
      true,
      () => '00000000-0000-4000-8000-000000000001',
      (event, properties) => rows.push({ event, properties }),
      () => time
    )
    await player.play()
    player.handlePlaybackState({ isPlaying: true, isSeeking: false })
    time += 2000
    player.currentTime = 50
    player.handlePlaybackState({ isPlaying: true, isSeeking: true })
    player.handleBuffer({ isBuffering: true })
    const progress = (currentTime: number): void => {
      player.handleProgress({
        currentTime,
        playableDuration: 100,
        seekableDuration: 100
      })
    }
    time += 5000
    progress(50)
    expect(player.actuallyPlaying).equals(false)
    player.handleBuffer({ isBuffering: false })
    progress(50.25)
    expect(player.actuallyPlaying).equals(true)
    time += 3000
    player.pause()
    progress(53.25)
    expect(player.actuallyPlaying).equals(false)
    observer.close()
    expect(
      rows
        .filter(x => x.event === 'watch_progress')
        .reduce((sum, x) => sum + Number(x.properties.ms), 0)
    ).equals(5000)
    expect(rows.filter(x => x.event === 'video_seeked')).length(1)
  })
  it('observes real native callbacks without treating intent as playback or multiplying angles', async () => {
    let time = 0
    const calls: string[] = []
    const player = new NativeVideoHandle(
      () => {},
      () => time
    )
    player.attach({
      seek: () => calls.push('seek'),
      resume: () => calls.push('resume')
    } as unknown as VideoRef)
    const load = {
      duration: 1000,
      currentTime: 0,
      naturalSize: { width: 100, height: 100 }
    }
    player.handleLoad(load as OnLoadData)
    const events: Array<{
      event: EventName
      properties: Record<string, Property>
    }> = []
    const observer = watchPlayer(
      player,
      'vid_example',
      true,
      true,
      () => '00000000-0000-4000-8000-000000000001',
      (event, properties) => events.push({ event, properties }),
      () => time
    )
    await player.play()
    time += 5000
    expect(events).length(0)
    player.handlePlaybackState({ isPlaying: true, isSeeking: false })
    time += 10000
    player.handleBuffer({ isBuffering: true })
    time += 5000
    player.handleBuffer({ isBuffering: false })
    player.handlePlaybackState({ isPlaying: true, isSeeking: false })
    time += 2000
    observer.foreground(false)
    time += 5000
    observer.foreground(true)
    time += 3000
    observer.select(false)
    time += 5000
    observer.select(true)
    player.currentTime = 200
    player.handlePlaybackState({ isPlaying: false, isSeeking: true })
    time += 5000
    // Progress may clear the pending seek before AVPlayer's completion arrives.
    player.handleProgress({
      currentTime: 200,
      playableDuration: 1000,
      seekableDuration: 1000
    })
    player.handleSeek({ currentTime: 200, seekTime: 200 })
    player.handlePlaybackState({ isPlaying: true, isSeeking: false })
    player.playbackRate = 0.25
    time += 1000
    player.pause()
    time += 5000
    player.handleEnd()
    expect(
      events
        .filter(x => x.event === 'watch_progress')
        .reduce((n, x) => n + Number(x.properties.ms), 0)
    ).equals(16000)
    expect(events.map(x => x.event)).includes('video_completed')
    expect(events.filter(x => x.event === 'video_seeked')).length(1)
    expect(calls).deep.equals(['seek', 'resume'])
    await player.play()
    player.handlePlaybackState({ isPlaying: true, isSeeking: false })
    time += 1000
    player.handleError({ error: {} })
    time += 1000
    player.reset()
    observer.close()
    const count = events.length
    player.handlePlaybackState({ isPlaying: true, isSeeking: false })
    expect(events).length(count)
  })

  it('handles browser media events, unknown live positions, source reset and replay', () => {
    let time = 0
    const listeners = new Map<string, () => void>()
    const player = {
      paused: false,
      readyState: 4,
      currentTime: NaN,
      playbackRate: Infinity,
      addEventListener: (name: string, fn: () => void) =>
        listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name)
    }
    const rows: Array<{
      event: EventName
      properties: Record<string, Property>
    }> = []
    const observer = watchPlayer(
      player as unknown as VideoHandle,
      'vid_example',
      false,
      false,
      () => '00000000-0000-4000-8000-000000000001',
      (event, properties) => rows.push({ event, properties }),
      () => time
    )
    const fire = (event: VideoEventName): void => {
      listeners.get(event)!()
    }
    time += 10000
    observer.select(true)
    observer.foreground(true)
    fire('playing')
    player.currentTime = 2
    player.playbackRate = -0.25
    fire('timeupdate')
    time += 1000
    fire('seeking')
    time += 5000
    fire('seeked')
    player.paused = true
    player.currentTime = 20
    fire('seeking')
    fire('seeking')
    fire('seeked')
    player.currentTime = 40
    fire('seeking')
    fire('seeked')
    expect(rows.filter(x => x.event === 'video_seeked')).length(3)
    player.paused = false
    fire('playing')
    time += 2000
    fire('ended')
    fire('playing')
    time += 1000
    fire('emptied')
    observer.close()
    expect(
      rows
        .filter(x => x.event === 'watch_progress')
        .reduce((n, x) => n + Number(x.properties.ms), 0)
    ).equals(4000)
    expect(rows.some(x => x.event === 'video_completed')).equals(true)
    expect(rows.some(x => x.properties.rt === -0.25)).equals(true)
    expect(listeners.size).equals(0)
  })

  it('counts no viewing for a seek’s landing play, and sends what a held seek sends (U10)', () => {
    const listeners = new Map<string, () => void>()
    let time = 0
    const player = {
      paused: true,
      readyState: 4,
      currentTime: 10,
      playbackRate: 1,
      addEventListener: (name: string, fn: () => void) =>
        listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name)
    }
    const rows: Array<{
      event: EventName
      properties: Record<string, Property>
    }> = []
    const observer = watchPlayer(
      player as unknown as VideoHandle,
      'vid_example',
      true,
      true,
      () => '00000000-0000-4000-8000-000000000001',
      (event, properties) => rows.push({ event, properties }),
      () => time
    )
    const fire = (event: VideoEventName): void => {
      listeners.get(event)?.()
    }
    const events = (from: number): EventName[] =>
      rows.slice(from).map(row => row.event)
    const watched = (from: number): number =>
      rows
        .slice(from)
        .filter(row => row.event === 'watch_progress')
        .reduce((n, row) => n + Number(row.properties.ms), 0)
    // The viewer plays it, then the grid holds it.
    player.paused = false
    fire('playing')
    time += 1000
    fire('timeupdate')
    player.paused = true
    fire('pause')
    expect(events(0)).deep.equals([
      'video_started',
      'video_paused',
      'watch_progress'
    ])

    // A scrub: the held tile lands its seek playing, muted, then is paused.
    let mark = rows.length
    startLanding(player)
    player.currentTime = 50
    fire('seeking')
    player.paused = false
    fire('play')
    fire('playing')
    time += 500
    player.currentTime = 50.4
    fire('timeupdate')
    fire('waiting')
    fire('seeked')
    time += 500
    player.currentTime = 50.8
    fire('timeupdate')
    player.paused = true
    endLanding(player)
    fire('pause')
    expect(events(mark)).deep.equals([
      'video_buffering_started',
      'video_seeked',
      'video_buffering_ended'
    ])

    // The same landing, the grid wanting the tile by its end: left playing,
    // it is the viewer's from there, with one resume.
    mark = rows.length
    startLanding(player)
    player.currentTime = 80
    fire('seeking')
    player.paused = false
    fire('playing')
    time += 500
    fire('timeupdate')
    fire('seeked')
    endLanding(player)
    time += 2000
    player.currentTime = 82
    fire('timeupdate')
    observer.close()
    expect(events(mark).filter(event => event === 'video_resumed')).length(1)
    expect(events(mark)).not.includes('video_paused')
    expect(watched(mark)).equals(2000)
    // Closed: a later landing's end reaches nothing.
    const count = rows.length
    startLanding(player)
    endLanding(player)
    expect(rows).length(count)
  })

  it('takes a landing’s own playing, heard after it landed and paused, for no resume (U10)', () => {
    const listeners = new Map<string, () => void>()
    let time = 0
    const player = {
      paused: true,
      readyState: 4,
      currentTime: 10,
      playbackRate: 1,
      addEventListener: (name: string, fn: () => void) =>
        listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name)
    }
    const rows: EventName[] = []
    const observer = watchPlayer(
      player as unknown as VideoHandle,
      'vid_example',
      true,
      true,
      () => '00000000-0000-4000-8000-000000000001',
      event => rows.push(event),
      () => time
    )
    const fire = (event: VideoEventName): void => {
      listeners.get(event)?.()
    }
    // A held tile's seek lands at its seeked: paused, the landing over...
    startLanding(player)
    player.currentTime = 50
    fire('seeking')
    endLanding(player)
    // ...then the queued events: seeked, playing, and the landing's pause.
    fire('seeked')
    fire('playing')
    time += 1000
    fire('timeupdate')
    fire('pause')
    observer.close()
    expect(rows).not.includes('video_resumed')
    expect(rows).not.includes('video_started')
    expect(rows).not.includes('video_paused')
    expect(rows).not.includes('watch_progress')
  })

  it('starts as not playing when made while its player is landing (U10)', () => {
    const listeners = new Map<string, () => void>()
    const player = {
      paused: false,
      readyState: 4,
      currentTime: 10,
      playbackRate: 1,
      addEventListener: (name: string, fn: () => void) =>
        listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name)
    }
    const rows: EventName[] = []
    startLanding(player)
    const observer = watchPlayer(
      player as unknown as VideoHandle,
      'vid_example',
      true,
      true,
      () => '00000000-0000-4000-8000-000000000001',
      event => rows.push(event),
      () => 0
    )
    expect(rows).deep.equals([])
    observer.close()
    endLanding(player)
    expect(rows).deep.equals([])
  })
})
