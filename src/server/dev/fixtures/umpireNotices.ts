import { createECDH, randomBytes } from 'node:crypto'

import type { Kysely, Transaction } from 'kysely'

import { makeId } from '../../../common/ids'
import { localClock, localDate } from '../../../common/umpireTime'
import { createSession } from '../../auth/sessions'
import type { Database } from '../../db/database'
import { FCM_ORIGIN } from '../../push/fcm'
import type { PushEnqueuer } from '../../push/queue'
import type { NewPushRequest } from '../../push/requests'
import { createTeam } from '../../teams/createTeam'
import { addLevel, applyRequirements, certify } from '../../umpires/admin'
import { queueUmpireDigests, saveNoticeSettings } from '../../umpires/notices'
import { addType } from '../../umpires/types'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/** The league has no locality, so it counts its days in Pacific; its games are there too. */
export const UMPIRE_LEAGUE_ZONE = 'America/Los_Angeles'

const PEOPLE = {
  admin: { first: 'Clayton', last: 'Kershaw' },
  umpire: { first: 'Joe', last: 'Kelly' },
  guardian: { first: 'Kiké', last: 'Hernandez' }
}

/** `day` (`YYYY-MM-DD`) at `time` (`HH:mm`) in Pacific, as an instant. */
export function pacific(day: string, time: string): Date {
  for (const hours of [7, 8]) {
    const at = new Date(Date.parse(`${day}T${time}:00Z`) + hours * 3_600_000)
    if (
      localDate(at, UMPIRE_LEAGUE_ZONE) === day &&
      localClock(at, UMPIRE_LEAGUE_ZONE) === time
    )
      return at
  }
  throw new Error(`no ${day} ${time} in ${UMPIRE_LEAGUE_ZONE}`)
}

/** `day` moved `days` calendar days. */
export function plusDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10)
}

/**
 * A league that manages umpires, under this run's nonce, as Umpire
 * Management Notifications needs it: `admin` (L) administers it; `umpire`
 * (B) is granted and certified for its one Plate slot at Majors, the level
 * its division requires; `guardian` (G1) is on a team's roster and a member
 * of the league, nobody's admin. The league has no locality, so its days
 * are Pacific's, and its division and games are in Pacific too, counted from
 * D, today there at the seed: `near1` and `near2` at D+1 18:00 and 19:00
 * and `far` at D+4 18:00, none assigned; `noon` at D+1 12:00, its Plate
 * filled by B (the next game to come, which no digest lists); and fifteen
 * more at D+6 to D+20 18:00, so the umpire schedule scrolls, on a phone too,
 * far enough to bring a D+1 game to its top. Nobody has turned any
 * notification on.
 */
