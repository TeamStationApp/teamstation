import assert from 'node:assert/strict'

import { TeamStationClient } from '../../../../src/common/api'
import type {
  FixtureAccount,
  FixtureManifest
} from '../../../../src/server/dev/fixtures/accounts'
import { testPasswordKdf } from '../../../../src/test/passwordFixtures'
import { stackFetch } from '../../../rigs/chat/stackFetch'

/** A signed-in API client of `account` on the stack at `origin`. */
export async function clientOf(
  origin: string,
  account: FixtureAccount
): Promise<{ client: TeamStationClient; token: string }> {
  const client = new TeamStationClient({
    baseUrl: origin + '/api/v1',
    // A busy stack can answer later than the app's 10 s offline deadline.
    requestDeadlineMs: 60_000,
    fetch: stackFetch,
    passwordKdf: testPasswordKdf
  })
  const { token } = await client.signInWithPassword(
    account.email,
    account.password
  )
  return { client, token }
}

/** The world's account for `role`. */
export function accountOf(
  world: FixtureManifest,
  role: string
): FixtureAccount {
  const account = world.accounts[role]
  assert(account != null, `the ${world.world} world has no ${role}`)
  return account
}

/**
 * The scope chat of `kind` the person sees, once the reconciler has made
 * it: its id, its title as the entity's Chats section lists it, and the
 * entity's own name.
 */
export async function scopeChat(
  client: TeamStationClient,
  kind: string
): Promise<{ id: string; title: string; scopeName: string }> {
  const deadline = Date.now() + 30000
  for (;;) {
    const room = (await client.chatConversations()).find(
      row => row.kind === kind
    )
    if (room?.title != null && room.scopeName != null)
      return { id: room.id, title: room.title, scopeName: room.scopeName }
    assert(Date.now() < deadline, `no ${kind} chat reached its roster`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

/** `text` as a maestro-d regex that matches it exactly. */
export const exact = (text: string): string =>
  '^' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'
