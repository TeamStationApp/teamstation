import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import type { TeamStationClient } from '../../common/api'
import { find, mount, press, text, unmount } from '../../test/gameFormDom'
import {
  NO_SECURE_SOURCE_MESSAGE,
  refusingSource,
  uuidAfter,
  withSecureSource
} from '../../test/secureSource'
import { lstrings } from '../locales/strings'
import { StreamEmptyState } from './StreamEmptyState'

type Invite = TeamStationClient['inviteRelationship']
type Access = React.ComponentProps<typeof StreamEmptyState>['access']

const access = (patch: Partial<Access> = {}): Access => ({
  teamId: 'tem_owls',
  canFilm: false,
  canRequest: true,
  requested: false,
  ...patch
})

describe('asking to film a game with no videos', function () {
  afterEach(unmount)

  const asking = async (
    answers: Array<{ id: string; status: string } | Error>
  ): Promise<{ keys: string[]; requested: () => number }> => {
    const keys: string[] = []
    let requested = 0
    const inviteRelationship: Invite = async body => {
      expect(body).includes({ kind: 'videographer', teamId: 'tem_owls' })
      keys.push(body.idempotencyKey)
      const answer = answers.shift()!
      if (answer instanceof Error) throw answer
      return answer
    }
    await mount(
      <StreamEmptyState
        client={{ inviteRelationship } as unknown as TeamStationClient}
        access={access()}
        onRecord={() => undefined}
        onRequested={() => {
          requested++
        }}
      />
    )
    return { keys, requested: () => requested }
  }

  it('says why without a secure source, then sends the ask under one key until it is answered', async function () {
    const { keys, requested } = await asking([
      new Error('No answer'),
      { id: 'request_1', status: 'pending' },
      { id: 'request_2', status: 'pending' }
    ])
    await withSecureSource(refusingSource, async () => {
      await press(lstrings.stream_request_access)
    })
    expect(text()).includes(NO_SECURE_SOURCE_MESSAGE)
    expect(keys).deep.equals([])
    await press(lstrings.stream_request_access)
    expect(text()).includes('No answer')
    expect(text()).not.includes(NO_SECURE_SOURCE_MESSAGE)
    await press(lstrings.stream_request_access)
    expect(requested()).equals(1)
    expect(text()).not.includes('No answer')
    expect(keys[0]).match(uuidAfter('videographer-'))
    expect(keys[1]).equals(keys[0])
    // The ask is over: the next is a new one.
    await press(lstrings.stream_request_access)
    expect(keys[2]).match(uuidAfter('videographer-'))
    expect(keys[2]).not.equals(keys[0])
  })

  it('asks once more under a new key when the old one answers a request already decided', async function () {
    const { keys, requested } = await asking([
      { id: 'request_1', status: 'declined' },
      { id: 'request_2', status: 'pending' }
    ])
    await press(lstrings.stream_request_access)
    expect(keys).length(2)
    expect(keys[1]).not.equals(keys[0])
    expect(requested()).equals(1)
  })

  it('offers Record Video to somebody who can film, and no request once one is sent', async function () {
    let recorded = 0
    const show = async (shown: Access): Promise<void> => {
      await mount(
        <StreamEmptyState
          client={{} as unknown as TeamStationClient}
          access={shown}
          onRecord={() => {
            recorded++
          }}
          onRequested={() => undefined}
        />
      )
    }
    await show(access({ canFilm: true }))
    await press(lstrings.stream_record_video)
    expect(recorded).equals(1)
    await unmount()
    await show(access({ requested: true }))
    expect(text()).includes(lstrings.stream_request_sent)
    expect(
      find(lstrings.stream_request_sent)?.getAttribute('aria-disabled')
    ).equals('true')
    await unmount()
    await show(null)
    expect(text()).includes(lstrings.stream_empty_title)
    expect(find(lstrings.stream_request_access)).equals(undefined)
  })
})
