import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { StackEntry } from './attach'
import {
  dropletStackHandle,
  faultControl,
  openStack,
  requireDropletHandle,
  withOpenStack
} from './dropletStack'
import type { MachineRemote } from './machine'
import { BlockedError, HarnessError } from './result'

/** Node's fetch failing as undici does: "fetch failed", the real error its cause. */
function fetchFailed(code: string, message: string): TypeError {
  return new TypeError('fetch failed', {
    cause: Object.assign(new Error(message), { code })
  })
}

const HANDLE = {
  version: 4,
  id: 'e2e-stack-20261116-120000',
  name: 'e2e-04',
  origin: 'https://e2e-04.example.test',
  api: 'https://e2e-04.example.test/api/v1',
  machine: 'tm-abcdefgh23',
  serverLog: '/srv/e2e/log/api.log',
  hlsRoot: '/srv/e2e/media/work/videos',
  databaseUrl: 'postgres://e2e_role:pw@127.0.0.1:5432/teamstation',
  faults: { url: 'https://e2e-04.example.test/__e2e', token: 'tok' }
}

/** A fault server that answers `status`, recording each call. */
function faultServer(status = 200): {
  fetchFn: typeof fetch
  calls: Array<{ url: string; method: string; auth: string; body?: string }>
} {
  const calls: Array<{
    url: string
    method: string
    auth: string
    body?: string
  }> = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>
    calls.push({
      url,
      method: init.method ?? 'GET',
      auth: headers.authorization,
      ...(typeof init.body === 'string' ? { body: init.body } : {})
    })
    const body = url.includes('/errors')
      ? {
          errors: [{ at: 5, method: 'GET', path: '/api/v1/teams', status: 500 }]
        }
      : url.endsWith('/jev')
        ? { passThrough: false, rule: {}, queries: {}, requests: [] }
        : { fault: null }
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch
  return { fetchFn, calls }
}

describe('a droplet stack', function () {
  it('sets its fault and reads its 5xx through the fault server, with the token', async function () {
    const { fetchFn, calls } = faultServer()
    const control = faultControl(HANDLE.faults, fetchFn)
    await control.setFault('api-500')
    expect(await control.serverErrors(3)).deep.equals([
      { at: 5, method: 'GET', path: '/api/v1/teams', status: 500 }
    ])
    expect(calls).deep.equals([
      {
        url: 'https://e2e-04.example.test/__e2e/fault',
        method: 'PUT',
        auth: 'Bearer tok',
        body: '{"fault":"api-500"}'
      },
      {
        url: 'https://e2e-04.example.test/__e2e/errors?since=3',
        method: 'GET',
        auth: 'Bearer tok'
      }
    ])
  })

  it('reads and scripts the Jev stand-in through the fault server', async function () {
    const { fetchFn, calls } = faultServer()
    const stack = dropletStackHandle(
      { id: HANDLE.id, origin: HANDLE.origin, handle: HANDLE },
      { fetchFn }
    )
    expect((await stack.jev?.read())?.requests).deep.equals([])
    await stack.jev?.set({ passThrough: true })
    expect(calls.map(call => [call.method, call.url, call.body])).deep.equals([
      ['GET', 'https://e2e-04.example.test/__e2e/jev', undefined],
      ['PUT', 'https://e2e-04.example.test/__e2e/jev', '{"passThrough":true}']
    ])
    const bare = dropletStackHandle(
      {
        id: HANDLE.id,
        origin: HANDLE.origin,
        handle: { ...HANDLE, faults: undefined }
      },
      { fetchFn }
    )
    expect(bare.jev).equals(undefined)
  })

  it('calls any route of the fault server, with the token', async function () {
    const { fetchFn, calls } = faultServer()
    const control = faultControl(HANDLE.faults, fetchFn)
    expect(
      await control.call('PUT', 'speech', { heard: 'Ball one.' })
    ).deep.equals({
      fault: null
    })
    expect(calls).deep.equals([
      {
        url: 'https://e2e-04.example.test/__e2e/speech',
        method: 'PUT',
        auth: 'Bearer tok',
        body: '{"heard":"Ball one."}'
      }
    ])
  })

  it('calls a refusal from the fault server a harness error', async function () {
    const control = faultControl(HANDLE.faults, faultServer(401).fetchFn)
    let failure: unknown
    await control.setFault(null).catch((error: unknown) => {
      failure = error
    })
    expect(failure).instanceOf(HarnessError)
    expect(String(failure)).includes('PUT fault with 401')
  })

  it('names the cause of a fault server request that got no answer', async function () {
    const control = faultControl(HANDLE.faults, async () => {
      throw fetchFailed('ENOTFOUND', 'getaddrinfo ENOTFOUND e2e-04')
    })
    let failure: unknown
    await control.setFault(null).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).equals(
      'TypeError: fetch failed (getaddrinfo ENOTFOUND e2e-04)'
    )
  })

  it('gives a scenario the fault control and server errors a handle names', async function () {
    const { fetchFn } = faultServer()
    const stack = dropletStackHandle(
      {
        id: HANDLE.id,
        origin: HANDLE.origin,
        handle: HANDLE,
        baselineManifest: '/stacks/x.baseline'
      },
      { fetchFn }
    )
    expect(stack.baselineManifest).equals('/stacks/x.baseline')
    expect(await stack.serverErrors(0)).length(1)
    await stack.setFault?.(null)
    expect(() =>
      dropletStackHandle({ id: 'x', origin: 'https://x.test' })
    ).to.throw('has no handle')
    expect(requireDropletHandle(HANDLE).name).equals('e2e-04')
  })
})

