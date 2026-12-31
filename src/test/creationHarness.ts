import { resolve } from 'node:path'

import { makeToken } from '../server/auth/tokens'
import type { AddedNotice, GuardianInvitation } from '../server/email/sendMail'
import { type Clock, realClock } from '../server/groups/requests'
import { eventGeocoder } from '../server/location/eventGeocoder'
import type { GooglePlaces } from '../server/location/googlePlaces'
import { publishPictureCatalog } from '../server/media/pictureCatalog'
import { divisionRoutes } from '../server/routes/divisions'
import { eventInfoRoutes } from '../server/routes/eventInfo'
import { eventListRoutes } from '../server/routes/eventList'
import { eventRoutes } from '../server/routes/events'
import { gameApprovalRoutes } from '../server/routes/gameApprovals'
import { gamePlanRoutes } from '../server/routes/gamePlans'
import { groupRoutes } from '../server/routes/groups'
import { inviteRoutes } from '../server/routes/invites'
import { lineupRoutes } from '../server/routes/lineups'
import { liveRoutes } from '../server/routes/live'
import { locationRoutes } from '../server/routes/location'
import { manageRoutes } from '../server/routes/manage'
import { nodeAdministrationRoutes } from '../server/routes/nodeAdministration'
import { notificationRoutes } from '../server/routes/notifications'
import { onboardingRoutes } from '../server/routes/onboarding'
import { peopleRoutes } from '../server/routes/people'
import { pictureRoutes } from '../server/routes/pictures'
import { scheduleRoutes } from '../server/routes/schedule'
import { schedulePreviewRoutes } from '../server/routes/schedulePreviews'
import { schedulingSetupRoutes } from '../server/routes/schedulingSetup'
import { scoreboardRoutes } from '../server/routes/scoreboard'
import { statsRoutes } from '../server/routes/stats'
import { teamMemberRoutes } from '../server/routes/teamMembers'
import { userRoutes } from '../server/routes/users'
import { venueRoutes } from '../server/routes/venues'
import { walkUpSongRoutes } from '../server/routes/walkUpSongs'
import { gameWrittenHook } from '../server/scoreboard/gameSource'
import type { ScoreboardStore } from '../server/scoreboard/scoreboardStore'
import {
  type AccountHarness,
  accountHarness,
  type MountExtra
} from './accountHarness'

/** Real server/database/mail/object service; no creation or approval response is stubbed. */
export async function creationHarness(
  webRoot?: string,
  clock: Clock = realClock,
  bindHost = '127.0.0.1',
  mountExtra?: MountExtra,
  cityLookup?: GooglePlaces,
  eventOptions: Parameters<typeof eventInfoRoutes>[2] = {},
  /** The venue map's Google key: none unless a test serves Google's stub. */
  venueOptions: { googleMapsApiKey?: string } = {},
  /** Mounts the public scoreboard, and writes the board after each post. */
  scoreboard?: {
    store: ScoreboardStore
    log: (message: string) => void
  }
): Promise<AccountHarness> {
  const h: AccountHarness = await accountHarness(
    webRoot,
    (app, { db, media, space, sendCode }) => {
      const sendInvite = async (
        email: string,
        invitation: { scopeName: string; invitedBy: string; link: string }
      ): Promise<void> => {
        if (h.controls.failMail) throw new Error('Test invitation mail failure')
        h.links.set(email, invitation.link)
      }
      app.use('/api/v1', onboardingRoutes(db, media))
      app.use('/api/v1', pictureRoutes(db, space))
      app.use(
        '/api/v1',
        locationRoutes(undefined, { db, googlePlaces: cityLookup })
      )
      const sendGuardianInvite = async (
        email: string,
        invitation: GuardianInvitation
      ): Promise<void> => {
        if (h.controls.failMail) throw new Error('Test invitation mail failure')
        h.links.set(email, invitation.link)
        h.invitations.set(email, invitation)
      }
      // Mail telling somebody they were added: its link, and the notice.
      const sendAdded = async (
        email: string,
        notice: AddedNotice
      ): Promise<void> => {
        if (h.controls.failMail) throw new Error('Test added mail failure')
        h.links.set(email, notice.link)
        h.invitations.set(email, notice)
      }
      app.use(
        '/api/v1',
        groupRoutes(
          db,
          media,
          clock,
          { sendInvite, sendGuardianInvite, sendAdded },
          scoreboard
        )
      )
      app.use('/api/v1', manageRoutes(db, { sendInvite, sendAdded, clock }))
      app.use('/api/v1', peopleRoutes(db, media, { sendAdded, clock }))
      app.use('/api/v1', inviteRoutes(db, { sendCode }))
      app.use(
        '/api/v1',
        nodeAdministrationRoutes(db, 'localhost', { space: media.space })
      )
      app.use('/api/v1', gameApprovalRoutes(db, clock))
      app.use('/api/v1', scheduleRoutes(db))
      app.use('/api/v1', notificationRoutes(db, clock))
      app.use('/api/v1', divisionRoutes(db, media))
      app.use('/api/v1', userRoutes(db, space))
      app.use('/api/v1', statsRoutes(db, media))
      app.use('/api/v1', walkUpSongRoutes(db))
      app.use('/api/v1', lineupRoutes(db))
      app.use('/api/v1', gamePlanRoutes(db))
      app.use('/api/v1', teamMemberRoutes(db, media))
      app.use(
        '/api/v1',
        eventRoutes(
          db,
          scoreboard == null
            ? undefined
            : { onGameWritten: gameWrittenHook({ db, ...scoreboard }) }
        )
      )
      if (scoreboard != null)
        app.use('/api/v1', scoreboardRoutes(db, scoreboard.store))
      app.use(
        '/api/v1',
        eventInfoRoutes(db, media, {
          googleMapsApiKey: '',
          geocoder: eventGeocoder(db, { googlePlaces: cityLookup }),
          ...eventOptions
        })
      )
      app.use('/api/v1', eventListRoutes(db, media))
      app.use(
        '/api/v1',
        venueRoutes(db, media, {
          places: cityLookup,
          clock,
          googleMapsApiKey: venueOptions.googleMapsApiKey ?? ''
        })
      )
      app.use(
        '/api/v1',
        schedulingSetupRoutes(db, { clock, places: cityLookup })
      )
      app.use(
        '/api/v1',
        schedulePreviewRoutes(db, { clock, testSettings: true })
      )
      app.use(
        '/api/v1',
        liveRoutes(db, {
          live: {
            enabled: false,
            bindHost: '127.0.0.1',
            port: 0,
            app: 'live',
            segmentSeconds: 4,
            freeDiskFloorGb: 1
          },
          sessionSecret: makeToken(),
          host: 'localhost',
          space: {
            endpoint: '',
            region: '',
            bucket: '',
            accessKeyId: '',
            secretAccessKey: '',
            pathStyle: false
          },
          mediaRoot: '/tmp',
          uploadsDir: '/tmp'
        })
      )
    },
    bindHost,
    mountExtra
  )
  try {
    // This synthetic harness starts after the explicit migration cutover.
    await h.db
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: true })
      .onConflict(oc => oc.column('key').doUpdateSet({ value: true }))
      .execute()
    await publishPictureCatalog(h.space, resolve('src/app/assets/sports'))
  } catch (error) {
    await h.close()
    throw error
  }
  return h
}
