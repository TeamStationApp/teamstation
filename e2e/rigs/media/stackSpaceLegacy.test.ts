import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { MachineRemote } from '../../core/machine'
import { BlockedError, HarnessError } from '../../core/result'
import type { E2eContext } from '../../core/spec'
import type { StreamingHandle } from '../../core/streamingStack'
import { onStack, STACK_APP, stackHandle, stackSpace } from './stackSpaceLegacy'

const HANDLE: StreamingHandle = {
  version: 4,
  id: 'streamtest-1',
  origin: 'https://streamtest.example.test',
  api: 'https://streamtest.example.test/api/v1',
  machine: 'tm-abcdefgh23',
  serverLog: '/example/log/api.log',
  hlsRoot: '/example/media/videos',
  databaseUrl: 'postgres://e2e_role:pw@127.0.0.1:5432/teamstation'
}

/** A machine whose `run` answers `answer`, recording each machine, command and options. */
function machines(answer: (command: string) => string): {
  remoteFor: (machine: string) => MachineRemote
  ran: Array<[string, string, unknown]>
} {
  const ran: Array<[string, string, unknown]> = []
  const remoteFor = (machine: string): MachineRemote =>
    ({
      machine,
      run: async (command: string, options: unknown) => {
        ran.push([machine, command, options])
        return answer(command)
      }
    }) as unknown as MachineRemote
  return { remoteFor, ran }
}

async function failure(promise: Promise<unknown>): Promise<Error> {
  return await promise.then(
    () => {
      throw new Error('expected a failure')
    },
    (error: unknown) => error as Error
  )
}

describe("the legacy stack's Space", function () {
  it('runs a command on the machine through mason, with its timeout', async function () {
    const { remoteFor, ran } = machines(() => 'root\n')
    expect(await onStack(HANDLE, 'id -un', { remoteFor })).equals('root\n')
    expect(
      await onStack(HANDLE, 'du -s /example', { remoteFor, timeoutMs: 5000 })
    ).equals('root\n')
    expect(ran).deep.equals([
      ['tm-abcdefgh23', 'id -un', { timeoutMs: 600_000 }],
      ['tm-abcdefgh23', 'du -s /example', { timeoutMs: 5000 }]
    ])
  })

  it('passes a failed command on', async function () {
    const { remoteFor } = machines(() => {
      throw new HarnessError('false on tm-abcdefgh23 exited 1')
    })
    expect(await failure(onStack(HANDLE, 'false', { remoteFor }))).instanceOf(
      HarnessError
    )
  })

  it('reads the Space from the server config the machine holds', async function () {
    const space = {
      bucket: 'stream-b',
      region: 'nyc3',
      endpoint: 'https://nyc3.example.test',
      key: 'k',
      secret: 's'
    }
    const { remoteFor, ran } = machines(() =>
      JSON.stringify({ sessionSecret: 'x', space })
    )
    expect(await stackSpace(HANDLE, { remoteFor })).deep.equals(space)
    expect(ran).deep.equals([
      [
        'tm-abcdefgh23',
        `cat ${STACK_APP}/serverConfig.json`,
        { timeoutMs: 600_000 }
      ]
    ])
  })

  it('is blocked when the stack has no Space', async function () {
    for (const config of [{}, { space: { bucket: '' } }]) {
      const { remoteFor } = machines(() => JSON.stringify(config))
      const error = await failure(stackSpace(HANDLE, { remoteFor }))
      expect(error).instanceOf(BlockedError)
      expect(error.message).equals('the stack has no Space configured')
    }
  })

  it('needs an attached stack that names its machine', function () {
    const ctx = (attached: unknown): E2eContext =>
      ({ stack: { attached } }) as unknown as E2eContext
    expect(stackHandle(ctx(HANDLE))).equals(HANDLE)
    expect(() => stackHandle(ctx(undefined))).throws(BlockedError)
    const { machine, ...rest } = HANDLE
    expect(machine).equals('tm-abcdefgh23')
    expect(() =>
      stackHandle(ctx({ ...rest, ssh: 'stack@203.0.113.7' }))
    ).throws(HarnessError, 'its handle has no machine')
  })
})
