import { expect } from 'chai'

import { retryWhileBusy } from '../../../core/busyRetry'
import type { FixtureAccount, FixtureManifest } from '../../../core/fixtures'
import type { E2eContext } from '../../../core/spec'

/**
 * The stack's API for the API-key specs: a session signed in with an
 * account's password as the app does, a request as that account or with a
 * key, and a key made through the API. Server code loads only here, when a
 * scenario runs, so importing a spec has no side effects.
 */

export function apiBase(ctx: E2eContext): string {
  return `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`
}

/** A session token for `account`, signed in with its password. */
export async function sessionToken(
  ctx: E2eContext,
  account: FixtureAccount
): Promise<string> {
  const { TeamStationClient } = await import('../../../../src/common/api')
  const { passwordBytes } =
    await import('../../../../src/common/passwordProtocol')
  const { nativeArgon } = await import('../../../../src/server/auth/passwords')
  const client = new TeamStationClient({
    baseUrl: apiBase(ctx),
    passwordKdf: async (password: string, parameters: any) =>
      await nativeArgon(passwordBytes(password), parameters)
  })
  const session = await retryWhileBusy(
    `signing ${account.role} in`,
    async () => await client.signInWithPassword(account.email, account.password)
  )
  return session.token
}

/** A request to the stack's API with `token` (a session's or a key's) as its bearer. */
export async function request(
  ctx: E2eContext,
  token: string,
  method: string,
  path: string,
  body?: unknown
): Promise<Response> {
  return await fetch(`${apiBase(ctx)}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
}

export interface Keys {
  world: FixtureManifest
  /** The coach's team. */
  team: string
  /** A request as the coach. */
  api: (method: string, path: string, body?: unknown) => Promise<Response>
  /** Makes a key with these permissions, and answers its secret. */
  make: (name: string, permissions: string[]) => Promise<string>
}

/** Seeds a team of its own and signs its coach in on the API. */
export async function keysOn(ctx: E2eContext): Promise<Keys> {
  const world = await ctx.fixture('team-with-roster')
  const token = await sessionToken(ctx, world.accounts.coach)
  const api = async (
    method: string,
    path: string,
    body?: unknown
  ): Promise<Response> => await request(ctx, token, method, path, body)
  return {
    world,
    team: world.ids.team,
    api,
    make: async (name, permissions) => {
      const made = await api('POST', '/me/api-keys', { name, permissions })
      expect(made.status, `key ${name}`).equals(201)
      return ((await made.json()) as { secret: string }).secret
    }
  }
}