/** A machine whose forwards answer `port` and record their opens and closes. */
function fakeMachines(
  port = 40123,
  ended: () => string | undefined = () => undefined,
  dropped?: () => string | undefined
): {
  remoteFor: (machine: string) => MachineRemote
  calls: string[]
} {
  const calls: string[] = []
  const remoteFor = (machine: string): MachineRemote =>
    ({
      machine,
      forward: async (remotePort: number) => {
        calls.push(`forward ${machine} ${remotePort}`)
        return {
          port,
          ended,
          ...(dropped == null ? {} : { dropped }),
          close: async () => {
            calls.push(`close ${machine}`)
          }
        }
      }
    }) as unknown as MachineRemote
  return { remoteFor, calls }
}

const ENTRY: StackEntry = {
  id: HANDLE.id,
  origin: HANDLE.origin,
  handle: HANDLE
}

describe('a droplet stack handle at version 4', function () {
  it('names a Mason test machine', function () {
    expect(requireDropletHandle(HANDLE).machine).equals('tm-abcdefgh23')
  })

  it('refuses an older handle, one with no machine, and one naming something else', function () {
    const refusal = (handle: Record<string, unknown>): string => {
      try {
        requireDropletHandle({ ...HANDLE, ...handle })
      } catch (error) {
        expect(error).instanceOf(HarnessError)
        return String(error)
      }
      throw new Error('not refused')
    }
    expect(refusal({ version: 3 })).includes(
      'has a version 3 handle: take it down and bring it up again through teamstation-devops: npm run e2e -- stack up'
    )
    expect(refusal({ machine: undefined })).includes(
      'its handle has no machine'
    )
    expect(refusal({ machine: 'observer@203.0.113.4' })).includes(
      'names observer@203.0.113.4, which is not a Mason test machine id'
    )
  })
})

