import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { MachineRemote, Ran } from '../core/machine'
import type { E2eContext } from '../core/spec'
import { FixtureEmailRateLimit, scoringFixtureLink } from './scoringFixtureLink'

const HANDLE = {
  version: 4,
  id: 'e2e-stack-20261207-120000',
  name: 'e2e-05',
  origin: 'https://e2e-05.example.test',
  api: 'https://e2e-05.example.test/api/v1',
  machine: 'tm-abcdefgh23',
  serverLog: '/example/log/api.log',
  hlsRoot: '/example/media/videos',
  databaseUrl: 'postgres://e2e_role:pw@127.0.0.1:5432/teamstation'
}

const EMAIL = 'fixture+scorer@example.test'

function context(attached: unknown = HANDLE): E2eContext {
  return { stack: { attached } } as unknown as E2eContext
}

/** A machine whose `ssh` answers `answers` in turn, recording each command and its options. */
function machines(answers: Array<Partial<Ran>>): {
  remoteFor: (machine: string) => MachineRemote
  ran: Array<[string, string, unknown]>
} {
  const ran: Array<[string, string, unknown]> = []
  const remoteFor = (machine: string): MachineRemote =>
    ({
      machine,
      ssh: async (command: string, options: unknown) => {
        ran.push([machine, command, options])
        return { code: 0, stdout: '', stderr: '', ...answers.shift() }
      }
    }) as unknown as MachineRemote
  return { remoteFor, ran }
}

/** A fetch answering `status`, recording each request. */
function sender(status: number): {
  fetchFn: typeof fetch
  sent: Array<[string, RequestInit]>
} {
  const sent: Array<[string, RequestInit]> = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push([url, init])
    return new Response(null, { status })
  }) as typeof fetch
  return { fetchFn, sent }
}

async function failure(promise: Promise<unknown>): Promise<Error> {
  return await promise.then(
    () => {
      throw new Error('expected a failure')
    },
    (error: unknown) => error as Error
  )
}

describe("a scoring fixture account's sign-in link", function () {
  it('asks the stack for a code, then finds the link in its log on the machine', async function () {
    const { remoteFor, ran } = machines([
      { stdout: '' },
      {
        stdout: `sign-in code for ${EMAIL}: 123456\nlink: https://e2e-05.example.test/signin/abc-DEF_9\n`
      }
    ])
    const { fetchFn, sent } = sender(202)
    expect(
      await scoringFixtureLink(context(), EMAIL, 'ios', {
        remoteFor,
        fetch: fetchFn,
        pauseMs: 0
      })
    ).equals('signin/abc-DEF_9')
    expect(sent).has.length(1)
    expect(sent[0][0]).equals(
      'https://e2e-05.example.test/api/v1/auth/email-code'
    )
    expect(sent[0][1].method).equals('POST')
    expect(JSON.parse(sent[0][1].body as string)).deep.equals({
      email: EMAIL,
      origin: 'ios'
    })
    const grep = `grep -F -A1 'sign-in code for ${EMAIL}:' /example/log/api.log | tail -2`
    expect(ran).deep.equals([
      ['tm-abcdefgh23', grep, { timeoutMs: 10000 }],
      ['tm-abcdefgh23', grep, { timeoutMs: 10000 }]
    ])
  })

  it('finds a browser sign-in link too', async function () {
    const { remoteFor } = machines([
      { stdout: 'link: https://e2e-05.example.test/signin-browser/xyz\n' }
    ])
    expect(
      await scoringFixtureLink(context(), EMAIL, 'web', {
        remoteFor,
        fetch: sender(202).fetchFn,
        pauseMs: 0
      })
    ).equals('signin/xyz')
  })

  it('gives up after twelve reads that find nothing', async function () {
    const { remoteFor, ran } = machines([])
    const error = await failure(
      scoringFixtureLink(context(), EMAIL, 'android', {
        remoteFor,
        fetch: sender(202).fetchFn,
        pauseMs: 0
      })
    )
    expect(error.message).equals(
      'The isolated stack did not deliver the fixture sign-in'
    )
    expect(ran).has.length(12)
  })

  it('stops at a read that mason or ssh failed', async function () {
    const { remoteFor, ran } = machines([
      { code: 255, stderr: 'kex_exchange_identification: closed\n' }
    ])
    const error = await failure(
      scoringFixtureLink(context(), EMAIL, 'ios', {
        remoteFor,
        fetch: sender(202).fetchFn,
        pauseMs: 0
      })
    )
    expect(error.message).equals(
      'Reading the isolated stack log exited 255: kex_exchange_identification: closed'
    )
    expect(ran).has.length(1)
  })

  it('names a rate limit, and any other refusal, without reading the log', async function () {
    const { remoteFor, ran } = machines([])
    const limited = await failure(
      scoringFixtureLink(context(), EMAIL, 'ios', {
        remoteFor,
        fetch: sender(429).fetchFn
      })
    )
    expect(limited).instanceOf(FixtureEmailRateLimit)
    const refused = await failure(
      scoringFixtureLink(context(), EMAIL, 'ios', {
        remoteFor,
        fetch: sender(500).fetchFn
      })
    )
    expect(refused.message).equals('Fixture sign-in returned 500')
    expect(ran).deep.equals([])
  })

  it('needs an isolated stack at version 4, and a plain mailbox and log path', async function () {
    const { remoteFor } = machines([])
    const { fetchFn, sent } = sender(202)
    const deps = { remoteFor, fetch: fetchFn }
    expect(
      (await failure(scoringFixtureLink(context(null), EMAIL, 'ios', deps)))
        .message
    ).equals('Fixture sign-in needs an isolated stack')
    expect(
      (
        await failure(
          scoringFixtureLink(
            context({ ...HANDLE, version: 3 }),
            EMAIL,
            'ios',
            deps
          )
        )
      ).message
    ).contains(
      'take it down and bring it up again through teamstation-devops: npm run e2e -- stack up'
    )
    expect(
      (await failure(scoringFixtureLink(context(), "a'b@x", 'ios', deps)))
        .message
    ).equals('Invalid fixture mailbox or log path')
    expect(
      (
        await failure(
          scoringFixtureLink(
            context({ ...HANDLE, serverLog: '/example/log; rm x' }),
            EMAIL,
            'ios',
            deps
          )
        )
      ).message
    ).equals('Invalid fixture mailbox or log path')
    expect(sent).deep.equals([])
  })
})
