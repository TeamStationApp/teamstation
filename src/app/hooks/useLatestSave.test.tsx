import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { type LatestSave, useLatestSave } from './useLatestSave'

/** A venue as far as these cases need one: two parts the queue writes, and the rest. */
interface Venue {
  hours: string
  blackouts: string[]
  claims: string[]
  name: string
}
type Change = Partial<Pick<Venue, 'hours' | 'blackouts' | 'name'>>

const LOADED: Venue = {
  hours: '9-5',
  blackouts: [],
  claims: ['first'],
  name: 'Example Park'
}

/** One request the queue sent, answered or refused by the test. */
interface Sent {
  change: Change
  record: Venue
  answer: (venue: Venue) => Promise<void>
  fail: (message: string) => Promise<void>
}

let root: Root | undefined
let queue: LatestSave<Venue, Change>
let sent: Sent[] = []
/** What the host was told, in order. */
let told: string[] = []
/** What each failure took down: the change refused, and the one behind it. */
let lost: Array<[Change, Change | null]> = []
let draws = 0

function Host({ keys }: { keys?: Array<keyof Venue> }): null {
  queue = useLatestSave<Venue, Change>({
    keys,
    apply: (record, change) => ({ ...record, ...change }),
    send: async (change, record) =>
      await new Promise<Venue>((resolve, reject) => {
        sent.push({
          change,
          record,
          answer: async venue => {
            await act(async () => {
              resolve(venue)
            })
          },
          fail: async message => {
            await act(async () => {
              reject(new Error(message))
            })
          }
        })
      }),
    onSend: () => told.push('send'),
    onAnswer: notice => told.push(`answer ${notice}`),
    onFailure: (failure, refused, dropped) => {
      told.push(`failure ${(failure as Error).message}`)
      lost.push([refused, dropped])
    }
  })
  draws++
  return null
}

async function show(keys?: Array<keyof Venue>): Promise<void> {
  const element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
  await act(async () => {
    root!.render(<Host keys={keys} />)
  })
  await act(async () => {
    queue.outside(LOADED, queue.mark())
  })
}

/** Asks a change, and records how its promise settles. */
async function ask(
  change: Change,
  notice = ''
): Promise<{ settled: () => string }> {
  let settled = 'unsettled'
  await act(async () => {
    queue.save(change, notice).then(
      () => {
        settled = 'resolved'
      },
      (failure: unknown) => {
        settled = `rejected ${(failure as Error).message}`
      }
    )
  })
  return { settled: () => settled }
}

