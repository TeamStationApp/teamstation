import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { TeamStationClient } from '../../common/api'
import type { SearchSocket } from '../../common/searchSocket'
import { FakeCandidateClient } from '../../test/fakeCandidateClient'
import { FakeSearchServer } from '../../test/fakeSearchSocket'
import {
  type SearchSocketFactory,
  SearchSocketFactoryContext,
  useSearchSocket
} from './searchSocketFactory'
import { useRosterCandidates } from './useRosterCandidates'

let root: Root | undefined
/** What the hook answered on its last render. */
let socket: SearchSocket | null | undefined

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  socket = undefined
})

function Probe({ client }: { client: TeamStationClient }): null {
  socket = useSearchSocket(client)
  return null
}

function Candidates({ client }: { client: TeamStationClient }): null {
  useRosterCandidates({ client, teamId: 'tem_falcons', query: '' })
  return null
}

async function render(
  factory: SearchSocketFactory | undefined,
  element: React.ReactElement
): Promise<void> {
  root ??= createRoot(document.createElement('div'))
  await act(async () => {
    root!.render(
      <SearchSocketFactoryContext.Provider value={factory}>
        {element}
      </SearchSocketFactoryContext.Provider>
    )
  })
}

describe('the shared search socket', function () {
  it('is none where the app provides no factory', async () => {
    const fake = new FakeCandidateClient()
    await render(undefined, <Probe client={fake.client} />)
    expect(socket).equals(null)
  })

  it('is none where a socket cannot be made, so a screen asks over HTTP', async () => {
    let tried = 0
    const fake = new FakeCandidateClient()
    await render(
      () => {
        tried++
        throw new Error('This platform has no WebSocket')
      },
      <Probe client={fake.client} />
    )
    expect(tried).equals(1)
    expect(socket).equals(null)
  })

  it('makes one signed-in socket for the client’s server, and closes it when the screen goes', async () => {
    const server = new FakeSearchServer()
    const closed: SearchSocket[] = []
    const factory: SearchSocketFactory = options => {
      const made = server.factory(options)
      const close = made.close.bind(made)
      made.close = () => {
        closed.push(made)
        close()
      }
      return made
    }
    const fake = new FakeCandidateClient()
    fake.client.token = 'session-token'
    await render(factory, <Probe client={fake.client} />)
    expect(server.made).has.length(1)
    expect(server.made[0].url).equals('wss://api.example.test/api/v1/search')
    expect(server.made[0].token?.()).equals('session-token')
    expect(socket).not.equals(null)
    expect(socket).not.equals(undefined)
    const opened = socket
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    expect(closed).deep.equals([opened])
  })

  it('is the socket Add Existing Player searches its candidates over', async () => {
    const server = new FakeSearchServer()
    const fake = new FakeCandidateClient()
    await render(server.factory, <Candidates client={fake.client} />)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(server.made).has.length(1)
    // Over the socket, not over HTTP.
    expect(fake.asks).has.length(0)
  })
})

describe('a search socket a screen turns off', function () {
  function Off({ client }: { client: TeamStationClient }): null {
    socket = useSearchSocket(client, false)
    return null
  }

  it('is never made, so the server warms nothing for it', async () => {
    const server = new FakeSearchServer()
    const fake = new FakeCandidateClient()
    await render(server.factory, <Off client={fake.client} />)
    expect(server.made).has.length(0)
    expect(socket).equals(null)
  })
})
