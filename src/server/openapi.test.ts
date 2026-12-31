import { expect } from 'chai'
import { describe, it } from 'mocha'
import type Provider from 'oidc-provider'

import {
  ADVANCED_BATTING_RATES,
  advancedBattingLine,
  advancedPitchingLine,
  emptyAdvancedStats
} from '../common/advancedStats'
import { SETTING_KEYS } from '../common/gameRules/types'
import {
  HIT_TRAJECTORIES,
  MOVEMENT_REASONS,
  PITCH_CODES,
  STORED_EVENT_TYPES
} from '../common/gumbo/reference'
import { idPrefixes, makeId } from '../common/ids'
import { ROLE_FLAGS, ROLES } from '../common/roles'
import { SCORING_FEATURES } from '../common/scoring/actions'
import { PITCH_TYPE_CODES } from '../common/scoring/pitchType'
import { ALL_POSITIONS, EMPTY_SPOT } from '../common/scoring/state'
import { SCORING_FEATURE_HEADER } from '../common/scoring/teamRecord'
import { routesOf } from '../test/routeTable'
import type { PooledDatabase } from './db/database'
import type { MediaContext } from './media/mediaContext'
import { oauthInteractionRoutes } from './oauth/routes'
import { analyticsRoutes } from './observability/routes'
import { openApiDocument } from './openapi'
import { accountRoutes } from './routes/account'
import { adminRoutes } from './routes/admin'
import { apiKeyRoutes } from './routes/apiKeys'
import { authRoutes } from './routes/auth'
import { chatRoutes } from './routes/chat'
import { chatAttachmentRoutes } from './routes/chatAttachments'
import { chatEpochRoutes } from './routes/chatEpochs'
import { chatKeyRoutes } from './routes/chatKeys'
import { chatMessageRoutes } from './routes/chatMessages'
import { deviceEventControlRoutes } from './routes/deviceEventControl'
import { directorRoutes } from './routes/director'
import { directorUploadRoutes } from './routes/directorUploads'
import { divisionRoutes } from './routes/divisions'
import { eventInfoRoutes } from './routes/eventInfo'
import { eventListRoutes } from './routes/eventList'
import { eventRoutes } from './routes/events'
import { followRoutes } from './routes/follows'
import { forfeitRoutes } from './routes/forfeit'
import { gameApprovalRoutes } from './routes/gameApprovals'
import { gamePlanRoutes } from './routes/gamePlans'
import { gameRulesRoutes } from './routes/gameRules'
import { graphqlRoutes } from './routes/graphql'
import { groupRoutes } from './routes/groups'
import { guardianRoutes } from './routes/guardians'
import { healthRoutes } from './routes/health'
import { inviteRoutes } from './routes/invites'
import { lineupRoutes } from './routes/lineups'
import { type LiveRouteOptions, liveRoutes } from './routes/live'
import { locationRoutes } from './routes/location'
import { manageRoutes } from './routes/manage'
import { meRoutes } from './routes/me'
import { mediaRoutes } from './routes/media'
import { mergeRoutes } from './routes/merges'
import { narrationRoutes } from './routes/narrations'
import { nodeAdministrationRoutes } from './routes/nodeAdministration'
import { nodeSampleVideoRoutes } from './routes/nodeSampleVideo'
import { notificationRoutes } from './routes/notifications'
import { onboardingRoutes } from './routes/onboarding'
import { peopleRoutes } from './routes/people'
import { pictureRoutes } from './routes/pictures'
import { playerRoutes } from './routes/players'
import { practicePreviewRoutes } from './routes/practicePreviews'
import { pushRoutes } from './routes/push'
import { recapRoutes } from './routes/recap'
import { scheduleRoutes } from './routes/schedule'
import { schedulePreviewRoutes } from './routes/schedulePreviews'
import { schedulingSetupRoutes } from './routes/schedulingSetup'
import { scoreboardRoutes } from './routes/scoreboard'
import { seasonRoutes } from './routes/seasons'
import { sponsorRoutes } from './routes/sponsors'
import { statsRoutes } from './routes/stats'
import { teamMemberRoutes } from './routes/teamMembers'
import { teamRoutes } from './routes/teams'
import { tessRoutes } from './routes/tess'
import { timeRoutes } from './routes/time'
import { umpireRoutes } from './routes/umpires'
import { userRoutes } from './routes/users'
import { venueRoutes } from './routes/venues'
import { walkUpSongRoutes } from './routes/walkUpSongs'
import type { ScoreboardStore } from './scoreboard/scoreboardStore'

/**
 * The document says what the API promises; the routers are what it does. This
 * is the check that they are the same list.
 *
 * Nothing here calls a route — the routers are built against a database that
 * would throw if anybody touched it, which is the point: what is being read is
 * the shape of the router, not its behaviour.
 */

const db = {} as unknown as PooledDatabase
const store = {} as unknown as ScoreboardStore
const provider = {} as unknown as Provider
const oauthRoutes = (): string[] =>
  routesOf(oauthInteractionRoutes(db, provider, 'https://example.test'))
    .filter(route => route.includes(' /api/v1/'))
    .map(route => route.replace(' /api/v1/', ' /'))
const media: MediaContext = {
  ffmpegPath: '/usr/bin/ffmpeg',
  mediaRoot: '/tmp',
  mediaSecret: 'secret',
  publicUrl: 'http://127.0.0.1',
  space: {
    endpoint: '',
    region: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    pathStyle: false
  }
}
const live: LiveRouteOptions = {
  live: {
    enabled: true,
    bindHost: '127.0.0.1',
    port: 1936,
    app: 'live',
    segmentSeconds: 4,
    freeDiskFloorGb: 10
  },
  sessionSecret: 'secret',
  host: '127.0.0.1',
  space: media.space,
  mediaRoot: media.mediaRoot,
  uploadsDir: '/tmp'
}

const uploads = {
  uploadsDir: '/tmp',
  mediaRoot: '/tmp',
  ffmpegPath: '/usr/bin/ffmpeg'
}

/**
 * Routes that are deliberately not in the document.
 *
 * Two kinds: things that are not the API at all — a page somebody reads, the
 * document itself — and the media paths, which a player is handed rather than
 * calls, and whose tokens would be meaningless in a specification.
 */
const UNDOCUMENTED = new Set([
  'GET /videos/{videoId}/playback',
  'GET /videos/{videoId}/still',
  'GET /videos/{videoId}/stills/{file}',
  'GET /videos/{videoId}/hls/{file}',
  'GET /videos/{videoId}/highlights',
  'GET /videos/{videoId}/download/file'
])

/**
 * The scoreboard's and search's sockets. The server's upgrade handler
 * answers them, not a router, so no router lists them; the document
 * describes them all the same.
 */
const UPGRADE_ONLY = new Set([
  'GET /scoreboard/{gameId}/socket',
  'GET /scoreboard/{gameId}/publish',
  'GET /scoreboard/{gameId}/dashboard',
  'GET /search'
])

