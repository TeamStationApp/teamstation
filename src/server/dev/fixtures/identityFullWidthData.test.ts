import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  gumboOfUserId,
  userIdOfGumbo,
  userIdOfValue
} from '../../../common/userId'
import type { FixtureAccount } from './accounts'
import { I2_TARGET, identityManifest, WORLD } from './identityFullWidthData'

/** An account with `userId`, as `createAccount` answers one. */
function account(role: string, userId: string): FixtureAccount {
  return {
    role,
    email: `testmailbox+${role}@example.test`,
    password: 'generated',
    userId,
    displayName: role
  }
}

// A minted id is at or above 2^53; a migrated one is its scoring id's.
const FULL_WIDTH = userIdOfValue(1n << 100n)
const LEGACY = userIdOfGumbo(4_815_162_342)

describe('the identity-full-width world’s manifest', function () {
  it('runs I2 against a new browser profile at the wide layout', function () {
    expect(I2_TARGET).equals('new-empty')
  })

  it('names the full-width viewer, the legacy peer and the group', function () {
    const fullWidth = account('fullWidth', FULL_WIDTH)
    const legacyPeer = account('legacyPeer', LEGACY)
    const manifest = identityManifest({
      nonce: 'n0',
      accounts: { fullWidth, legacyPeer },
      group: 'chat_group'
    })
    expect(manifest).deep.equals({
      world: WORLD,
      nonce: 'n0',
      accounts: { fullWidth, legacyPeer },
      ids: { group: 'chat_group' },
      identity: {
        fullWidthActors: ['fullWidth'],
        legacyActors: ['legacyPeer'],
        i2Target: 'new-empty'
      }
    })
    expect(WORLD).equals('identity-full-width')
    expect(gumboOfUserId(manifest.accounts.fullWidth.userId)).equals(null)
    expect(gumboOfUserId(manifest.accounts.legacyPeer.userId)).equals(
      4_815_162_342
    )
  })

  it('refuses a viewer with a scoring id', function () {
    expect(() =>
      identityManifest({
        nonce: 'n0',
        accounts: {
          fullWidth: account('fullWidth', userIdOfGumbo(7)),
          legacyPeer: account('legacyPeer', LEGACY)
        },
        group: 'chat_group'
      })
    ).throws('The full-width viewer must have no scoring id')
  })

  it('refuses a peer whose id is full-width', function () {
    expect(() =>
      identityManifest({
        nonce: 'n0',
        accounts: {
          fullWidth: account('fullWidth', FULL_WIDTH),
          legacyPeer: account('legacyPeer', userIdOfValue(1n << 53n))
        },
        group: 'chat_group'
      })
    ).throws('The legacy peer must be a scoring id’s account')
  })
})