describe('opening a stack', function () {
  it("forwards its machine's Postgres here, with the same role, password and database", async function () {
    const { remoteFor, calls } = fakeMachines()
    const opened = await openStack(ENTRY, { remoteFor })
    expect(opened.entry.handle?.databaseUrl).equals(
      'postgres://e2e_role:pw@127.0.0.1:40123/teamstation'
    )
    expect(opened.entry.handle?.machine).equals('tm-abcdefgh23')
    expect(ENTRY.handle?.databaseUrl).equals(HANDLE.databaseUrl)
    expect(calls).deep.equals(['forward tm-abcdefgh23 5432'])
    await opened.close()
    expect(calls).deep.equals([
      'forward tm-abcdefgh23 5432',
      'close tm-abcdefgh23'
    ])
  })

  it('forwards 5432 when the URL names no port', async function () {
    const { remoteFor, calls } = fakeMachines(40999)
    const opened = await openStack(
      {
        ...ENTRY,
        handle: {
          ...HANDLE,
          databaseUrl: 'postgres://e2e_role:pw@127.0.0.1/teamstation'
        }
      },
      { remoteFor }
    )
    expect(calls).deep.equals(['forward tm-abcdefgh23 5432'])
    expect(opened.entry.handle?.databaseUrl).equals(
      'postgres://e2e_role:pw@127.0.0.1:40999/teamstation'
    )
  })

  it('answers an entry with no machine as it is, and closes nothing', async function () {
    const { remoteFor, calls } = fakeMachines()
    const old = { ...ENTRY, handle: { ...HANDLE, machine: undefined } }
    const opened = await openStack(old, { remoteFor })
    expect(opened.entry).equals(old)
    await opened.close()
    const bare = { id: 'x', origin: 'https://x.test' }
    expect((await openStack(bare, { remoteFor })).entry).equals(bare)
    expect(calls).deep.equals([])
  })

  it('refuses a machine with no database URL', async function () {
    const { remoteFor, calls } = fakeMachines()
    let failure: unknown
    await openStack(
      { ...ENTRY, handle: { ...HANDLE, databaseUrl: undefined } },
      { remoteFor }
    ).catch((error: unknown) => {
      failure = error
    })
    expect(failure).instanceOf(HarnessError)
    expect(String(failure)).includes('names no databaseUrl')
    expect(calls).deep.equals([])
  })

  it('runs work with the forwarded entry and closes the forward once when it resolves', async function () {
    const { remoteFor, calls } = fakeMachines()
    const seen: string[] = []
    const answer = await withOpenStack(
      ENTRY,
      async opened => {
        seen.push(String(opened.handle?.databaseUrl))
        expect(calls).deep.equals(['forward tm-abcdefgh23 5432'])
        return 7
      },
      { remoteFor }
    )
    expect(answer).equals(7)
    expect(seen).deep.equals([
      'postgres://e2e_role:pw@127.0.0.1:40123/teamstation'
    ])
    expect(calls).deep.equals([
      'forward tm-abcdefgh23 5432',
      'close tm-abcdefgh23'
    ])
  })

  it('closes the forward once when the work throws, and passes the throw on', async function () {
    const { remoteFor, calls } = fakeMachines()
    let failure: unknown
    await withOpenStack(
      ENTRY,
      async () => {
        throw new Error('seed failed')
      },
      { remoteFor }
    ).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).equals('Error: seed failed')
    expect(calls).deep.equals([
      'forward tm-abcdefgh23 5432',
      'close tm-abcdefgh23'
    ])
  })

  it('names why the forward ended when the work fails after it has, the failure its cause', async function () {
    const forward: { why?: string } = {}
    const { remoteFor } = fakeMachines(40123, () => forward.why)
    const refused = new Error('connect ECONNREFUSED 127.0.0.1:40123')
    const failure = async (): Promise<unknown> =>
      await withOpenStack(
        ENTRY,
        async () => {
          throw refused
        },
        { remoteFor }
      ).then(
        () => {
          throw new Error('expected a failure')
        },
        (error: unknown) => error
      )
    // A forward that holds passes the failure on as it is.
    expect(await failure()).equals(refused)
    const opened = await openStack(ENTRY, { remoteFor })
    expect(opened.ended()).equals(undefined)
    forward.why =
      'mason ssh exited 1: machine gone; restarted 5 times, not again'
    const named = (await failure()) as Error
    expect(named).instanceOf(HarnessError)
    expect(named.message).equals(
      'forward to tm-abcdefgh23 ended: mason ssh exited 1: machine gone; restarted 5 times, not again'
    )
    expect(named.cause).equals(refused)
    expect(opened.ended()).equals(named.message)
    // With no machine there is no forward: the failure is the work's own.
    const bare = await openStack({ id: 'x', origin: 'https://x.test' })
    expect(bare.explain(refused)).equals(refused)
    expect(bare.ended()).equals(undefined)
  })

  it('fails work that answered after its forward ended for good, naming why, and still closes the forward', async function () {
    const forward: { why?: string } = {}
    const { remoteFor, calls } = fakeMachines(40123, () => forward.why)
    // A scenario run catches the refusal itself, and answers it as its own failure.
    const outcome = {
      status: 'failed',
      error: 'connect ECONNREFUSED 127.0.0.1:40123'
    }
    let failure: unknown
    await withOpenStack(
      ENTRY,
      async () => {
        forward.why =
          'mason ssh exited 1: machine gone; restarted 5 times, not again'
        return outcome
      },
      { remoteFor }
    ).catch((error: unknown) => {
      failure = error
    })
    expect(failure).instanceOf(HarnessError)
    expect((failure as Error).message).equals(
      'forward to tm-abcdefgh23 ended: mason ssh exited 1: machine gone; restarted 5 times, not again'
    )
    expect((failure as Error).cause).equals(undefined)
    expect(calls).deep.equals([
      'forward tm-abcdefgh23 5432',
      'close tm-abcdefgh23'
    ])
    // A forward that holds through the work answers what the work answered.
    forward.why = undefined
    expect(
      await withOpenStack(ENTRY, async () => outcome, { remoteFor })
    ).equals(outcome)
  })

  it('keeps an answer its keep takes, though the forward ended: a pass no refusal produced', async function () {
    const forward: { why?: string } = {}
    const { remoteFor, calls } = fakeMachines(40123, () => forward.why)
    const keep = (result: { status: string }): boolean =>
      result.status === 'passed'
    const work = (status: string) => async () => {
      forward.why =
        'mason ssh exited 1: machine gone; restarted 5 times, not again'
      return { status }
    }
    expect(
      await withOpenStack(ENTRY, work('passed'), { remoteFor, keep })
    ).deep.equals({ status: 'passed' })
    expect(calls).deep.equals([
      'forward tm-abcdefgh23 5432',
      'close tm-abcdefgh23'
    ])
    // One it does not take is still the forward's failure.
    forward.why = undefined
    let failure: unknown
    await withOpenStack(ENTRY, work('failed'), { remoteFor, keep }).catch(
      (error: unknown) => {
        failure = error
      }
    )
    expect(failure).instanceOf(HarnessError)
    expect((failure as Error).message).equals(
      'forward to tm-abcdefgh23 ended: mason ssh exited 1: machine gone; restarted 5 times, not again'
    )
  })

  it("fails work whose forward dropped and came back while it ran, as the harness: a refusal in the blip is the forward's", async function () {
    const forward: { dropped?: string } = {}
    const { remoteFor, calls } = fakeMachines(
      40123,
      () => undefined,
      () => forward.dropped
    )
    // The relay blipped once during the work; a restart answered, so the forward never ended.
    const work = (status: string) => async () => {
      forward.dropped = 'mason ssh exited 255'
      return { status }
    }
    const keep = (result: { status: string }): boolean =>
      result.status === 'passed'
    let failure: unknown
    await withOpenStack(ENTRY, work('failed'), { remoteFor, keep }).catch(
      (error: unknown) => {
        failure = error
      }
    )
    expect(failure).instanceOf(HarnessError)
    expect((failure as Error).message).equals(
      'forward to tm-abcdefgh23 dropped and restarted: mason ssh exited 255'
    )
    // A pass stands: no refusal produced it.
    expect(
      await withOpenStack(ENTRY, work('passed'), { remoteFor, keep })
    ).deep.equals({ status: 'passed' })
    expect(calls).has.length(4)
    // A failure the work throws after the blip is named the forward's, the throw its cause.
    const refused = new Error('connect ECONNREFUSED 127.0.0.1:40123')
    const opened = await openStack(ENTRY, { remoteFor })
    expect(opened.dropped()).equals(
      'forward to tm-abcdefgh23 dropped and restarted: mason ssh exited 255'
    )
    const named = opened.explain(refused) as Error
    expect(named).instanceOf(HarnessError)
    expect(named.cause).equals(refused)
    // A Blocked thrown after the blip names a gap no forward causes: it stays as it was.
    const gap = new BlockedError(
      'mason-gap:memory-profiling: no device samples memory'
    )
    expect(opened.explain(gap)).equals(gap)
    // The work is handed the forward's dropped, to check before it records a catch.
    forward.dropped = undefined
    const seen = await withOpenStack(
      ENTRY,
      async (_entry, handed) => {
        forward.dropped = 'mason ssh exited 255'
        return { status: 'passed', dropped: handed.dropped() }
      },
      { remoteFor, keep }
    )
    expect(seen.dropped).equals(
      'forward to tm-abcdefgh23 dropped and restarted: mason ssh exited 255'
    )
    // An ended forward answers ended's why for dropped too; one with no machine never drops.
    const gone = fakeMachines(
      40123,
      () => 'relay gone; restarted 5 times, not again'
    )
    expect(
      (await openStack(ENTRY, { remoteFor: gone.remoteFor })).dropped()
    ).equals(
      'forward to tm-abcdefgh23 ended: relay gone; restarted 5 times, not again'
    )
    expect(
      (await openStack({ id: 'x', origin: 'https://x.test' })).dropped()
    ).equals(undefined)
  })
})
