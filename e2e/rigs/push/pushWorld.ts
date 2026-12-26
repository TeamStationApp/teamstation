import { createECDH, randomBytes } from 'node:crypto'

import type { ChatEngine } from '../../../src/app/chat/engine/engine'
import type { TeamStationClient } from '../../../src/common/api'
import type { FixtureAccount } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'

/**
 * The notification scenarios' world on the stack, read and written the ways
 * a person's other devices would: an API client signed in by password, the
 * sender's chat client (keys held in memory, as a device of the test's
 * own), RSVPs and push registrations through the API, and what the server
 * holds of a device's registration read back from the stack's database.
 */

/** The three switches each device keeps, as their JSON in `localStorage`. */
export const ALL_ON =
  '{"messages":true,"rsvpEvents":true,"leagueManagement":true}'

/** Waits for `read` to answer something other than `undefined` or `false`. */
export async function until<T>(
  what: string,
  read: () => Promise<T | undefined | false> | T | undefined | false,
  timeoutMs = 30000,
  stepMs = 500
): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (value !== undefined && value !== false) return value
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await pause(stepMs)
  }
}

export async function pause(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The stack's API, as the web build reaches it. */
export function apiOf(ctx: Pick<HarnessContext, 'stack'>): string {
  return `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`
}

/** A client of the stack's API signed in as `account`, as a phone would hold one. */
export async function clientFor(
  ctx: Pick<HarnessContext, 'stack'>,
  account: Pick<FixtureAccount, 'email' | 'password'>
): Promise<TeamStationClient> {
  const { TeamStationClient } = await import('../../../src/common/api')
  const { passwordBytes } = await import('../../../src/common/passwordProtocol')
  const { nativeArgon } = await import('../../../src/server/auth/passwords')
  const client = new TeamStationClient({
    baseUrl: apiOf(ctx),
    passwordKdf: async (password, parameters) =>
      await nativeArgon(passwordBytes(password), parameters)
  })
  await client.signInWithPassword(account.email, account.password)
  return client
}

/**
 * A chat client for `account` on a device of the test's own, its keys held
 * in memory: started, it has enrolled that device, so the conversations it
 * opens are boxed for it. Stop it when done.
 */
export async function chatClientFor(
  ctx: Pick<HarnessContext, 'stack'>,
  account: FixtureAccount
): Promise<{ client: TeamStationClient; engine: ChatEngine }> {
  const client = await clientFor(ctx, account)
  const { ChatEngine } = await import('../../../src/app/chat/engine/engine')
  let held: any
  const engine = new ChatEngine({
    client,
    userId: account.userId,
    device: { name: 'Notifications e2e', platform: 'web' },
    store: {
      load: async () => held,
      exists: async () => held != null,
      save: async record => {
        held = record
      },
      wipe: async () => {
        held = undefined
      }
    }
  })
  const started = await engine.start()
  if (started !== 'ready')
    throw new Error(`${account.role}'s chat client started ${started}`)
  return { client, engine }
}

/** A push registration's row, as the server holds it. */
export interface RegistrationRow {
  id: string
  platform: string
  address_key: string
  messages: boolean
  rsvp_events: boolean
  league_management: boolean
}

function sqlOf(
  ctx: Pick<HarnessContext, 'stack'>
): NonNullable<HarnessContext['stack']['control']>['sql'] {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes to read')
  return control.sql
}

/** `userId`'s registrations on `platform`, newest first. */
export async function registrations(
  ctx: Pick<HarnessContext, 'stack'>,
  userId: string,
  platform: string
): Promise<RegistrationRow[]> {
  const { rows } = await sqlOf(ctx)(
    `select id, platform, address_key, messages, rsvp_events, league_management
       from push_registrations
      where user_id = $1 and platform = $2
      order by created_at desc`,
    [userId, platform]
  )
  return rows as unknown as RegistrationRow[]
}

/**
 * Waits for `userId`'s newest registration on `platform` to be one `done`
 * accepts: the device's switch reaches the server by a request the page
 * sends after the tap, and a push is decided on what the registration says.
 */
export async function registrationWhere(
  ctx: Pick<HarnessContext, 'stack'>,
  userId: string,
  platform: string,
  what: string,
  done: (row: RegistrationRow) => boolean = () => true,
  timeoutMs = 60000
): Promise<RegistrationRow> {
  return await until(
    what,
    async () => {
      const [row] = await registrations(ctx, userId, platform)
      return row != null && done(row) ? row : undefined
    },
    timeoutMs
  )
}

/** The switches of a row, in the order Account lists them. */
export const switchesOf = (row: RegistrationRow): boolean[] => [
  row.messages,
  row.rsvp_events,
  row.league_management
]

/**
 * A browser subscription's shape, for an address nobody will ever push to,
 * at FCM's Web Push origin, which the server takes a subscription for.
 */
export async function unusedSubscription(): Promise<string> {
  const { FCM_ORIGIN } = await import('../../../src/server/push/fcm')
  const keys = createECDH('prime256v1')
  keys.generateKeys()
  return JSON.stringify({
    endpoint: `${FCM_ORIGIN}/fcm/send/notify-e2e-${randomBytes(8).toString('hex')}`,
    keys: {
      p256dh: keys.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url')
    }
  })
}

/**
 * Registers a web device for `client`'s person at an address nobody pushes
 * to, with the switches given: someone else's device the push capture still
 * takes pushes for. Answers its registration id.
 */
export async function registerElsewhere(
  client: TeamStationClient,
  switches: {
    messages: boolean
    rsvpEvents: boolean
    leagueManagement?: boolean
  }
): Promise<string> {
  return await client.registerPush({
    platform: 'web',
    address: await unusedSubscription(),
    environment: 'production',
    ...switches
  })
}
