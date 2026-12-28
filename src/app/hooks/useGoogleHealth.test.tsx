import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { GoogleSignInHealth, TeamStationClient } from '../../common/api'
import { mount, settle, text, unmount } from '../../test/gameFormDom'
import { useGoogleHealth } from './useGoogleHealth'

const ON: GoogleSignInHealth = {
  web: true,
  ios: false,
  android: false,
  androidClientId: undefined
}

type Answer = () => Promise<{ googleSignIn?: GoogleSignInHealth }>

/** A client whose health answers each ask from the list in turn. */
function clientOf(...answers: Answer[]): {
  client: TeamStationClient
  asked: () => number
} {
  let asked = 0
  return {
    client: {
      health: async () => await answers[Math.min(asked++, answers.length - 1)]()
    } as unknown as TeamStationClient,
    asked: () => asked
  }
}

/** What each draw read. */
let reads: Array<GoogleSignInHealth | undefined> = []

function Probe({ client }: { client: TeamStationClient }): React.ReactElement {
  const health = useGoogleHealth(client)
  reads.push(health)
  return <>{health?.web === true ? 'on' : 'off'}</>
}

const back = async (): Promise<void> => {
  await act(async () => {
    window.dispatchEvent(new window.Event('online'))
  })
  await settle(0)
}

describe('where a server offers Google sign-in', function () {
  afterEach(async function () {
    await unmount()
    reads = []
  })

  it('is nothing until the server answers, then its answer', async function () {
    const { client } = clientOf(async () => ({ googleSignIn: ON }))
    await mount(<Probe client={client} />)
    expect(reads[0]).equals(undefined)
    expect(reads.at(-1)).equals(ON)
    expect(text()).equals('on')
  })

  it('opens with the last answer when it is drawn again, and asks again', async function () {
    const { client, asked } = clientOf(
      async () => ({ googleSignIn: ON }),
      async () => ({})
    )
    await mount(<Probe client={client} />)
    await unmount()
    reads = []
    await mount(<Probe client={client} />)
    expect(reads[0]).equals(ON)
    // Switched off since, or an older server.
    expect(asked()).equals(2)
    expect(text()).equals('off')
  })

  it('asks again once the network is back, and not on its own', async function () {
    const { client, asked } = clientOf(
      async () => {
        throw new Error('offline')
      },
      async () => ({ googleSignIn: ON })
    )
    await mount(<Probe client={client} />)
    expect(asked()).equals(1)
    expect(text()).equals('off')
    await back()
    expect(asked()).equals(2)
    expect(text()).equals('on')
    await back()
    expect(asked()).equals(2)
  })

  it('stops waiting when its screen has gone', async function () {
    const { client, asked } = clientOf(async () => {
      throw new Error('offline')
    })
    await mount(<Probe client={client} />)
    await unmount()
    await back()
    expect(asked()).equals(1)
  })

  it('takes an answer, or a failure, that comes after its screen has gone', async function () {
    let answer: (body: { googleSignIn: GoogleSignInHealth }) => void = () =>
      undefined
    let fail: (error: Error) => void = () => undefined
    const held = clientOf(
      async () =>
        await new Promise(resolve => {
          answer = resolve
        })
    )
    await mount(<Probe client={held.client} />)
    await unmount()
    answer({ googleSignIn: ON })
    await settle(0)
    reads = []
    await mount(<Probe client={held.client} />)
    expect(reads[0]).equals(ON)
    await unmount()

    const failing = clientOf(
      async () =>
        await new Promise((_resolve, reject) => {
          fail = reject
        })
    )
    await mount(<Probe client={failing.client} />)
    await unmount()
    fail(new Error('offline'))
    await settle(0)
    await back()
    expect(failing.asked()).equals(1)
  })
})
