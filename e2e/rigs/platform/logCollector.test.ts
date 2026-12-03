import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../core/result'
import {
  appErrorProblems,
  collectorEndpoint,
  type CollectorRow,
  newAppError,
  since,
  storedAppErrors
} from './logCollector'

const good = (id: string, c?: string): CollectorRow => ({
  D: '2026-12-01T00:00:00Z',
  A: 'TS',
  I: id,
  N: 'development',
  V: '1.2.3',
  E: 'app_error',
  L: 'fatal',
  P: c == null ? {} : { c }
})

/** A control whose `call` answers `answers` in turn, recording what it was sent. */
function control(answers: unknown[]): {
  call: (method: string, route: string, body?: unknown) => Promise<any>
  sent: Array<[string, string, unknown]>
} {
  const sent: Array<[string, string, unknown]> = []
  return {
    sent,
    call: async (method, route, body) => {
      sent.push([method, route, body])
      const next = answers.length > 1 ? answers.shift() : answers[0]
      if (next instanceof Error) throw next
      return next
    }
  }
}

const refused = (status: number): Error =>
  new Error(
    `the stack's control answered GET logs/collector with ${status}: none`
  )

describe('the log collector rig', function () {
  it('finds nothing wrong with a right row, and names each fault', function () {
    expect(appErrorProblems(good('a'), 'TS')).deep.equals([])
    const { D, ...rest } = good('a')
    const bad = { ...rest, D, N: 'production', V: '', A: 'TS web' }
    expect(
      appErrorProblems({ ...bad, P: { m: 'Sentry test error' } }, 'TS')
    ).deep.equals([
      'app is TS web, not TS',
      'environment is production, not development',
      'no app version',
      'D is not the first key',
      'the test error’s text was stored'
    ])
  })

  it('reads the endpoint, and is blocked where the stack has no collector', async function () {
    const endpoint = { origin: 'https://collector.example.test', project: '1' }
    expect(await collectorEndpoint(control([endpoint]))).deep.equals(endpoint)
    for (const status of [404, 501]) {
      let error: unknown
      await collectorEndpoint(control([refused(status)])).catch(
        (e: unknown) => {
          error = e
        }
      )
      expect(error).instanceOf(BlockedError)
    }
    let other: unknown
    await collectorEndpoint(control([new Error('boom')])).catch(
      (e: unknown) => {
        other = e
      }
    )
    expect(other).not.instanceOf(BlockedError)
  })

  it('searches the app’s errors at a level', async function () {
    const fake = control([{ rows: [good('a')] }])
    const rows = await storedAppErrors(fake, {
      from: 'T',
      app: 'TS',
      level: 'fatal'
    })
    expect(rows.map(row => row.I)).deep.equals(['a'])
    const [method, route, body] = fake.sent[0]
    expect([method, route]).deep.equals(['POST', 'logs/search'])
    expect(body).to.include({
      environment: 'development',
      from: 'T',
      app: 'TS',
      event: 'app_error',
      level: 'fatal'
    })
    let error: unknown
    await storedAppErrors(control([new Error('boom')]), {
      from: 'T',
      app: 'TS',
      level: 'fatal'
    }).catch((e: unknown) => {
      error = e
    })
    expect(error).not.instanceOf(BlockedError)
    await storedAppErrors(control([refused(404)]), {
      from: 'T',
      app: 'TS',
      level: 'fatal'
    }).catch((e: unknown) => {
      error = e
    })
    expect(error).instanceOf(BlockedError)
  })

  it('waits for a new row of the class asked for, and remembers it', async function () {
    const seen = new Set(['old'])
    const fake = control([
      { rows: [good('old')] },
      { rows: [good('old'), good('js')] },
      { rows: [good('old'), good('js'), good('native', 'RuntimeException')] }
    ])
    const first = await newAppError(
      fake,
      { from: 'T', app: 'TS', level: 'fatal', seen },
      5000
    )
    expect(first.I).equals('js')
    const second = await newAppError(
      fake,
      {
        from: 'T',
        app: 'TS',
        level: 'fatal',
        seen,
        classification: 'RuntimeException'
      },
      5000
    )
    expect(second.I).equals('native')
    expect([...seen]).deep.equals(['old', 'js', 'native'])
  })

  it('fails on a wrong row, times out on none, and stops when blocked', async function () {
    let error: unknown
    await newAppError(
      control([{ rows: [{ ...good('x'), N: 'production' }] }]),
      { from: 'T', app: 'TS', level: 'fatal', seen: new Set() },
      100
    ).catch((e: unknown) => {
      error = e
    })
    expect(String(error)).contains('environment is production')
    await newAppError(
      control([{ rows: [] }]),
      { from: 'T', app: 'TS', level: 'error', seen: new Set() },
      100
    ).catch((e: unknown) => {
      error = e
    })
    expect(String(error)).contains('No indexed error event from TS')
    const started = Date.now()
    await newAppError(
      control([refused(404)]),
      { from: 'T', app: 'TS', level: 'error', seen: new Set() },
      60_000
    ).catch((e: unknown) => {
      error = e
    })
    expect(error).instanceOf(BlockedError)
    expect(Date.now() - started).lessThan(5000)
  })

  it('starts a search five seconds early', function () {
    expect(since(Date.parse('2026-12-01T00:00:10Z'))).equals(
      '2026-12-01T00:00:05.000Z'
    )
  })
})
