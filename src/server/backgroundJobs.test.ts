import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type BackgroundJobs,
  skipWhileRunning,
  startBackgroundJobs,
  type Stoppable
} from './backgroundJobs'

const OFF: Stoppable = { stop: async () => undefined }

/** A child that writes down the signal it was stopped with. */
function child(name: string, ran: string[]): Stoppable {
  return {
    stop: async signal => {
      ran.push(`stop ${name} ${String(signal)}`)
    }
  }
}

/** Jobs that write down that they ran, with the path's own key sweep. */
function recordingJobs(
  ran: string[],
  keySweep: boolean
): BackgroundJobs<Stoppable> {
  const job = (name: string) => (): void => {
    ran.push(name)
  }
  return {
    reopenInterrupted: job('reopenInterrupted'),
    startPurge: job('startPurge'),
    startDiscardSweep: job('startDiscardSweep'),
    ...(keySweep ? { startKeySweep: job('startKeySweep') } : {}),
    startLocalCopyWarnings: job('startLocalCopyWarnings'),
    startRsvpReminders: () => {
      ran.push('startRsvpReminders')
      return child('rsvpReminders', ran)
    },
    startUmpireDigests: () => {
      ran.push('startUmpireDigests')
      return child('umpireDigests', ran)
    },
    startChatAttachmentPurge: job('startChatAttachmentPurge'),
    startChatReconciler: job('startChatReconciler'),
    startRosterBumpPrune: job('startRosterBumpPrune'),
    startTessClearing: job('startTessClearing'),
    startSponsorSweeps: () => {
      ran.push('startSponsorSweeps')
      return child('sponsorSweeps', ran)
    },
    startRecapWorker: () => {
      ran.push('startRecapWorker')
      return child('recapWorker', ran)
    },
    startPushSender: () => {
      ran.push('startPushSender')
      return child('pushSender', ran)
    },
    startStatsBuilder: () => {
      ran.push('startStatsBuilder')
      return child('statsBuilder', ran)
    }
  }
}

describe('startBackgroundJobs', function () {
  it('runs each job of the forking path, and stops the reminder and umpire digest sweeps and both children at once', async function () {
    const ran: string[] = []
    const said: string[] = []
    const children = startBackgroundJobs(
      true,
      recordingJobs(ran, true),
      OFF,
      message => said.push(message)
    )
    expect(children).not.equals(OFF)
    expect(ran).deep.equals([
      'reopenInterrupted',
      'startPurge',
      'startDiscardSweep',
      'startKeySweep',
      'startLocalCopyWarnings',
      'startRsvpReminders',
      'startUmpireDigests',
      'startChatAttachmentPurge',
      'startChatReconciler',
      'startRosterBumpPrune',
      'startTessClearing',
      'startSponsorSweeps',
      'startRecapWorker',
      'startPushSender',
      'startStatsBuilder'
    ])
    expect(said).deep.equals([])
    ran.length = 0
    await children.stop('SIGTERM')
    expect(ran).deep.equals([
      'stop rsvpReminders SIGTERM',
      'stop umpireDigests SIGTERM',
      'stop sponsorSweeps SIGTERM',
      'stop recapWorker SIGTERM',
      'stop pushSender SIGTERM',
      'stop statsBuilder SIGTERM'
    ])
  })

  it('adds no key sweep to the unclustered path', function () {
    const ran: string[] = []
    startBackgroundJobs(true, recordingJobs(ran, false), OFF, () => undefined)
    expect(ran).deep.equals([
      'reopenInterrupted',
      'startPurge',
      'startDiscardSweep',
      'startLocalCopyWarnings',
      'startRsvpReminders',
      'startUmpireDigests',
      'startChatAttachmentPurge',
      'startChatReconciler',
      'startRosterBumpPrune',
      'startTessClearing',
      'startSponsorSweeps',
      'startRecapWorker',
      'startPushSender',
      'startStatsBuilder'
    ])
  })

  it('starts the RSVP reminder and umpire digest sweeps when on, and not when off', function () {
    for (const enabled of [true, false]) {
      const ran: string[] = []
      startBackgroundJobs(
        enabled,
        recordingJobs(ran, false),
        OFF,
        () => undefined
      )
      expect(ran.includes('startRsvpReminders')).equals(enabled)
      expect(ran.includes('startUmpireDigests')).equals(enabled)
      // Right after the reminders it shares the push queue with.
      if (enabled)
        expect(ran.indexOf('startUmpireDigests')).equals(
          ran.indexOf('startRsvpReminders') + 1
        )
    }
  })

  it('starts the sponsor sweeps once, only when on, and stops them with the children', async function () {
    for (const enabled of [true, false]) {
      const ran: string[] = []
      const children = startBackgroundJobs(
        enabled,
        recordingJobs(ran, false),
        OFF,
        () => undefined
      )
      expect(ran.filter(name => name === 'startSponsorSweeps').length).equals(
        enabled ? 1 : 0
      )
      ran.length = 0
      await children.stop('SIGTERM')
      expect(ran.includes('stop sponsorSweeps SIGTERM')).equals(enabled)
    }
  })

  it('starts the recap worker once, only when on, and stops it with the others', async function () {
    for (const enabled of [true, false]) {
      const ran: string[] = []
      const children = startBackgroundJobs(
        enabled,
        recordingJobs(ran, false),
        OFF,
        () => undefined
      )
      expect(ran.filter(name => name === 'startRecapWorker').length).equals(
        enabled ? 1 : 0
      )
      ran.length = 0
      await children.stop('SIGTERM')
      expect(ran.includes('stop recapWorker SIGTERM')).equals(enabled)
    }
  })

  it('supervises the push sender only when on', function () {
    for (const enabled of [true, false]) {
      const ran: string[] = []
      startBackgroundJobs(
        enabled,
        recordingJobs(ran, false),
        OFF,
        () => undefined
      )
      expect(ran.includes('startPushSender')).equals(enabled)
    }
  })

  for (const keySweep of [true, false]) {
    it(`runs none of them when off, ${keySweep ? 'forking' : 'unclustered'}, and says so`, function () {
      const ran: string[] = []
      const said: string[] = []
      const children = startBackgroundJobs(
        false,
        recordingJobs(ran, keySweep),
        OFF,
        message => said.push(message)
      )
      expect(children).equals(OFF)
      expect(ran).deep.equals([])
      expect(said).deep.equals([
        'background jobs are switched off (backgroundJobs is false)'
      ])
    })
  }
})

describe('skipWhileRunning', function () {
  it('skips a start while the last sweep runs, and starts again once it ends', async function () {
    let starts = 0
    let finish = (): void => {}
    const sweep = skipWhileRunning(async () => {
      await new Promise<void>(resolve => {
        starts++
        finish = resolve
      })
    })
    sweep()
    sweep()
    expect(starts).equals(1)
    finish()
    await new Promise(resolve => setImmediate(resolve))
    sweep()
    expect(starts).equals(2)
    finish()
  })

  it('starts again after a sweep that failed', async function () {
    let starts = 0
    const sweep = skipWhileRunning(async () => {
      starts++
      throw new Error('stalled')
    })
    sweep()
    await new Promise(resolve => setImmediate(resolve))
    sweep()
    expect(starts).equals(2)
  })
})