export async function runUmpireNotices(
  context: WorldContext,
  now: Date = new Date(),
  world = 'umpire-notices'
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const admin = await createAccount(context, world, 'admin', PEOPLE.admin)
  const umpire = await createAccount(context, world, 'umpire', PEOPLE.umpire)
  const guardian = await createAccount(
    context,
    world,
    'guardian',
    PEOPLE.guardian
  )
  const today = localDate(now, UMPIRE_LEAGUE_ZONE)
  const league = makeId('league')
  await db
    .insertInto('leagues')
    .values({
      id: league,
      name: `QPLL ${nonce}`,
      short_name: null,
      locality: null,
      website: null,
      logo_path: null,
      logo_sha256: null,
      logo_source: null,
      logo_updated_at: null,
      notes: null,
      era_innings: null,
      fence_distance_ft: null,
      umpire_management: true,
      created_at: now,
      updated_at: now
    })
    .execute()
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: admin.userId,
      scope_type: 'league',
      scope_id: league,
      role: 'admin',
      granted_by: null,
      granted_at: now
    })
    .execute()
  const division = makeId('division')
  await db
    .insertInto('divisions')
    .values({
      id: division,
      league_id: league,
      name: `Spring ${nonce}`,
      timezone: UMPIRE_LEAGUE_ZONE,
      year: Number(today.slice(0, 4)),
      term: 'Spring',
      starts_on: plusDays(today, -30),
      ends_on: plusDays(today, 60),
      age_group: null,
      logo_path: null,
      logo_sha256: null,
      logo_source: null,
      logo_updated_at: null,
      era_innings: null,
      fence_distance_ft: null,
      playing_time_rules: null,
      created_at: now,
      updated_at: now
    })
    .execute()
  const teams: string[] = []
  for (const name of ['Owls', 'Hawks']) {
    const team = await createTeam(
      db,
      { name: `${name} ${nonce}`, externalIds: [] },
      { userId: admin.userId, isAdmin: false }
    )
    await db
      .insertInto('division_teams')
      .values({ division_id: division, team_id: team.id, active: true })
      .execute()
    teams.push(team.id)
  }
  const [home, away] = teams
  // On the Owls' roster: the people of the league its admin may name.
  for (const person of [umpire, guardian]) {
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: person.userId as never,
        team_id: home,
        role: 'member',
        is_player: false
      })
      .execute()
  }
  // G1 is on the league's people list, so its admin may make them an admin
  // there: the list holds a team's players, not its other members.
  await db
    .insertInto('league_members')
    .values({
      id: makeId('leagueMember'),
      user_id: guardian.userId,
      league_id: league,
      joined_at: now
    })
    .execute()
  const { plate, majors } = await db
    .transaction()
    .execute(async (trx: Transaction<Database>) => {
      const plate = await addType(trx, league, 'Plate')
      const majors = await addLevel(trx, league, 'Majors')
      await applyRequirements(
        trx,
        league,
        {
          divisionIds: [division],
          levelId: majors.id,
          types: [{ typeId: plate.id, required: 1, optional: 0 }]
        },
        now.getTime()
      )
      // The grant itself, as the umpire admin page's Add does once its
      // search has found the person.
      await trx
        .insertInto('league_umpires')
        .values({
          league_id: league,
          user_id: umpire.userId,
          granted_by: admin.userId
        })
        .execute()
      await certify(trx, league, umpire.userId, {
        levelId: majors.id,
        typeId: plate.id,
        enabled: true
      })
      return { plate, majors }
    })
  const slot = `${plate.id}:1`
  const game = async (day: number, time: string): Promise<string> => {
    const id = makeId('game')
    const startAt = pacific(plusDays(today, day), time)
    await db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: division,
        start_at: startAt,
        end_at: new Date(startAt.getTime() + 2 * 3_600_000),
        timezone: UMPIRE_LEAGUE_ZONE
      })
      .execute()
    return id
  }
  const near1 = await game(1, '18:00')
  const near2 = await game(1, '19:00')
  const far = await game(4, '18:00')
  const noon = await game(1, '12:00')
  await db
    .insertInto('umpire_assignments')
    .values({
      game_id: noon,
      slot,
      user_id: umpire.userId,
      assigned_by: admin.userId,
      credit_team_id: null
    })
    .execute()
  for (let day = 6; day <= 20; day++) await game(day, '18:00')
  return {
    world,
    nonce,
    accounts: { admin, umpire, guardian },
    ids: {
      league,
      leagueName: `QPLL ${nonce}`,
      division,
      home,
      away,
      plate: plate.id,
      majors: majors.id,
      slot,
      near1,
      near2,
      far,
      noon,
      today
    }
  }
}

/** A browser subscription's shape, for an address nobody will ever push to. */
function unusedSubscription(): { endpoint: string; json: string } {
  const keys = createECDH('prime256v1')
  keys.generateKeys()
  const endpoint = `${FCM_ORIGIN}/fcm/send/umpire-digest-${randomBytes(8).toString('hex')}`
  return {
    endpoint,
    json: JSON.stringify({
      endpoint,
      keys: {
        p256dh: keys.getPublicKey().toString('base64url'),
        auth: randomBytes(16).toString('base64url')
      }
    })
  }
}

/** Where the digest world's pushes go: the API's push queue, by default. */
export type DigestQueue = Pick<PushEnqueuer, 'add' | 'close'>

async function stackQueue(): Promise<DigestQueue> {
  const { serverConfig } = await import('../../serverConfig')
  const { makePushEnqueuer } = await import('../../push/queue')
  return makePushEnqueuer(serverConfig, line => {
    console.error(line)
  })
}