describe('the API document', function () {
  it('requires bearer authentication for counting and clearing a schedule', () => {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    expect(
      paths['/leagues/{leagueId}/schedule-clearings'].post.security
    ).deep.equals([{ bearer: [] }])
  })
  it('describes the practice preparation and clearing response bodies', () => {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const prep =
      paths['/leagues/{leagueId}/practice-previews/preparations'].post
        .responses[201].content['application/json'].schema
    expect(prep.required).to.have.members(['id', 'input'])
    expect(prep.properties.input.required).includes('divisions')
    expect(
      prep.properties.input.properties.divisions.items.properties.settings
        .required
    ).includes('blocks')
    const effective =
      prep.properties.input.properties.fields.items.properties.availability
        .properties.timedBlackouts
    expect(effective.items.required).to.have.members(['date', 'start', 'end'])
    expect(effective).not.to.have.property('maxItems')
    const counts =
      paths['/leagues/{leagueId}/schedule-clearings'].post.responses[200]
        .content['application/json'].schema
    expect(counts.properties.games.required).to.have.members([
      'cleared',
      'kept'
    ])
    expect(counts.properties.practices.properties.deleted.type).equals(
      'integer'
    )
  })
  it('describes one ownership report, and whether the cutover was applied before', () => {
    const { get, post } = (
      openApiDocument('0.0.0').paths as Record<string, any>
    )['/node/ownership-preflight']
    const [review, applied] = [get, post].map(
      method => method.responses[200].content['application/json'].schema
    )
    expect(review.required).to.include.members(['leftDivisions', 'managedOnly'])
    expect(review.properties).not.to.have.property('alreadyApplied')
    expect(applied).deep.equals({
      ...review,
      required: [...review.required, 'alreadyApplied'],
      properties: {
        ...review.properties,
        alreadyApplied: { type: 'boolean' }
      }
    })
  })
  it('lets an assessment move only to open or closed, with no reviewed definitions', () => {
    const document = openApiDocument('0.0.0')
    const one = (document.paths as Record<string, any>)[
      '/leagues/{leagueId}/assessments/{assessmentId}'
    ]
    expect(
      one.patch.requestBody.content['application/json'].schema.properties.state
        .enum
    ).deep.equals(['open', 'closed'])
    const text = JSON.stringify(document)
    expect(text).not.includes('reviewedDefinition')
    expect(text).not.includes('requiresReviewedDefinition')
  })

  it('OA2: documents the added people of an assessment and the choices of a draft, with their kinds and answers', () => {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const people =
      paths['/leagues/{leagueId}/assessments/{assessmentId}/people'].get
    const choices = paths['/leagues/{leagueId}/drafts/{draftId}/choices'].get
    const query = (operation: any, name: string): any =>
      operation.parameters.find((p: any) => p.in === 'query' && p.name === name)
    expect(query(people, 'role')).deep.include({ required: true })
    expect(query(people, 'role').schema.enum).deep.eq(['player', 'assessor'])
    expect(query(choices, 'kind')).deep.include({ required: true })
    expect(query(choices, 'kind').schema.enum).deep.eq(['team', 'player'])
    const answer = (operation: any): any =>
      operation.responses[200].content['application/json'].schema
    const person = {
      userId: { type: 'string' },
      avatarUrl: { type: ['string', 'null'] },
      associations: { type: 'string' }
    }
    expect(answer(people).properties.people.items.properties).deep.eq(person)
    const [teams, players] = answer(choices).oneOf
    expect(teams.properties.teams.items.properties).deep.eq({
      teamId: { type: 'string' },
      imageUrl: { type: ['string', 'null'] },
      cityLine: { type: ['string', 'null'] },
      associations: { type: 'string' }
    })
    expect(players.properties.players.items.properties).deep.eq(person)
    // The divisions draft setup adds teams from.
    const divisions = answer(
      paths['/leagues/{leagueId}/drafts/{draftId}/divisions'].get
    )
    const division = divisions.properties.divisions.items.properties
    expect(Object.keys(division)).deep.eq([
      'id',
      'name',
      'logoUrl',
      'leaguePictureUrl',
      'teams'
    ])
    expect(division.teams.items.properties).deep.eq({
      id: { type: 'string' },
      name: { type: 'string' }
    })
  })

  it('publishes the optional retry interval for Tess confirmations and history', () => {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const schemaOf = (operation: any): any =>
      operation.responses[200].content['application/json'].schema.properties
    const batch = schemaOf(paths['/me/tess/changes/confirm'].post).changes.items
    const history = schemaOf(paths['/me/tess'].get).messages.items.properties
      .changes.items
    for (const change of [batch, history]) {
      expect(change.properties.retryAfterSec).includes({
        type: 'integer',
        minimum: 1
      })
      expect(change.required).not.to.include('retryAfterSec')
    }
  })

  it('declares nullable replay pitcher hit batters and strikes', function () {
    const schemas = openApiDocument('0.0.0').components.schemas as Record<
      string,
      any
    >
    for (const side of ['away', 'home']) {
      const pitching =
        schemas.HistoricalBox.properties[side].properties.pitching.items
      for (const field of ['hbp', 'strikes', 'pc']) {
        expect(pitching.required).includes(field)
        expect(pitching.properties[field]).deep.equals({
          type: ['integer', 'null']
        })
      }
    }
  })
  it('declares the normalized mark and the legacy client hashes of password sign-in and change', function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const bodyOf = (operation: any): any =>
      operation.requestBody.content['application/json'].schema
    const legacy = {
      type: 'array',
      items: { type: 'string', pattern: '^[0-9a-f]{64}$', writeOnly: true },
      maxItems: 2,
      uniqueItems: true,
      default: []
    }
    const signIn = bodyOf(paths['/auth/password'].post)
    expect(signIn.properties.legacyClientHashes).deep.includes(legacy)
    expect(signIn.properties.normalized).deep.includes({
      type: 'boolean',
      default: false
    })
    expect(signIn.required).not.to.include('legacyClientHashes')
    expect(signIn.required).not.to.include('normalized')
    const change = bodyOf(paths['/me/account/password'].put)
    expect(change.properties.currentLegacyClientHashes).deep.includes(legacy)
    expect(change.required).not.to.include('currentLegacyClientHashes')
    for (const parameters of [
      change.properties.clientParameters,
      paths['/auth/password/parameters'].post.responses[200].content[
        'application/json'
      ].schema
    ]) {
      expect(parameters.properties.normalized).deep.includes({
        type: 'boolean',
        enum: [true]
      })
      expect(parameters.required).not.to.include('normalized')
    }
  })
  it('describes every route the server answers', function () {
    const mounted = [
      ...oauthRoutes(),
      ...routesOf(healthRoutes(db, '0.0.0')),
      ...routesOf(timeRoutes()),
      ...routesOf(authRoutes(db, { sendCode: async () => undefined })),
      ...routesOf(
        accountRoutes(db, { ...media, sendCode: async () => undefined })
      ),
      ...routesOf(
        mergeRoutes(db, {
          sendMergeCode: async () => undefined,
          sendMerged: async () => undefined
        })
      ),
      ...routesOf(apiKeyRoutes(db, { sessionSecret: 'secret' })),
      ...routesOf(pushRoutes(db, { webPushKey: null })),
      ...routesOf(graphqlRoutes({ db, origin: () => 'http://127.0.0.1' })),
      ...routesOf(divisionRoutes(db, media)),
      ...routesOf(seasonRoutes(db, media)),
      ...routesOf(gameRulesRoutes(db)),
      ...routesOf(forfeitRoutes(db)),
      ...routesOf(eventInfoRoutes(db, media)),
      ...routesOf(eventListRoutes(db, media)),
      ...routesOf(teamRoutes(db, media)),
      ...routesOf(followRoutes(db, media)),
      ...routesOf(chatRoutes(db, media)),
      ...routesOf(chatKeyRoutes(db)),
      ...routesOf(chatEpochRoutes(db)),
      ...routesOf(chatMessageRoutes(db, media)),
      ...routesOf(
        chatAttachmentRoutes(db, { space: media.space, uploadsDir: '/tmp' })
      ),
      ...routesOf(scheduleRoutes(db)),
      ...routesOf(sponsorRoutes(db, media, { uploadsDir: '/tmp' })),
      ...routesOf(teamMemberRoutes(db, media)),
      ...routesOf(eventRoutes(db)),
      ...routesOf(lineupRoutes(db)),
      ...routesOf(gamePlanRoutes(db)),
      ...routesOf(narrationRoutes(db, null)),
      ...routesOf(adminRoutes()),
      ...routesOf(analyticsRoutes(db)),
      ...routesOf(statsRoutes(db)),
      ...routesOf(mediaRoutes(db, media)),
      ...routesOf(liveRoutes(db, live)),
      ...routesOf(directorRoutes(db, live)),
      ...routesOf(directorUploadRoutes(db, uploads)),
      ...routesOf(inviteRoutes(db, { sendCode: async () => undefined })),
      ...routesOf(manageRoutes(db, { sendInvite: async () => undefined })),
      ...routesOf(peopleRoutes(db, media)),
      ...routesOf(guardianRoutes(db, { sendInvite: async () => undefined })),
      ...routesOf(meRoutes(db, undefined, media)),
      ...routesOf(deviceEventControlRoutes(db, { secret: '', issuer: '' })),
      ...routesOf(onboardingRoutes(db, media)),
      ...routesOf(pictureRoutes(db, media.space)),
      ...routesOf(locationRoutes()),
      ...routesOf(groupRoutes(db, media)),
      ...routesOf(gameApprovalRoutes(db)),
      ...routesOf(umpireRoutes(db)),
      ...routesOf(notificationRoutes(db)),
      ...routesOf(userRoutes(db)),
      ...routesOf(nodeAdministrationRoutes(db, 'app.example.test')),
      ...routesOf(nodeSampleVideoRoutes(db, media, { uploadsDir: '/tmp' })),
      ...routesOf(walkUpSongRoutes(db)),
      ...routesOf(venueRoutes(db, media)),
      ...routesOf(schedulingSetupRoutes(db)),
      ...routesOf(schedulePreviewRoutes(db)),
      ...routesOf(practicePreviewRoutes(db)),
      ...routesOf(recapRoutes(db)),
      ...routesOf(scoreboardRoutes(db, store)),
      ...routesOf(tessRoutes(db, { settings: null, origin: () => '' }))
    ]

    const documented = new Set<string>()
    const paths = openApiDocument('0.0.0').paths
    for (const [path, entry] of Object.entries(paths)) {
      for (const method of Object.keys(entry as Record<string, unknown>)) {
        documented.add(`${method.toUpperCase()} ${path}`)
      }
    }

    const missing = mounted
      .filter(route => !documented.has(route))
      .filter(route => !UNDOCUMENTED.has(route))
    expect(missing, `undocumented: ${missing.join(', ')}`).deep.equals([])
  })

  it('describes nothing the server does not answer', function () {
    const mounted = new Set([
      ...oauthRoutes(),
      ...routesOf(healthRoutes(db, '0.0.0')),
      ...routesOf(timeRoutes()),
      ...routesOf(authRoutes(db, { sendCode: async () => undefined })),
      ...routesOf(
        accountRoutes(db, { ...media, sendCode: async () => undefined })
      ),
      ...routesOf(
        mergeRoutes(db, {
          sendMergeCode: async () => undefined,
          sendMerged: async () => undefined
        })
      ),
      ...routesOf(apiKeyRoutes(db, { sessionSecret: 'secret' })),
      ...routesOf(pushRoutes(db, { webPushKey: null })),
      ...routesOf(graphqlRoutes({ db, origin: () => 'http://127.0.0.1' })),
      ...routesOf(divisionRoutes(db, media)),
      ...routesOf(seasonRoutes(db, media)),
      ...routesOf(gameRulesRoutes(db)),
      ...routesOf(forfeitRoutes(db)),
      ...routesOf(eventInfoRoutes(db, media)),
      ...routesOf(eventListRoutes(db, media)),
      ...routesOf(teamRoutes(db, media)),
      ...routesOf(followRoutes(db, media)),
      ...routesOf(chatRoutes(db, media)),
      ...routesOf(chatKeyRoutes(db)),
      ...routesOf(chatEpochRoutes(db)),
      ...routesOf(chatMessageRoutes(db, media)),
      ...routesOf(
        chatAttachmentRoutes(db, { space: media.space, uploadsDir: '/tmp' })
      ),
      ...routesOf(scheduleRoutes(db)),
      ...routesOf(sponsorRoutes(db, media, { uploadsDir: '/tmp' })),
      ...routesOf(teamMemberRoutes(db, media)),
      ...routesOf(eventRoutes(db)),
      ...routesOf(lineupRoutes(db)),
      ...routesOf(gamePlanRoutes(db)),
      ...routesOf(narrationRoutes(db, null)),
      ...routesOf(adminRoutes()),
      ...routesOf(analyticsRoutes(db)),
      ...routesOf(statsRoutes(db)),
      ...routesOf(mediaRoutes(db, media)),
      ...routesOf(liveRoutes(db, live)),
      ...routesOf(directorRoutes(db, live)),
      ...routesOf(directorUploadRoutes(db, uploads)),
      ...routesOf(inviteRoutes(db, { sendCode: async () => undefined })),
      ...routesOf(manageRoutes(db, { sendInvite: async () => undefined })),
      ...routesOf(peopleRoutes(db, media)),
      ...routesOf(guardianRoutes(db, { sendInvite: async () => undefined })),
      ...routesOf(meRoutes(db, undefined, media)),
      ...routesOf(deviceEventControlRoutes(db, { secret: '', issuer: '' })),
      ...routesOf(onboardingRoutes(db, media)),
      ...routesOf(pictureRoutes(db, media.space)),
      ...routesOf(locationRoutes()),
      ...routesOf(groupRoutes(db, media)),
      ...routesOf(gameApprovalRoutes(db)),
      ...routesOf(umpireRoutes(db)),
      ...routesOf(notificationRoutes(db)),
      ...routesOf(userRoutes(db)),
      ...routesOf(nodeAdministrationRoutes(db, 'app.example.test')),
      ...routesOf(nodeSampleVideoRoutes(db, media, { uploadsDir: '/tmp' })),
      ...routesOf(walkUpSongRoutes(db)),
      ...routesOf(venueRoutes(db, media)),
      ...routesOf(schedulingSetupRoutes(db)),
      ...routesOf(schedulePreviewRoutes(db)),
      ...routesOf(practicePreviewRoutes(db)),
      // Only the player routes the document describes: the reads of a
      // player's page are left out of it, as they always have been.
      ...routesOf(playerRoutes(db, media)),
      ...routesOf(recapRoutes(db)),
      ...routesOf(scoreboardRoutes(db, store)),
      ...routesOf(tessRoutes(db, { settings: null, origin: () => '' }))
    ])

    const paths = openApiDocument('0.0.0').paths
    const promised: string[] = []
    for (const [path, entry] of Object.entries(paths)) {
      for (const method of Object.keys(entry as Record<string, unknown>)) {
        promised.push(`${method.toUpperCase()} ${path}`)
      }
    }

    const invented = promised
      .filter(route => !mounted.has(route))
      .filter(route => !UPGRADE_ONLY.has(route))
    expect(
      invented,
      `promised but not served: ${invented.join(', ')}`
    ).deep.equals([])
  })

  it('describes the search socket, its frames and its close codes', function () {
    const paths = openApiDocument('0.0.0').paths as Record<
      string,
      { get?: { description?: string; responses?: Record<string, unknown> } }
    >
    const socket = paths['/search']?.get
    expect(Object.keys(socket?.responses ?? {})).includes('101')
    for (const phrase of ["stage: 'jev'", 'latest', '4401', 'Origin', '4096'])
      expect(socket?.description ?? '').includes(phrase)
  })

  it('describes a player\u2019s settings, with the positions a coach may give', function () {
    const paths = openApiDocument('0.0.0').paths as Record<
      string,
      { put?: { description?: string; requestBody?: unknown } }
    >
    const settings = paths['/teams/{teamId}/players/{userId}/settings']?.put
    expect(settings?.description ?? '').includes('coach')
    expect(settings?.description ?? '').includes('404')
    expect(JSON.stringify(settings?.requestBody)).includes('"DH"')
  })

  it('declares the team suggestions and the public team row fields', function () {
    const parameters = (
      openApiDocument('0.0.0').paths as Record<
        string,
        {
          get?: {
            parameters?: Array<{ name: string; description?: string }>
          }
        }
      >
    )['/teams']?.get?.parameters
    const named = (name: string): string =>
      parameters?.find(parameter => parameter.name === name)?.description ?? ''
    expect(named('relatedTeam')).includes('view=public')
    expect(named('relatedTeam')).includes('404')
    expect(named('relatedTeam')).includes('six months')
    expect(named('relatedDivision')).includes('404')
    expect(named('query')).includes('divisionNames')
    expect(named('query')).includes('staffNames')
  })

  it('lets a practice be created and kept without a title', function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const create =
      paths['/events'].post.requestBody.content['application/json'].schema
    expect(create.required).not.includes('title')
    expect(create.properties.title.description).includes('Practice')
    const update = JSON.stringify(paths['/events/{id}/info'].put)
    expect(update).includes('Title is required')
  })

  it('documents guardian invitations and requests beside the other relationship requests', function () {
    const post = (openApiDocument('0.0.0').paths as Record<string, any>)[
      '/relationship-requests'
    ].post
    const [relationship, guardian] =
      post.requestBody.content['application/json'].schema.oneOf
    expect(relationship.required).deep.equals([
      'kind',
      'sender',
      'idempotencyKey'
    ])
    expect(relationship.properties.kind.enum).not.includes('guardian')
    expect(guardian.required).deep.equals([
      'kind',
      'playerUserId',
      'guardian',
      'idempotencyKey'
    ])
    expect(guardian.properties.kind.enum).deep.equals(['guardian'])
    expect(
      guardian.properties.guardian.oneOf.map(
        (option: { required: string[] }) => option.required
      )
    ).deep.equals([['userId'], ['email']])
    expect(guardian.properties.sender.properties.kind.enum).deep.equals([
      'team'
    ])
    expect(guardian.properties.idempotencyKey).deep.equals({
      type: 'string',
      minLength: 8,
      maxLength: 120
    })
    expect(post.summary).includes('guardian invitation')
    expect(post.description).includes('A guardian request has no `sender`')
    expect(post.description).includes('429 `rateLimited`')
  })

  it('describes a roster entry\u2019s section, staff roles and inherited pill', function () {
    const document = openApiDocument('0.0.0')
    const schemas = (document.components as { schemas: Record<string, any> })
      .schemas
    const entry = schemas.RosterEntry
    expect(entry.required).to.include.members([
      'section',
      'staffRoles',
      'inheritedFrom'
    ])
    expect(entry.required).not.to.include('group')
    expect(entry.properties).not.to.have.property('group')
    expect(entry.properties.section.enum).deep.equals([
      'admin',
      'staff',
      'player',
      'family',
      'spectator',
      'follower'
    ])
    expect(entry.properties.staffRoles.items).deep.equals({
      $ref: '#/components/schemas/RoleFlag'
    })
    expect(
      entry.properties.inheritedFrom.oneOf[0].properties.level.enum
    ).deep.equals(['division', 'league'])
    // A spectator's pill names membership, which is not a role.
    expect(
      entry.properties.inheritedFrom.oneOf[0].properties.role.oneOf
    ).deep.equals([
      { $ref: '#/components/schemas/Role' },
      { type: 'string', enum: ['member'] }
    ])
    const paths = document.paths as Record<string, any>
    expect(
      paths['/teams/{teamId}/roster'].get.responses[200].content[
        'application/json'
      ].schema.items
    ).deep.equals({ $ref: '#/components/schemas/RosterEntry' })
    expect(
      paths['/teams/{teamId}/players/{userId}/settings'].put.responses[200]
        .content['application/json'].schema
    ).deep.equals({ $ref: '#/components/schemas/RosterEntry' })
  })

  it('documents optional authentication and the public game projection', () => {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const game = paths['/games/{gameId}'].get
    expect(game.security).deep.equals([{}, { bearer: [] }])
    for (const text of [
      'anonymous callers',
      'Private notes',
      'detailed statistics still require team membership'
    ])
      expect(game.description).includes(text)
  })

  it('declares each parameter of an operation once', function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const twice: string[] = []
    for (const [route, operations] of Object.entries(paths))
      for (const [method, operation] of Object.entries(
        operations as Record<string, { parameters?: unknown[] }>
      )) {
        const seen = new Set<string>()
        for (const parameter of (operation.parameters ?? []) as Array<{
          name: string
          in: string
        }>) {
          const key = `${parameter.in}:${parameter.name}`
          if (seen.has(key)) twice.push(`${method} ${route} ${key}`)
          seen.add(key)
        }
      }
    expect(twice).deep.equals([])
  })

  it('filters the league assessment and draft lists by state, repeated, and lists whether each assessment is the reader’s to rate', function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    for (const [route, states] of [
      ['/leagues/{leagueId}/assessments', ['setup', 'open', 'closed']],
      [
        '/leagues/{leagueId}/drafts',
        ['setup', 'live', 'paused', 'finished', 'published']
      ]
    ] as const) {
      const state = paths[route].get.parameters.filter(
        (parameter: { name: string }) => parameter.name === 'state'
      )
      expect(state, route).has.lengthOf(1)
      expect(state[0], route).deep.include({
        in: 'query',
        required: false,
        style: 'form',
        explode: true
      })
      expect(state[0].schema, route).deep.eq({
        type: 'array',
        items: { type: 'string', enum: states }
      })
    }
    const listed =
      paths['/leagues/{leagueId}/assessments'].get.responses[200].content[
        'application/json'
      ].schema
    expect(listed.required).deep.eq(['canAdmin', 'assessments'])
    expect(listed.properties.assessments.items.required).includes('assigned')
    expect(
      listed.properties.assessments.items.properties.assigned
    ).deep.include({ type: 'boolean' })
  })

  it('says who may read public games, and what a public list takes', function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const names = (route: string): string[] =>
      paths[route].get.parameters.map(
        (parameter: { name: string }) => parameter.name
      )
    for (const route of [
      '/teams/{teamId}/games',
      '/divisions/{divisionId}/games'
    ]) {
      expect(paths[route].get.security).deep.equals([{}, { bearer: [] }])
      expect(names(route)).includes.members([
        'when',
        'order',
        'limit',
        'paged',
        'cursor',
        'hasVideo',
        'public'
      ])
    }
    expect(names('/divisions/{divisionId}/games')).not.include('around')
    expect(names('/leagues/{leagueId}/umpire-schedule')).includes.members([
      'paged',
      'cursor',
      'around',
      'limit'
    ])
  })

  it('documents the umpire schedule’s sort, the league default and the division order', function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const scheduleRead = paths['/leagues/{leagueId}/umpire-schedule'].get
    const sort = scheduleRead.parameters.find(
      (parameter: { name: string }) => parameter.name === 'sort'
    )
    expect(sort.in).equals('query')
    for (const words of [
      'divisionPriority',
      'certification',
      '`none`',
      'date,division'
    ])
      expect(sort.description).includes(words)
    expect(
      scheduleRead.parameters.find(
        (parameter: { name: string }) => parameter.name === 'cursor'
      ).description
    ).includes('carries the sort')
    expect(scheduleRead.responses[200].description).includes('settings.sort')
    const settings = paths['/leagues/{leagueId}/umpire-settings']
    const saved =
      settings.put.requestBody.content['application/json'].schema.properties
        .sort
    expect(saved.type).deep.equals(['array', 'null'])
    expect(saved.maxItems).equals(2)
    expect(saved.items.enum).includes.members(['-date', 'divisionPriority'])
    expect(saved.description).includes('`[]` is the empty sort')
    expect(settings.get.summary).includes('default sort')
    const priority = paths['/leagues/{leagueId}/umpire-division-priority']
    expect(Object.keys(priority)).deep.equals(['put'])
    expect(
      priority.put.requestBody.content['application/json'].schema
    ).deep.include({ required: ['divisionIds'] })
    expect(priority.put.security).deep.equals([{ bearer: [] }])
    expect(priority.put.description).includes('keeps its position')
    expect(priority.put.description).not.includes('positions 1…N')
    const requirementsRead =
      paths['/leagues/{leagueId}/umpire-requirements'].get.description
    expect(requirementsRead).includes('`priority`')
    expect(requirementsRead).includes('with none after, by name, then id')
    expect(requirementsRead).includes('lower first')
  })

  it('documents a league’s seasons, and the season a division joins, moves to or is made in', function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const schemaOf = (operation: any): any =>
      operation.requestBody.content['application/json'].schema
    expect(Object.keys(paths['/seasons']).sort()).deep.equals(['get', 'post'])
    expect(Object.keys(paths['/seasons/{seasonId}']).sort()).deep.equals([
      'delete',
      'get',
      'put'
    ])
    expect(
      Object.keys(paths['/seasons/{seasonId}/copy-divisions'])
    ).deep.equals(['post'])
    expect(
      Object.keys(paths['/seasons/{seasonId}/division-order'])
    ).deep.equals(['put'])
    const list = paths['/seasons'].get
    expect(
      list.parameters.map((parameter: { name: string }) => parameter.name)
    ).deep.equals(['league', 'limit', 'offset'])
    expect(list.parameters[0].required).equals(true)
    expect(list.parameters[1].schema).deep.include({ minimum: 1, maximum: 50 })
    expect(
      list.responses[200].content['application/json'].schema.required
    ).deep.equals(['seasons', 'more'])
    expect(schemaOf(paths['/seasons'].post).required).deep.equals([
      'leagueId',
      'name',
      'startsOn',
      'endsOn',
      'timezone',
      'idempotencyKey'
    ])
    expect(paths['/seasons'].post.description).includes('retry key')
    expect(paths['/seasons'].post.responses[201]).not.equals(undefined)
    const read = paths['/seasons/{seasonId}'].get
    expect(read.security).equals(undefined)
    expect(
      read.responses[200].content['application/json'].schema.required
    ).includes.members(['divisions', 'league', 'canManage'])
    for (const [path, method] of [
      ['/seasons', 'post'],
      ['/seasons/{seasonId}', 'put'],
      ['/seasons/{seasonId}', 'delete'],
      ['/seasons/{seasonId}/copy-divisions', 'post'],
      ['/seasons/{seasonId}/division-order', 'put']
    ])
      expect(paths[path][method].security, `${method} ${path}`).deep.equals([
        { bearer: [] }
      ])
    expect(paths['/seasons/{seasonId}'].delete.description).includes('409')
    expect(
      schemaOf(paths['/seasons/{seasonId}/copy-divisions'].post).required
    ).deep.equals(['fromSeasonId'])
    expect(
      schemaOf(paths['/seasons/{seasonId}/copy-divisions'].post).properties
        .idempotencyKey
    ).deep.equals({ type: 'string', minLength: 8, maxLength: 120 })
    expect(
      paths['/seasons/{seasonId}/copy-divisions'].post.description
    ).includes('retry key')
    expect(
      schemaOf(paths['/seasons/{seasonId}/division-order'].put).required
    ).deep.equals(['divisionIds'])
    expect(
      paths['/seasons/{seasonId}/division-order'].put.description
    ).includes('keeps its position')
    const players = paths['/seasons/{seasonId}/players']
    expect(Object.keys(players).sort()).deep.equals(['get', 'patch', 'post'])
    expect(
      players.get.parameters.map(
        (parameter: { name: string }) => parameter.name
      )
    ).deep.equals([
      'seasonId',
      'q',
      'cursor',
      'limit',
      'forAssessment',
      'forDraft'
    ])
    expect(
      players.get.responses[200].content['application/json'].schema.required
    ).deep.equals(['items', 'nextCursor', 'prevCursor', 'anchorId', 'counts'])
    expect(
      schemaOf(players.post).oneOf.map(
        (body: { required: string[] }) => body.required
      )
    ).deep.equals([['userId'], ['name', 'operationId']])
    expect(schemaOf(players.patch).required).deep.equals(['add', 'remove'])
    expect(players.patch.parameters[1]).deep.include({
      name: 'Idempotency-Key',
      in: 'header',
      required: false
    })
    expect(Object.keys(players.post.responses)).includes.members(['200', '201'])
    const removal = paths['/seasons/{seasonId}/players/{userId}'].delete
    expect(removal.description).includes('409')
    for (const operation of [
      players.get,
      players.post,
      players.patch,
      removal
    ]) {
      expect(operation.security).deep.equals([{ bearer: [] }])
      expect(operation.description).includes('administrators')
      expect(Object.keys(operation.responses)).includes.members([
        '401',
        '403',
        '404'
      ])
    }
    expect(
      paths['/users'].get.parameters.map(
        (parameter: { name: string }) => parameter.name
      )
    ).includes('forSeason')

    // A parent link's attach names the league season the division joins.
    const action = schemaOf(paths['/parent-previews'].post).properties.actions
      .items
    expect(action.properties.seasonId).deep.include({
      type: 'string',
      pattern: '^szn_'
    })
    expect(action.properties.seasonId.description).includes('attach')
    expect(action.required).not.includes('seasonId')
    // A division's edit moves it to another season, or drops its override.
    const edit = paths['/groups/{kind}/{id}'].put
    const fields = schemaOf(edit).properties
    // Null takes it out of its season, back to its league.
    expect(fields.seasonId).deep.include({
      type: ['string', 'null'],
      pattern: '^szn_'
    })
    expect(fields.seasonId.description).includes('null')
    expect(fields.seasonId.description).includes('403')
    expect(fields.seasonId.description).includes('naming the team')
    // No division renames a season of its own any more.
    expect(edit.description).not.includes('season of its own')
    // A division's hard-hit speed: whole, in its range, or null for the default.
    expect(fields.hardHitMph).deep.include({
      type: ['integer', 'null'],
      minimum: 30,
      maximum: 120
    })
    expect(fields.hardHitMph.description).includes('the default, 50')
    expect(fields.hardHitChoice).deep.include({ required: ['page', 'nth'] })
    // The group read says who may move a division between seasons.
    const groupRead = paths['/divisions/{id}'].get
    expect(groupRead.description).includes('`canChangeSeason`')
    expect(groupRead.description).includes('null for a division in no season')
    // A division alone, for a page that reads its teams and games elsewhere.
    const view = groupRead.parameters.find(
      (one: { name: string }) => one.name === 'view'
    )
    expect(view).deep.include({
      in: 'query',
      schema: { type: 'string', enum: ['brief'] }
    })
    expect(view.description).includes('{ group, parents, canSeePeople }')
    expect(view.description).includes('400')
    // A team alone too, with the divisions it plays in.
    const teamView = paths['/teams/{id}'].get.parameters.find(
      (one: { name: string }) => one.name === 'view'
    )
    expect(teamView.schema).deep.equals({ type: 'string', enum: ['brief'] })
    expect(teamView.description).includes('participatingDivisions')
    expect(teamView.description).includes('any other value, the whole answer')
    // A league alone too, for a page that only names it.
    for (const [kind, names] of [
      ['leagues', ['id', 'view']],
      ['teams', ['id', 'view']]
    ] as const)
      expect(
        paths[`/${kind}/{id}`].get.parameters.map(
          (one: { name: string }) => one.name
        )
      ).deep.equals(names)
    // Every division of a league, for Add existing division.
    const league = paths['/divisions'].get.parameters.find(
      (one: { name: string }) => one.name === 'league'
    )
    expect(league).deep.include({
      in: 'query',
      schema: { type: 'string', maxLength: 100 }
    })
    expect(league.description).includes('view=public')
    expect(league.description).includes('404')
    expect(Object.keys(paths)).not.includes('/league-divisions')
    expect(fields.datesOverridden.type).equals('boolean')
    expect(fields.datesOverridden.description).includes('`false`')
    expect(edit.description).includes('override')
    // A division made in a season takes its dates, so they are not required.
    const create = paths['/divisions'].post
    expect(schemaOf(create).required).deep.equals(['name', 'idempotencyKey'])
    expect(schemaOf(create).properties.seasonId).deep.include({
      type: 'string',
      pattern: '^szn_'
    })
    expect(create.description).includes('`seasonId`')
    expect(create.description).includes('`timezone`')
  })

  it('documents an admin’s own Umpire Management Notifications, a notice’s game as `around`, and League management', function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const notices = paths['/leagues/{leagueId}/umpire-notifications']
    expect(Object.keys(notices).sort()).deep.equals(['get', 'put'])
    const answer = notices.get.responses[200].content['application/json'].schema
    expect(answer.required).deep.equals([
      'missingSlots',
      'daysBefore',
      'signUps',
      'withdrawals'
    ])
    expect(answer.properties.daysBefore).deep.include({
      type: 'integer',
      minimum: 1,
      maximum: 30
    })
    expect(answer.properties.missingSlots.description).includes('10:00')
    // The window is counted as `digestGames` counts it, and docs/api.md says.
    expect(answer.properties.daysBefore.description).includes(
      'counted in each game’s own zone (`games.timezone`), as the umpire schedule dates it'
    )
    expect(answer.properties.daysBefore.description).not.includes('division')
    expect(notices.get.description).includes('`leagueManagement`')
    expect(notices.put.security).deep.equals([{ bearer: [] }])
    expect(
      notices.put.requestBody.content['application/json'].schema.required
    ).equals(undefined)
    const around = paths[
      '/leagues/{leagueId}/umpire-schedule'
    ].get.parameters.find(
      (parameter: { name: string }) => parameter.name === 'around'
    )
    expect(around.description).includes('A game id opens it on that game')
    expect(new RegExp(around.schema.pattern).test('gam_one')).equals(true)
    expect(new RegExp(around.schema.pattern).test('next')).equals(true)
    expect(new RegExp(around.schema.pattern).test('bogus')).equals(false)
    // The game prefix comes from `idPrefixes`, as the server checks it.
    expect(around.schema.pattern).equals(
      `^(next|${idPrefixes.game}_[A-Za-z0-9_-]{1,64})$`
    )
    expect(new RegExp(around.schema.pattern).test(makeId('game'))).equals(true)
    expect(new RegExp(around.schema.pattern).test(makeId('league'))).equals(
      false
    )
    const registration = paths['/me/push-registrations'].post
    expect(
      registration.requestBody.content['application/json'].schema.properties
        .leagueManagement
    ).deep.include({ type: 'boolean', default: true })
    expect(registration.description).includes('League management notices')
    const patched = paths['/me/push-registrations/{id}'].patch
    expect(
      patched.responses[200].content['application/json'].schema.required
    ).includes('leagueManagement')
    const inbox = paths['/me/notifications'].get.description
    for (const words of [
      'umpireMissingSlots',
      'umpireSignUp',
      'umpireWithdraw'
    ])
      expect(inbox).includes(words)
  })

  it('documents umpire availability: saving your own, querying the list by it, and an umpire’s commitments', function () {
    const document = openApiDocument('0.0.0') as any
    const paths = document.paths as Record<string, any>
    const mine = paths['/leagues/{leagueId}/me/umpire-availability']
    expect(Object.keys(mine).sort()).deep.equals(['get', 'put'])
    const availability =
      mine.put.requestBody.content['application/json'].schema.properties
        .availability
    expect(availability.type).deep.equals(['object', 'null'])
    expect(availability.required).deep.equals([
      'levels',
      'days',
      'from',
      'to',
      'timezone'
    ])
    expect(availability.description).includes('0 is Monday')
    const list = paths['/leagues/{leagueId}/umpires'].get
    const parameters = new Map(
      list.parameters.map((parameter: { name: string }) => [
        parameter.name,
        parameter
      ])
    )
    expect([...parameters.keys()]).deep.equals([
      'leagueId',
      'availableAt',
      'durationMinutes',
      'day',
      'time',
      'level',
      'strict'
    ])
    expect((parameters.get('day') as any).description).includes('0 is Monday')
    // day and time are wall-clock in each umpire's zone; a game is availableAt.
    for (const name of ['day', 'time'])
      expect((parameters.get(name) as any).description).match(
        /own saved zone.*use `availableAt`/
      )
    expect(list.description).includes('For a game, pass `availableAt`')
    expect(list.description).includes('umpireAvailability')
    expect(list.description).includes('unless `strict`')
    expect(list.description).includes('on the start')
    // PUT answers the list in GET's shape.
    expect(
      paths['/leagues/{leagueId}/umpires'].put.responses[200].description
    ).includes('umpireAvailability')
    const commitments =
      paths['/leagues/{leagueId}/umpires/{userId}/commitments'].get
    expect(
      commitments.parameters.map(
        (parameter: { name: string }) => parameter.name
      )
    ).deep.equals(['leagueId', 'userId', 'from', 'to'])
    expect(commitments.description).includes('31 days')
    const profile = document.components.schemas.PersonProfile
    expect(profile.properties.umpireAvailability.type).deep.equals([
      'object',
      'null'
    ])
    expect(profile.required).not.includes('umpireAvailability')
    expect(paths['/leagues/{id}/people/{userId}'].get.description).includes(
      'umpireAvailability'
    )
  })

  it('lists every role flag, the assistant included, wherever roles are named', function () {
    const document = openApiDocument('0.0.0')
    const schemas = (document.components as { schemas: Record<string, any> })
      .schemas
    const section = schemas.PersonProfile.properties.sections.items
    expect(section.required).not.includes('headCoach')
    const designation = section.properties.headCoach
    expect(designation.required).deep.equals(['userId', 'name'])
    expect(designation.properties.userId).deep.equals(
      schemas.PersonProfile.properties.person.properties.userId
    )
    expect(designation.properties.name).deep.equals({ type: 'string' })
    expect(schemas.Role.enum).deep.equals([...ROLES])
    expect(schemas.RoleFlag.enum).deep.equals([...ROLE_FLAGS])
    expect(schemas.Role.description).includes('`assistant`')
    const paths = document.paths as Record<string, any>
    const invite =
      paths['/manage/{scopeType}/{scopeId}/people'].post.requestBody.content[
        'application/json'
      ].schema
    expect(invite.properties.flags.items.enum).deep.equals([...ROLE_FLAGS])
    const personal =
      paths['/relationship-requests'].post.requestBody.content[
        'application/json'
      ].schema.oneOf[0]
    expect(personal.properties.flags.items.enum).deep.equals([...ROLE_FLAGS])
    expect(
      paths['/manage/{scopeType}/{scopeId}/people/{userId}/roles'].put
        .description
    ).includes('`assistant`')
    expect(
      paths['/teams/{teamId}/players/{userId}/settings'].put.description
    ).includes('assistant')
    expect(
      paths['/teams/{teamId}/players/{userId}/walk-up-song'].put.description
    ).includes('scorekeeper')
    expect(paths['/games/{gameId}'].get.description).includes(
      'songkeeper or scorekeeper'
    )
    expect(paths['/me/roles'].get.description).includes('`songkeeper`')
  })

  it('describes what a guardian may read and change', function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const hands = paths['/players/{userId}/settings'].put
    expect(hands.description).includes('guardian')
    expect(hands.description).includes('400')
    expect(hands.description).includes('404')
    expect(
      Object.keys(
        hands.requestBody.content['application/json'].schema.properties
      )
    ).deep.equals(['bats', 'throws'])
    expect(
      paths['/teams/{teamId}/players/{userId}/settings'].put.description
    ).includes('guardian')
    expect(
      paths['/teams/{teamId}/players/{userId}/walk-up-song'].put.description
    ).includes('guardian')
    const roles =
      paths['/me/roles'].get.responses[200].content['application/json'].schema
    expect(roles.required).deep.equals(['teams', 'guardianOf'])
    expect(roles.properties.guardianOf.type).equals('array')
    const users = paths['/users'].get
    const guardedBy = users.parameters.find(
      (parameter: { name: string }) => parameter.name === 'guardedBy'
    )
    expect(guardedBy.schema.enum).deep.equals(['me'])
    expect(users.description).includes('`guardedBy=me`')
    expect(users.description).includes('shortName')
  })

  it("says which of a player's teams they play on now", function () {
    const document = openApiDocument('0.0.0')
    const schemas = (document.components as { schemas: Record<string, any> })
      .schemas
    expect(schemas.PlayerTeam.required).to.include.members([
      'jersey',
      'positions',
      'current'
    ])
    expect(schemas.PlayerTeam.properties.current).deep.equals({
      type: 'boolean'
    })
    const paths = document.paths as Record<string, any>
    expect(
      paths['/players/{userId}'].get.responses[200].content['application/json']
        .schema.properties.teams.items
    ).deep.equals({ $ref: '#/components/schemas/PlayerTeam' })
  })

  it("narrows a player's highlights by the stats filter", function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const names = (route: string): string[] =>
      paths[route].get.parameters.map(
        (parameter: { name: string }) => parameter.name
      )
    expect(names('/players/{userId}/highlights')).deep.equals([
      'userId',
      'before',
      'limit',
      'divisionId',
      'teamId',
      'year'
    ])
    const filter = (route: string): unknown[] =>
      paths[route].get.parameters.filter((parameter: { name: string }) =>
        ['divisionId', 'teamId', 'year'].includes(parameter.name)
      )
    expect(filter('/players/{userId}/highlights')).deep.equals(
      filter('/players/{userId}/stats')
    )
  })

  it("describes a player's stats split into rows, last in the answer", function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const description: string = paths['/players/{userId}/stats'].get.description
    expect(description).includes('`splits`, last in the answer')
    expect(description).includes('`by` `team` for a career')
    expect(description).includes('`by` `game` under a division, team or year')
  })

  it('describes the advanced lines as the server answers them, and LBFP', function () {
    const document = openApiDocument('0.0.0') as Record<string, any>
    for (const path of ['/players/{userId}/stats', '/teams/{teamId}/stats'])
      expect(
        document.paths[path].get.parameters.filter(
          (parameter: any) => parameter.name === 'advanced'
        ),
        path
      ).to.have.length(1)
    const { BattingRow, PitchingRow, HistoricalBox } =
      document.components.schemas
    const { batting, pitching } = emptyAdvancedStats()
    const simple = {
      pa: 0,
      ab: 0,
      h: 0,
      singles: 0,
      doubles: 0,
      triples: 0,
      hr: 0,
      bb: 0,
      k: 0,
      sf: 0,
      ci: 0
    }
    const pitched = { pitches: 0, strikes: 0, outs: 0, bf: 0, bb: 0, k: 0 }
    for (const [schema, line] of [
      [BattingRow, advancedBattingLine(simple, batting)],
      [PitchingRow, advancedPitchingLine(pitched, pitching)]
    ] as const) {
      const { properties, type } = schema.properties.advanced
      expect(type).deep.equals(['object', 'null'])
      expect(properties).to.have.all.keys(Object.keys(line))
      expect(properties.risp.properties).to.have.all.keys(
        Object.keys(line.risp)
      )
    }
    expect(
      Object.keys(BattingRow.properties.advanced.properties.rates.properties)
    ).deep.equals([...ADVANCED_BATTING_RATES])
    expect(
      PitchingRow.properties.advanced.properties.risp.properties.pitches.type
    ).deep.equals(['integer', 'null'])
    for (const owner of [
      PitchingRow,
      HistoricalBox.properties.away.properties.pitching.items,
      HistoricalBox.properties.home.properties.pitching.items
    ])
      expect(owner.properties.lbfp.type).deep.equals(['integer', 'null'])
  })

  it('describes the box-score stats field and the events play contract', function () {
    const paths = openApiDocument('0.0.0').paths as Record<
      string,
      {
        get?: {
          description?: string
          responses?: Record<string, { description?: string }>
        }
        post?: { description?: string }
      }
    >
    const box = paths['/games/{gameId}/box-score']?.get
    expect(box?.description ?? '').includes('`stats`')
    expect(box?.description ?? '').includes('incomplete')
    expect(box?.responses?.['200']?.description ?? '').includes('stats')

    const events = paths['/games/{gameId}/events']?.post
    const eventsDescription = events?.description ?? ''
    expect(eventsDescription).includes('matchup.pitcher')
    expect(eventsDescription).includes('incomplete')
    expect(eventsDescription).includes('game_player_stats')
  })

  it('documents a game’s rules, their writes, and the rules each level stores and serves', function () {
    const document = openApiDocument('0.0.0')
    const paths = document.paths as Record<string, any>
    const answer = { $ref: '#/components/schemas/GameRulesAnswer' }
    for (const [path, method] of [
      ['/games/{gameId}/rules', 'get'],
      ['/games/{gameId}/rules/choices', 'put']
    ]) {
      const operation = paths[path][method]
      expect(
        operation.responses[200].content['application/json'].schema,
        `${method} ${path}`
      ).deep.equals(answer)
      expect(operation.description).includes('Who may call')
    }
    for (const path of [
      '/games/{gameId}/rules',
      '/games/{gameId}/rules/reapply'
    ])
      expect(paths[path]?.put ?? paths[path]?.post, path).equals(undefined)
    const { schemas } = document.components as unknown as {
      schemas: Record<string, any>
    }
    const [baseball, softball] = schemas.GameRules.oneOf
    expect(baseball.required).deep.equals(['set'])
    expect(softball.required).deep.equals(['set', ...SETTING_KEYS])
    expect(Object.keys(softball.properties)).deep.equals([
      'set',
      ...SETTING_KEYS
    ])
    expect(schemas.GameRulesForGame.required).include.members([
      'homeRunLimit',
      'pending',
      'answer'
    ])
    const stored = {
      oneOf: [
        { $ref: '#/components/schemas/StoredGameRules' },
        { type: 'null' }
      ]
    }
    const written = (path: string): unknown =>
      paths[path].put.requestBody.content['application/json'].schema.properties
        .gameRules
    expect(written('/groups/{kind}/{id}')).deep.include(stored)
    expect(written('/seasons/{seasonId}')).equals(undefined)
    for (const path of ['/leagues/{id}', '/divisions/{id}', '/teams/{id}'])
      expect(paths[path].get.description, path).includes('`resolvedGameRules`')
  })

  it('says how a lineup holds an empty spot', function () {
    const document = openApiDocument('0.0.0')
    const { schemas } = document.components as unknown as {
      schemas: Record<string, any>
    }
    expect(schemas.LineupPerson.properties.empty.type).equals('boolean')
    const save = (document.paths as Record<string, any>)[
      '/games/{gameId}/lineups'
    ].post.requestBody.content['application/json'].schema
    expect(save.properties.battingOrder.items.minimum).equals(EMPTY_SPOT)
  })

  it('documents a forfeit, its official result, and a team’s own rules', function () {
    const document = openApiDocument('0.0.0')
    const paths = document.paths as Record<string, any>
    for (const method of ['post', 'delete']) {
      const operation = paths['/games/{gameId}/forfeit'][method]
      expect(
        operation.responses[200].content['application/json'].schema,
        method
      ).deep.equals({ $ref: '#/components/schemas/ForfeitAnswer' })
      expect(operation.description).includes('Who may call')
      expect(operation.responses).has.property('409')
    }
    expect(paths['/games/{gameId}'].get.description).includes(
      '`officialResult`'
    )
    expect(
      paths['/teams/{teamId}/rules'].get.responses[200].content[
        'application/json'
      ].schema
    ).deep.equals({ $ref: '#/components/schemas/TeamRulesAnswer' })
  })

  it('documents the stats fields that follow a game’s rules', function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const box = paths['/games/{gameId}/box-score'].get.description
    for (const field of ['`statFlags`', '`teamLines`', '`hrx`', '`ilp`'])
      expect(box).includes(field)
    const team = paths['/teams/{teamId}/stats'].get
    expect(team.description).includes('`{ lines, statFlags }`')
    expect(
      team.parameters.map((parameter: { name?: string }) => parameter.name)
    ).includes('withFlags')
  })

  it('names every position a lineup’s defense can hold, softball’s short fielder among them', function () {
    const document = openApiDocument('0.0.0')
    const { schemas } = document.components as unknown as {
      schemas: Record<string, any>
    }
    const save = (document.paths as Record<string, any>)[
      '/games/{gameId}/lineups'
    ].post.requestBody.content['application/json'].schema
    for (const text of [
      schemas.Lineup.properties.defense.description,
      save.properties.defense.description
    ])
      for (const position of ALL_POSITIONS)
        expect(text).match(new RegExp(`\\b${position}\\b`))
  })

  it('describes reopening a finished game, and where it is offered', function () {
    const paths = openApiDocument('0.0.0').paths as Record<
      string,
      Record<string, { description?: string; requestBody?: unknown }>
    >
    const reopen = paths['/games/{gameId}/reopen'].post
    for (const effect of ['undo', 'scoreOnly', 'deletePlays']) {
      expect(reopen.description).includes(`\`${effect}\``)
      expect(JSON.stringify(reopen.requestBody)).includes(effect)
    }
    expect(paths['/games/{gameId}/scheduling'].get.description).includes(
      '`reopen: { effect, atBats, innings }`'
    )
  })

  it('publishes the replay capabilities for reading and saving scoring records', function () {
    const document = openApiDocument('0.0.0')
    const path = (document.paths as Record<string, any>)[
      '/games/{gameId}/events'
    ]
    for (const operation of [path.get, path.post]) {
      const header = operation.parameters.find(
        (param: { name: string }) => param.name === SCORING_FEATURE_HEADER
      )
      expect(header).deep.includes({
        in: 'header',
        required: false,
        schema: { type: 'string' }
      })
      for (const feature of SCORING_FEATURES.split(','))
        expect(operation.description).includes(feature)
      expect(operation.description).includes('betweenPitches')
      expect(operation.responses).has.property('409')
    }
    const playback = (document.paths as Record<string, any>)[
      '/games/{gameId}/box-score'
    ].get
    expect(
      playback.parameters.map((param: { name: string }) => param.name)
    ).includes(SCORING_FEATURE_HEADER)
    expect(playback.description).includes('runner-chain-v1')
    expect(path.get.description).includes('kept-bases-v1')
    expect(path.post.description).includes('kept-bases-v1')
    expect(playback.description).includes('kept-bases-v1')
    expect(playback.responses).has.property('503')
    const record = (document.components as Record<string, any>).schemas
      .TeamStationRecord
    expect(record.properties.version.enum).deep.equals([1, 2, 3, 4, 5])
    expect(record.properties.requiredFeatures.items.type).equals('string')
    expect(record.properties.requiredFeatures.description).includes(
      'betweenPitches'
    )
    expect(record.properties.requiredFeatures.description).includes(
      'kept-bases-v1'
    )
  })

  it('describes when a lineup change was made, and the later one winning (U44)', function () {
    const paths = openApiDocument('0.0.0').paths as Record<string, any>
    const body =
      paths['/games/{gameId}/lineups'].post.requestBody.content[
        'application/json'
      ].schema
    expect(body.properties.changedAt).deep.include({
      type: 'string',
      format: 'date-time'
    })
    expect(body.required ?? []).not.includes('changedAt')
    expect(body.properties.changedAt.description).includes(
      '`details: { stale: true, newer: true }`'
    )
  })

  it('describes the stored play as Gumbo, with its codes and extensions', function () {
    const document = openApiDocument('0.0.0')
    const schemas = (document.components as { schemas: Record<string, any> })
      .schemas
    const play = schemas.GumboPlay
    const runner = schemas.GumboRunner.properties
    const pitch = schemas.GumboPitchEvent.properties
    const action = schemas.GumboActionEvent.properties

    const sorted = (codes: ReadonlySet<string>): string[] => [...codes].sort()
    expect(play.properties.result.properties.eventType.enum).deep.equals(
      sorted(STORED_EVENT_TYPES)
    )
    expect(play.properties.result.properties.eventType.enum).includes.members([
      'final_score',
      'score_correction',
      'ts_manual_placement',
      'ts_batter_out',
      'ts_batting_order'
    ])
    expect(runner.details.properties.eventType.enum).deep.equals(
      sorted(STORED_EVENT_TYPES)
    )
    // The kind of pitch and where the scorer said it went.
    expect(pitch.details.properties.type.properties.code.enum).deep.equals(
      PITCH_TYPE_CODES
    )
    expect(pitch.pitchData.properties.location.required).deep.equals([
      'height',
      'side',
      'inZone'
    ])
    expect(action.details.properties.eventType.enum).deep.equals(
      sorted(STORED_EVENT_TYPES)
    )
    expect(runner.details.properties.movementReason.enum).deep.equals([
      null,
      ...sorted(MOVEMENT_REASONS)
    ])
    expect(Object.keys(runner.movement.properties)).deep.equals([
      'originBase',
      'start',
      'end',
      'outBase',
      'isOut',
      'outNumber'
    ])
    expect(runner.movement.properties.end.enum).deep.equals([
      null,
      '1B',
      '2B',
      '3B',
      'score'
    ])
    expect(pitch.details.properties.code.enum).deep.equals(sorted(PITCH_CODES))
    expect(pitch.hitData.properties.trajectory.enum).deep.equals(
      sorted(HIT_TRAJECTORIES)
    )
    expect(play.properties.about.properties.halfOuts.description).includes(
      'TeamStation extension'
    )
    expect(play.properties.teamStation.$ref).equals(
      '#/components/schemas/TeamStationRecord'
    )

    const paths = document.paths as Record<string, any>
    const post = paths['/games/{gameId}/events'].post
    const body = post.requestBody.content['application/json'].schema
    expect(body.properties.plays.items.$ref).equals(
      '#/components/schemas/GumboPlay'
    )
    expect(body.properties.currentPlay.oneOf[0].$ref).equals(
      '#/components/schemas/GumboCurrentPlay'
    )
    const read =
      paths['/games/{gameId}/events'].get.responses[200].content[
        'application/json'
      ].schema
    expect(read.properties.plays.items.properties.gumbo.$ref).equals(
      '#/components/schemas/GumboPlay'
    )

    // One play of it, without what is of the whole game.
    const get = paths['/games/{gameId}/events'].get
    expect(
      get.parameters.find((param: { name: string }) => param.name === 'play')
    ).deep.include({ in: 'query', required: false })
    expect(read.required).deep.equals(['plays', 'currentPlay', 'lineupsDigest'])

    // Every reference names a schema the document has.
    const refs = JSON.stringify(document).match(/#\/components\/schemas\/\w+/g)
    for (const ref of refs ?? [])
      expect(schemas, ref).to.have.property(ref.split('/').at(-1)!)
  })

  it('describes the node settings once, a speed hold above 0, for reading and replacing them', function () {
    const path = (
      openApiDocument('0.0.0').paths as Record<string, Record<string, any>>
    )['/node/settings']
    const read = path.get.responses[200].content['application/json'].schema
    const sent = path.put.requestBody.content['application/json'].schema
    const answered = path.put.responses[200].content['application/json'].schema
    expect(sent).equals(read)
    expect(answered).equals(read)
    expect(read.properties.scoreboard.properties.speedHoldSec).deep.include({
      exclusiveMinimum: 0,
      maximum: 600
    })
    expect(
      read.properties.scoreboard.properties.speedHoldSec
    ).not.have.property('minimum')
    // A play type's key as the server takes it (`asLeadMap`).
    const leads = read.properties.highlights.properties.leadSecByEventType
    const pattern = new RegExp(leads.propertyNames.pattern)
    expect(pattern.test('home_run')).equals(true)
    expect(pattern.test('Home-Run')).equals(false)
  })

  it('says only whether a Jev key is set, and documents the key routes for node administrators', function () {
    const paths = openApiDocument('0.0.0').paths as Record<
      string,
      Record<string, any>
    >
    const read =
      paths['/node/settings'].get.responses[200].content['application/json']
        .schema
    expect(read.properties.jev).deep.include({ required: ['configured'] })
    expect(read.properties.jev.properties).deep.equals({
      configured: { type: 'boolean' }
    })
    const key = paths['/node/jev-key']
    expect(Object.keys(key).sort()).deep.equals(['delete', 'put'])
    const body = key.put.requestBody.content['application/json'].schema
    expect(body.required).deep.equals(['apiKey'])
    expect(
      new RegExp(body.properties.apiKey.pattern).test(' ts-key_1 ')
    ).equals(true)
    expect(new RegExp(body.properties.apiKey.pattern).test('two words')).equals(
      false
    )
    for (const method of ['put', 'delete']) {
      expect(key[method].responses).to.have.property('403')
      expect(
        key[method].responses[200].content['application/json'].schema.properties
      ).deep.equals({ configured: { type: 'boolean' } })
    }
    // The key is never in an answer.
    expect(JSON.stringify(read)).not.contains('apiKey')
  })
})