describe('useLatestSave', () => {
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    sent = []
    told = []
    lost = []
    draws = 0
    document.body.replaceChildren()
  })

  it('sets the record whole from a load while it holds none, and shows nothing pending', async () => {
    await show()
    expect(queue.latest).deep.equals(LOADED)
    expect(queue.pending).equals(null)
    expect(sent).deep.equals([])
  })

  it('sends one request at a time, and joins the changes asked meanwhile into one, later values over earlier', async () => {
    await show()
    const first = await ask({ hours: '8-6' }, 'Hours saved.')
    expect(sent.map(each => each.change)).deep.equals([{ hours: '8-6' }])
    expect(told).deep.equals(['send'])
    // Asked while the first is in flight: they wait for it, joined.
    const second = await ask({ blackouts: ['2027-07-04'] }, 'Blackouts saved.')
    const third = await ask({ hours: '7-7' }, 'Hours saved again.')
    expect(sent).length(1)
    expect(queue.pending).deep.equals({
      hours: '7-7',
      blackouts: ['2027-07-04']
    })
    // Every unanswered change shows, in the order asked.
    expect(queue.latest).deep.equals({
      ...LOADED,
      hours: '7-7',
      blackouts: ['2027-07-04']
    })
    await sent[0].answer({ ...LOADED, hours: '8-6' })
    expect(first.settled()).equals('resolved')
    expect(second.settled()).equals('unsettled')
    // One request after it, the later hours over the earlier, the
    // blackouts kept, and the later notice.
    expect(sent.map(each => each.change)).deep.equals([
      { hours: '8-6' },
      { blackouts: ['2027-07-04'], hours: '7-7' }
    ])
    expect(queue.pending).deep.equals({
      blackouts: ['2027-07-04'],
      hours: '7-7'
    })
    await sent[1].answer({
      ...LOADED,
      hours: '7-7',
      blackouts: ['2027-07-04']
    })
    expect(second.settled()).equals('resolved')
    expect(third.settled()).equals('resolved')
    expect(told).deep.equals([
      'send',
      'answer Hours saved.',
      'send',
      'answer Hours saved again.'
    ])
    expect(queue.pending).equals(null)
    expect(queue.latest).deep.equals({
      ...LOADED,
      hours: '7-7',
      blackouts: ['2027-07-04']
    })
  })

  it('builds each request as it goes, from the answer before it, never from the record when the change was asked', async () => {
    await show()
    await ask({ hours: '8-6' })
    await ask({ blackouts: ['2027-07-04'] })
    expect(sent[0].record).deep.equals(LOADED)
    // The server's answer, which is what the next request builds on.
    await sent[0].answer({ ...LOADED, hours: '08:00-18:00' })
    expect(sent[1].record).deep.equals({ ...LOADED, hours: '08:00-18:00' })
    expect(sent[1].change).deep.equals({ blackouts: ['2027-07-04'] })
  })

  it('fails joined changes together, drops the change built on them, and shows the record as last answered', async () => {
    await show()
    const first = await ask({ hours: '8-6' }, 'Hours saved.')
    // Two changes asked while it is in flight, joined into one request.
    const hours = await ask({ hours: '7-7' })
    const blackouts = await ask({ blackouts: ['2027-07-04'] })
    await sent[0].answer({ ...LOADED, hours: '8-6' })
    expect(sent[1].change).deep.equals({
      hours: '7-7',
      blackouts: ['2027-07-04']
    })
    // A third waits behind them, built on them.
    const behind = await ask({ name: 'Sample Park' })
    expect(queue.latest).deep.equals({
      ...LOADED,
      hours: '7-7',
      blackouts: ['2027-07-04'],
      name: 'Sample Park'
    })
    await sent[1].fail('Save refused')
    expect(first.settled()).equals('resolved')
    expect(hours.settled()).equals('rejected Save refused')
    expect(blackouts.settled()).equals('rejected Save refused')
    expect(behind.settled()).equals('rejected Save refused')
    // One failure, and the change behind them never sent.
    expect(told.filter(each => each.startsWith('failure'))).deep.equals([
      'failure Save refused'
    ])
    expect(lost).deep.equals([
      [{ hours: '7-7', blackouts: ['2027-07-04'] }, { name: 'Sample Park' }]
    ])
    expect(sent).length(2)
    expect(queue.pending).equals(null)
    expect(queue.latest).deep.equals({ ...LOADED, hours: '8-6' })
    // The next change builds on the last answer, with nothing dropped in it.
    await ask({ hours: '6-9' })
    expect(sent[2].change).deep.equals({ hours: '6-9' })
    expect(sent[2].record).deep.equals({ ...LOADED, hours: '8-6' })
    await sent[2].fail('Save refused')
    expect(lost.at(-1)).deep.equals([{ hours: '6-9' }, null])
  })

  it('takes only its keys from its own answers, and only the rest from an outside answer sent while a save was in flight', async () => {
    await show(['hours', 'blackouts'])
    await ask({ hours: '8-6' })
    // A claim sent and answered while the hours save is in flight, with the
    // old hours.
    const claimed = queue.mark()
    await act(async () => {
      queue.outside({ ...LOADED, claims: ['first', 'second'] }, claimed)
    })
    expect(queue.latest).deep.equals({
      ...LOADED,
      hours: '8-6',
      claims: ['first', 'second']
    })
    // The hours' answer, read before the claim, comes last: the claim stays.
    await sent[0].answer({ ...LOADED, hours: '8-6', name: 'Old name' })
    expect(queue.latest).deep.equals({
      ...LOADED,
      hours: '8-6',
      claims: ['first', 'second']
    })
    // A load sent before a save and answered after it, now idle, may have
    // read the record before the save committed: the queue's parts stay.
    const loaded = queue.mark()
    await ask({ blackouts: ['2027-07-04'] })
    await sent[1].answer({
      ...LOADED,
      hours: '8-6',
      blackouts: ['2027-07-04']
    })
    await act(async () => {
      queue.outside(
        {
          ...LOADED,
          hours: 'stale',
          blackouts: ['stale'],
          claims: ['second'],
          name: 'Renamed'
        },
        loaded
      )
    })
    expect(queue.latest).deep.equals({
      ...LOADED,
      hours: '8-6',
      blackouts: ['2027-07-04'],
      claims: ['second'],
      name: 'Renamed'
    })
  })

  it('takes a load sent and answered with no save in flight whole, the queue’s parts included', async () => {
    await show(['hours', 'blackouts'])
    await ask({ hours: '8-6' })
    await sent[0].answer({ ...LOADED, hours: '8-6' })
    // A reveal's load, idle from its start to its answer: a co-owner's hours
    // from another device show, as the record now stands.
    const revealed = queue.mark()
    await act(async () => {
      queue.outside(
        { ...LOADED, hours: '7-7', blackouts: ['2027-07-04'] },
        revealed
      )
    })
    expect(queue.latest).deep.equals({
      ...LOADED,
      hours: '7-7',
      blackouts: ['2027-07-04']
    })
    // The next save builds on it.
    await ask({ name: 'Sample Park' })
    expect(sent[1].record).deep.equals({
      ...LOADED,
      hours: '7-7',
      blackouts: ['2027-07-04']
    })
    // A load whose save failed while it was out keeps the queue's parts.
    const during = queue.mark()
    await sent[1].fail('Save refused')
    await act(async () => {
      queue.outside({ ...LOADED, hours: 'stale' }, during)
    })
    expect(queue.latest).deep.equals({
      ...LOADED,
      hours: '7-7',
      blackouts: ['2027-07-04']
    })
  })

  it('takes each answer whole, and an outside answer whole only with no save in flight while it was out, when its keys are the whole record', async () => {
    await show()
    const during = queue.mark()
    await ask({ hours: '8-6' })
    await act(async () => {
      queue.outside({ ...LOADED, name: 'Elsewhere' }, during)
    })
    expect(queue.latest).deep.equals({ ...LOADED, hours: '8-6' })
    await sent[0].answer({ ...LOADED, hours: '8-6', claims: [] })
    expect(queue.latest).deep.equals({ ...LOADED, hours: '8-6', claims: [] })
    // Sent before that answer, it may be older than the record: kept out.
    await act(async () => {
      queue.outside({ ...LOADED, name: 'Elsewhere' }, during)
    })
    expect(queue.latest).deep.equals({ ...LOADED, hours: '8-6', claims: [] })
    const idle = queue.mark()
    await act(async () => {
      queue.outside({ ...LOADED, name: 'Elsewhere' }, idle)
    })
    expect(queue.latest).deep.equals({ ...LOADED, name: 'Elsewhere' })
  })

  it('reads the latest snapshot at once, before the host draws again', async () => {
    await show()
    let read: Venue | undefined
    await act(async () => {
      queue.save({ hours: '8-6' }).catch(() => undefined)
      read = queue.snapshot()
    })
    expect(read).deep.equals({ ...LOADED, hours: '8-6' })
  })

  it('sends after its host has gone, without drawing or answering the host', async () => {
    await show()
    const inFlight = await ask({ hours: '8-6' }, 'Hours saved.')
    const queued = await ask({ blackouts: ['2027-07-04'] }, 'Blackouts saved.')
    const { save } = queue
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    const drawn = draws
    told = []
    // Asked after the host unmounted, it joins the one already waiting.
    let late = 'unsettled'
    save({ name: 'Sample Park' }, 'Name saved.').then(
      () => {
        late = 'resolved'
      },
      () => {
        late = 'rejected'
      }
    )
    await sent[0].answer({ ...LOADED, hours: '8-6' })
    expect(inFlight.settled()).equals('resolved')
    expect(sent.map(each => each.change)).deep.equals([
      { hours: '8-6' },
      { blackouts: ['2027-07-04'], name: 'Sample Park' }
    ])
    expect(sent[1].record).deep.equals({ ...LOADED, hours: '8-6' })
    await sent[1].answer(LOADED)
    expect(queued.settled()).equals('resolved')
    expect(late).equals('resolved')
    // A change asked with nothing in flight goes at once.
    let failed = ''
    const alone = save({ hours: '6-9' }).catch((failure: unknown) => {
      failed = (failure as Error).message
    })
    expect(sent).length(3)
    await sent[2].fail('Gone')
    await alone
    expect(failed).equals('Gone')
    expect(told).deep.equals([])
    expect(draws).equals(drawn)
  })
})