/**
 * `umpire-notices` with the admin's missing-slots digest on, one day ahead,
 * and a web device of the admin's with League management on (an address
 * nobody pushes to, which the stack's push capture still takes pushes for),
 * after the digest sweep ran three times as the primary would: at D 10:01
 * (D's digest, the two games one day out, recorded and pushed), at D 10:20
 * (a rerun the same day: nothing), and at D+1 10:01 (D+1's digest, D's
 * settled). Each sweep queues the pushes it recorded for this world's league
 * on the API's push queue, whose sender sends them. `ids.sweeps` is how many
 * each queued.
 *
 * A sweep reads every league on the stack, and other worlds there may have
 * missing slots on too (`umpire-opt-in-ask` turns it on). Their digests at
 * these made-up times are not this world's: they are neither counted nor
 * pushed, so a scenario's push counts elsewhere are left alone, and
 * `ids.heldBack` says how many each sweep held back. D is Pacific's day at
 * `now`, so the stack's own sweep, every ten minutes at the real time, finds
 * D's digest already recorded and settled once its 10:00 comes, whatever the
 * hour of the seed. The setting is saved in one transaction with the first
 * sweep, so the stack's sweep can never record D's digest in between.
 */
export async function runUmpireDigest(
  context: WorldContext,
  now: Date = new Date(),
  queue?: DigestQueue
): Promise<FixtureManifest> {
  const { db } = context
  const manifest = await runUmpireNotices(context, now, 'umpire-digest')
  const admin = manifest.accounts.admin
  const league = manifest.ids.league
  const { sessionId } = await createSession(db, admin.userId, 'umpire-digest')
  const subscription = unusedSubscription()
  const registration = makeId('pushRegistration')
  await db
    .insertInto('push_registrations')
    .values({
      id: registration,
      user_id: admin.userId,
      session_id: sessionId,
      platform: 'web',
      address_key: subscription.endpoint,
      address: subscription.json,
      environment: 'production',
      messages: false,
      rsvp_events: false,
      league_management: true,
      rejected_at: null
    })
    .execute()
  const pushes = queue ?? (await stackQueue())
  /** Whether `request` is this world's digest: its league's, to its admin. */
  const ours = (request: NewPushRequest): boolean =>
    request.t === 'league' &&
    request.u.length === 1 &&
    request.u[0] === admin.userId &&
    request.url.startsWith(
      `teamstation://umpires/${encodeURIComponent(league)}?`
    )
  let heldBack = 0
  // The queue is still connecting at first: a request it dropped is tried again.
  const taking: DigestQueue = {
    add: async request => {
      if (!ours(request)) {
        heldBack++
        console.error(
          `umpire-digest: held back ${request.t === 'league' ? request.tag : request.t}, another world's`
        )
        return false
      }
      const end = Date.now() + 30_000
      for (;;) {
        if (await pushes.add(request)) return true
        if (Date.now() > end) return false
        await new Promise(resolve => setTimeout(resolve, 250))
      }
    },
    close: async () => {
      await pushes.close()
    }
  }
  const today = manifest.ids.today
  const sweeps: number[] = []
  const held: number[] = []
  const sweep = async (
    on: Kysely<Database>,
    day: string,
    time: string
  ): Promise<void> => {
    heldBack = 0
    sweeps.push(
      await queueUmpireDigests(on, pacific(day, time), taking, line => {
        console.error(line)
      })
    )
    held.push(heldBack)
  }
  try {
    await db.transaction().execute(async trx => {
      await saveNoticeSettings(
        trx,
        { userId: admin.userId, isAdmin: false, scopes: [] },
        league,
        { missingSlots: true, daysBefore: 1 }
      )
      await sweep(trx, today, '10:01')
    })
    await sweep(db, today, '10:20')
    await sweep(db, plusDays(today, 1), '10:01')
  } finally {
    await taking.close()
  }
  const digests = await db
    .selectFrom('notification_events')
    .select(['id', 'revision'])
    .where('source_type', '=', 'umpireMissingSlots')
    .where('source_id', '=', `${league}:${admin.userId}`)
    .orderBy('revision')
    .execute()
  return {
    ...manifest,
    ids: {
      ...manifest.ids,
      registration,
      sweeps: sweeps.join(','),
      heldBack: held.join(','),
      digests: digests.map(row => row.id).join(',')
    }
  }
}
