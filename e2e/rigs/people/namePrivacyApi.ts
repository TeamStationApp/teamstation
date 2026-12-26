import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import { retryWhileBusy } from '../../core/busyRetry'
import type { FixtureManifest } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import type { HarnessContext, StackControl } from '../../core/spec'
import { etagDigest, logEntry, stepKeys } from './namePrivacyLogic'

/**
 * The stack's API as the name privacy specs' people use it, by role of the
 * `name-privacy` world: each signs in with its password as the app does,
 * once, and reads or writes with its own session. Reads can be logged to
 * the scenario's artifacts as a `$` line and the answer, never a secret.
 */

export interface Answer {
  status: number
  body: string
  etag: string | null
}

export interface PrivacyApi {
  /** `GET /api/v1<route>` as `role`, or signed out without one. */
  get: (
    route: string,
    role?: string,
    headers?: Record<string, string>
  ) => Promise<Answer>
  /** `PUT /api/v1<route>` with a JSON body as `role`. */
  put: (route: string, body: unknown, role: string) => Promise<Answer>
  /** A `get`, written to the artifact `file` as `line` and its answer. */
  logged: (
    file: string,
    line: string,
    route: string,
    role?: string,
    headers?: Record<string, string>
  ) => Promise<Answer>
}

/** The stack's control routes, or blocked naming what needed them. */
export function controlOf(ctx: HarnessContext, what: string): StackControl {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(`this stack has no control routes to ${what}`)
  return control
}

/** A password sign-in's session token, as the app's client gets it. */
async function tokenFor(
  api: string,
  account: { email: string; password: string }
): Promise<string> {
  const { asArgonParameters, asClientHash, passwordBytes } =
    await import('../../../src/common/passwordProtocol')
  const { nativeArgon } = await import('../../../src/server/auth/passwords')
  const post = async (path: string, body: unknown): Promise<unknown> => {
    const answer = await fetch(`${api}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
    const text = await answer.text()
    if (answer.ok) return JSON.parse(text) as unknown
    // The worker's answer while every password job is taken, which
    // `retryWhileBusy` waits out.
    throw Object.assign(
      new Error(`${path} answered ${answer.status} ${text}`),
      {
        code: answer.status === 503 ? 'unavailable' : 'failed'
      }
    )
  }
  return await retryWhileBusy(`signing ${account.email} in`, async () => {
    const parameters = asArgonParameters(
      await post('/auth/password/parameters', { email: account.email })
    )
    const clientHash = asClientHash(
      await nativeArgon(passwordBytes(account.password), parameters)
    )
    const session = (await post('/auth/password', {
      email: account.email,
      clientHash
    })) as { token?: unknown }
    if (typeof session.token !== 'string' || session.token === '')
      expect.fail(`signing ${account.email} in answered no session`)
    return session.token
  })
}

/** The API of the stack `ctx` runs on, as the people of `world`. */
export function privacyApi(
  ctx: HarnessContext,
  world: FixtureManifest
): PrivacyApi {
  const api = `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`
  const tokens = new Map<string, Promise<string>>()
  const auth = async (role?: string): Promise<Record<string, string>> => {
    if (role == null) return {}
    const account = world.accounts[role]
    if (account == null)
      throw new Error(`the ${world.world} world has no account "${role}"`)
    let token = tokens.get(role)
    if (token == null) {
      token = tokenFor(api, account)
      tokens.set(role, token)
    }
    return { authorization: `Bearer ${await token}` }
  }
  const send = async (
    method: string,
    route: string,
    role: string | undefined,
    headers: Record<string, string>,
    body?: unknown
  ): Promise<Answer> => {
    // The scoring records this checkout's app reads, and its protocol, as
    // the app names them: a read of a game's plays without the protocol is
    // refused as an older app's.
    const { SCORING_FEATURES } =
      await import('../../../src/common/scoring/actions')
    const { SCORING_FEATURE_HEADER } =
      await import('../../../src/common/scoring/teamRecord')
    const { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } =
      await import('../../../src/common/gameSocket')
    const answer = await fetch(`${api}${route}`, {
      method,
      headers: {
        [SCORING_FEATURE_HEADER]: SCORING_FEATURES,
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
        ...(await auth(role)),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    return {
      status: answer.status,
      body: await answer.text(),
      etag: answer.headers.get('etag')
    }
  }
  return {
    get: async (route, role, headers = {}) =>
      await send('GET', route, role, headers),
    put: async (route, body, role) => await send('PUT', route, role, {}, body),
    logged: async (file, line, route, role, headers = {}) => {
      const answer = await send('GET', route, role, headers)
      appendFileSync(
        ctx.artifact(file),
        logEntry(line, answer.status, answer.body)
      )
      return answer
    }
  }
}

/**
 * Every sentence the replay's announcer says of `gameId` as the server
 * writes it for speech, as JSON, or undefined on a stack whose narration is
 * off (a stand-in stack's: it has no speech key). The server answers only
 * audio, kept by its sentence's digest, its `ETag`: the sentence is read
 * from the stack's database by that digest. Each step of the game's first
 * at-bats is asked for; one with nothing to say answers 404.
 */
export async function narrationOf(
  ctx: HarnessContext,
  api: PrivacyApi,
  gameId: string,
  role: string
): Promise<string | undefined> {
  const route = (key: string): string => `/games/${gameId}/narrations/${key}`
  const first = await api.get(route('0-0'), role)
  if (first.status === 503) return undefined
  const control = ctx.stack.control
  if (control == null) return undefined
  const sentences: string[] = []
  for (const key of stepKeys(3, 12)) {
    const answer = key === '0-0' ? first : await api.get(route(key), role)
    const digest = etagDigest(answer.etag)
    if (answer.status !== 200 || digest == null) continue
    const { rows } = await control.sql(
      'SELECT text FROM narration_audio WHERE digest = $1',
      [digest]
    )
    for (const row of rows) sentences.push(String(row.text))
  }
  return JSON.stringify(sentences)
}

/** Why a narration check could not run: the stack's announcer is off. */
export const NARRATION_OFF =
  "replay narration: this stack's announcer is off (a stand-in stack has no speech key), so what it would say of a player cannot be read"
