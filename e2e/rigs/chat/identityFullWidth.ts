/**
 * The full-width identity row (`device-identity`'s I2) on the conversation
 * fixture: the `identity-full-width` world's viewer and legacy peer laid
 * over the `conversation` world's fixture, and the seam that sends I2's
 * actors to that world. Pure: the conversation run seeds, enrolls and posts.
 */
import { join } from 'node:path'

import { asUserId, gumboOfUserId } from '../../../src/common/userId'
import type { IdentityFullWidthManifest } from '../../../src/server/dev/fixtures/identityFullWidthData'
import type { Chat2Fixture, Chat2Message } from '../../fixtures/chat2Fixture'

/** The conversation world, whose key files keep the base's paths. */
const CONVERSATION_WORLD = 'conversation'

/** I2's fixture keys, each to the `identity-full-width` account it is. */
export const I2_ACTORS: Readonly<Record<string, string>> = {
  viewer: 'fullWidth',
  legacyPeer: 'legacyPeer'
}

/** The world account `key` is under `method`: one of I2's, else undefined. */
export function i2Actor(method: string, key: string): string | undefined {
  return method === 'I2' && Object.hasOwn(I2_ACTORS, key)
    ? I2_ACTORS[key]
    : undefined
}

/**
 * Where `name`'s chat keys are kept: the conversation world's directly in
 * `keysDir`, as they always were, and any other world's in a directory of
 * its own, so no two worlds' people share a file.
 */
export function chatKeyFile(
  keysDir: string,
  world: string,
  name: string
): string {
  return world === CONVERSATION_WORLD
    ? join(keysDir, name + '.json')
    : join(keysDir, world, name + '.json')
}

/** A protocol provider's files: its chat keys and its API session. */
export interface I2Provider {
  keyFile: string
  sessionFile: string
}

export interface I2Parts {
  viewer: I2Provider
  peer: I2Provider
  /** The legacy peer's message in the world's group. */
  target: Chat2Message
  /** The group's members as the viewer's chat lists them. */
  members: NonNullable<Chat2Fixture['members']>
  /** The world's group as the viewer lists it. */
  group: Chat2Fixture['conversations']['group']
}

/**
 * `base` with I2's people: `viewer` is the world's full-width account and
 * `legacyPeer` its legacy one, each with its provider; `scenarioPeers.I2`
 * is the peer; the group, target and members are the world's; the files
 * are the base's. It refuses a target the peer did not write, and a world
 * whose viewer has a scoring id or whose peer has none.
 */
export function i2Fixture(
  base: Chat2Fixture,
  manifest: IdentityFullWidthManifest,
  parts: I2Parts
): Chat2Fixture {
  const viewer = manifest.accounts[I2_ACTORS.viewer]
  const peer = manifest.accounts[I2_ACTORS.legacyPeer]
  if (viewer == null || peer == null)
    throw new Error(
      'The identity world must have a full-width and a legacy account'
    )
  if (gumboOfUserId(viewer.userId) != null)
    throw new Error('The I2 viewer must have no scoring id')
  if (gumboOfUserId(peer.userId) == null)
    throw new Error('The I2 peer must be a scoring id’s account')
  if (parts.target.authorId !== peer.userId)
    throw new Error('The I2 target must be the legacy peer’s message')
  const actor = (
    account: typeof viewer,
    provider: I2Provider
  ): Chat2Fixture['actors'][string] => ({
    userId: asUserId(account.userId),
    email: account.email,
    password: account.password,
    accountLabel: 'Account, ' + account.displayName,
    provider
  })
  return {
    ...base,
    actors: {
      ...base.actors,
      viewer: actor(viewer, parts.viewer),
      legacyPeer: actor(peer, parts.peer)
    },
    scenarioPeers: { ...base.scenarioPeers, I2: 'legacyPeer' },
    identityCompatibility: {
      legacy: {},
      fullWidthActors: ['viewer'],
      i2Target: manifest.identity.i2Target
    },
    conversations: { ...base.conversations, group: parts.group },
    messages: { ...base.messages, target: parts.target },
    members: parts.members
  }
}
