import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asUserId,
  userIdOfGumbo,
  userIdOfValue
} from '../../../src/common/userId'
import type { FixtureAccount } from '../../../src/server/dev/fixtures/accounts'
import { identityManifest } from '../../../src/server/dev/fixtures/identityFullWidthData'
import {
  asIdentityCompatibility,
  type Chat2Fixture,
  type Chat2Message
} from '../../fixtures/chat2Fixture'
import {
  chatKeyFile,
  i2Actor,
  i2Fixture,
  type I2Parts
} from './identityFullWidth'

const FULL_WIDTH = userIdOfValue(1n << 100n)
const LEGACY = userIdOfGumbo(4_815_162_342)
const BASE_VIEWER = userIdOfValue(1n << 90n)

function account(
  role: string,
  userId: string,
  displayName: string
): FixtureAccount {
  return {
    role,
    email: `testmailbox+${role}@example.test`,
    password: `pw-${role}`,
    userId,
    displayName
  }
}

const manifest = identityManifest({
  nonce: 'n0',
  accounts: {
    fullWidth: account('fullWidth', FULL_WIDTH, 'Hideo Nomo'),
    legacyPeer: account('legacyPeer', LEGACY, 'Harmon Killebrew')
  },
  group: 'chat_grebes'
})

const baseMessage = (id: string): Chat2Message => ({
  id,
  seq: 1,
  body: id,
  authorId: asUserId(BASE_VIEWER)
})

/** The conversation world's fixture, as much of it as the overlay reads. */
const base = {
  actors: {
    viewer: {
      userId: asUserId(BASE_VIEWER),
      email: 'testmailbox+viewer@example.test',
      password: 'pw-viewer',
      accountLabel: 'Account, Nora Whitfield',
      provider: undefined
    }
  },
  peer: 'peer',
  scenarioPeers: { E3: 'peer' },
  conversations: {
    group: { id: 'chat_herons', title: 'Harbor Herons' },
    dm: { id: 'chat_dm', title: 'Elliot Marsh' }
  },
  messages: { target: baseMessage('target'), long: baseMessage('long') },
  members: [],
  files: {
    synthetic: true,
    photo: '/run/synthetic-practice-tiles.png',
    label: 'Synthetic practice tiles.png',
    sha256: 'ab'
  }
} as unknown as Chat2Fixture

const target: Chat2Message = {
  id: 'msg_target',
  seq: 4,
  body: 'Grebes batting order is up.',
  authorId: asUserId(LEGACY)
}

const parts: I2Parts = {
  viewer: { keyFile: '/k/v.json', sessionFile: '/k/v.session.json' },
  peer: { keyFile: '/k/p.json', sessionFile: '/k/p.session.json' },
  target,
  members: [
    {
      userId: asUserId(LEGACY),
      name: 'Harmon K',
      role: 'Owner',
      search: 'Harmon K'
    }
  ],
  group: {
    id: 'chat_grebes',
    title: 'Granite Grebes',
    identityLabel: 'Granite Grebes'
  }
}

describe('the full-width identity overlay', function () {
  it('makes the world’s accounts the viewer and the I2 peer, each with its provider', function () {
    const f = i2Fixture(base, manifest, parts)
    expect(f.actors.viewer).deep.equals({
      userId: FULL_WIDTH,
      email: 'testmailbox+fullWidth@example.test',
      password: 'pw-fullWidth',
      accountLabel: 'Account, Hideo Nomo',
      provider: parts.viewer
    })
    expect(f.actors.legacyPeer).deep.equals({
      userId: LEGACY,
      email: 'testmailbox+legacyPeer@example.test',
      password: 'pw-legacyPeer',
      accountLabel: 'Account, Harmon Killebrew',
      provider: parts.peer
    })
    expect(f.scenarioPeers).deep.equals({ E3: 'peer', I2: 'legacyPeer' })
    // The base is not changed.
    expect(base.actors.viewer.userId).equals(BASE_VIEWER)
    expect(base.scenarioPeers).deep.equals({ E3: 'peer' })
  })

  it('gives I2 an identity descriptor that holds the viewer and passes its cleaner', function () {
    const f = i2Fixture(base, manifest, parts)
    const descriptor = asIdentityCompatibility(f.identityCompatibility)
    expect(descriptor).deep.equals({
      legacy: {},
      fullWidthActors: ['viewer'],
      i2Target: 'new-empty'
    })
    expect(descriptor.fullWidthActors).includes('viewer')
  })

  it('takes the world’s group, target and members, and keeps the base’s files', function () {
    const f = i2Fixture(base, manifest, parts)
    expect(f.conversations.group).deep.equals(parts.group)
    expect(f.conversations.dm).deep.equals(base.conversations.dm)
    expect(f.messages.target).deep.equals(target)
    expect(f.messages.long).deep.equals(base.messages.long)
    expect(f.members).deep.equals(parts.members)
    expect(f.files).equals(base.files)
  })

  it('refuses a target another person wrote', function () {
    expect(() =>
      i2Fixture(base, manifest, {
        ...parts,
        target: { ...target, authorId: asUserId(FULL_WIDTH) }
      })
    ).throws('The I2 target must be the legacy peer’s message')
  })

  it('refuses a world whose viewer has a scoring id, or whose peer has none', function () {
    const gumboViewer = {
      ...manifest,
      accounts: {
        ...manifest.accounts,
        fullWidth: account('fullWidth', userIdOfGumbo(7), 'Hideo Nomo')
      }
    }
    expect(() => i2Fixture(base, gumboViewer, parts)).throws(
      'The I2 viewer must have no scoring id'
    )
    const widePeer = {
      ...manifest,
      accounts: {
        ...manifest.accounts,
        legacyPeer: account('legacyPeer', FULL_WIDTH, 'Harmon Killebrew')
      }
    }
    expect(() => i2Fixture(base, widePeer, parts)).throws(
      'The I2 peer must be a scoring id’s account'
    )
    const { legacyPeer: _peer, ...onlyViewer } = manifest.accounts
    expect(() =>
      i2Fixture(base, { ...manifest, accounts: onlyViewer }, parts)
    ).throws('The identity world must have a full-width and a legacy account')
  })
})

describe('the I2 actor seam', function () {
  it('sends I2’s viewer and legacy peer to the world’s accounts', function () {
    expect(i2Actor('I2', 'viewer')).equals('fullWidth')
    expect(i2Actor('I2', 'legacyPeer')).equals('legacyPeer')
  })

  it('leaves every other key, and every key of another method, to the conversation world', function () {
    for (const key of ['peer', 'Ec', 'viewerAgain', 'constructor'])
      expect(i2Actor('I2', key), key).equals(undefined)
    for (const method of ['I1', 'I3', 'E1'])
      for (const key of ['viewer', 'legacyPeer'])
        expect(i2Actor(method, key), `${method} ${key}`).equals(undefined)
  })

  it('keeps the conversation world’s key files where they were, and another world’s apart', function () {
    const conversation = chatKeyFile('/run/chat-keys', 'conversation', 'viewer')
    const fullWidth = chatKeyFile(
      '/run/chat-keys',
      'identity-full-width',
      'fullWidth'
    )
    expect(conversation).equals('/run/chat-keys/viewer.json')
    expect(fullWidth).equals(
      '/run/chat-keys/identity-full-width/fullWidth.json'
    )
    expect(conversation).not.equals(fullWidth)
  })
})
