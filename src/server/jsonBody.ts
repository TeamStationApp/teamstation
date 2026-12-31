import express, { type RequestHandler } from 'express'

import { badRequest, tooLarge, unauthorized } from '../common/errors'
import { IMPORT_MAX } from './import/v1/limits'

/** Most bodies: a sign-in, a setting, a batch of log lines. */
const smallBody = express.json({ limit: '1mb' })
const analyticsBody = express.json({ limit: '64kb' })

/**
 * A parser that reads a body only for somebody signed in: anybody else is
 * answered 401 before a byte of it is parsed. `withActor` runs ahead of it.
 */
function signedInOnly(parser: RequestHandler): RequestHandler {
  return (req, res, next) => {
    if (req.actor == null) {
      next(unauthorized())
      return
    }
    parser(req, res, next)
  }
}

/**
 * Up to three bounded device-generated schedule options with their game
 * IDs. The result route reads it itself, once it knows the actor administers
 * the preview's league, so no other account can make the server parse it.
 */
export const scheduleResultBody = express.json({ limit: '64mb' })
const parsedByRoute: RequestHandler = (_req, _res, next) => {
  next()
}

/** One post of a game's plays is the whole game. */
const gameBody = express.json({ limit: '32mb' })

/**
 * An import's plays: actions alone, without the documents a post carries.
 * The largest game stored has under 1 MB of them.
 */
const importJson = express.json({ limit: IMPORT_MAX.bytes })
const importBody = signedInOnly((req, res, next) => {
  importJson(req, res, (error?: unknown) => {
    next(
      (error as { type?: unknown } | undefined)?.type === 'entity.too.large'
        ? tooLarge(
            `An import's body takes at most ${IMPORT_MAX.bytes / 2 ** 20} MB`
          )
        : error
    )
  })
})

/**
 * One picture: 10 MiB of bytes is 13.4 MiB of base64, and the JSON around
 * it is a few bytes more.
 */
const pictureParser = express.json({ limit: '14mb' })

/**
 * A file for Tess: a picture of up to 3.75 MB is 5 MB of base64. A little
 * more is read, so a picture just over is refused with the reason, not
 * with the parser's bare 413. Read, as a picture is, only for somebody
 * signed in.
 */
const tessBody = signedInOnly(express.json({ limit: '8mb' }))

/**
 * A picture's body is read only for somebody signed in: anybody else is
 * answered 401 before a byte of it is parsed, so the 14 MB limit is not
 * open to the world. `withActor` runs ahead of this parser for that.
 */
const pictureBody = signedInOnly(pictureParser)

/**
 * The requests whose body is a whole set at once, or a picture, by method and
 * path, with the parser each gets. Every other route, the ones answered
 * without a session included, keeps the 1 MB a request has always been
 * allowed, so nobody can make the server parse megabytes for a sign-in or a
 * log line.
 */
const LARGE_BODIES: ReadonlyArray<{
  method: string
  path: RegExp
  parser: RequestHandler
}> = [
  {
    method: 'PUT',
    path: /^\/api\/v1\/(?:schedule|practice)-previews\/[^/]+\/result$/,
    parser: parsedByRoute
  },
  // A sponsor upload's raw bytes, read by the route once it knows the
  // caller administers the league, up to the purpose's cap.
  {
    method: 'POST',
    path: /^\/api\/v1\/leagues\/[^/]+\/sponsors\/media$/,
    parser: parsedByRoute
  },
  // The node's sponsor sample video, streamed to a file by its route once
  // the caller is known to be a node administrator, up to 120 MB.
  {
    method: 'PUT',
    path: /^\/api\/v1\/node\/sponsor-sample$/,
    parser: parsedByRoute
  },
  {
    method: 'POST',
    path: /^\/api\/v1\/analytics\/events$/,
    parser: analyticsBody
  },
  {
    method: 'POST',
    path: /^\/api\/v1\/admin\/analytics\/query$/,
    parser: analyticsBody
  },
  {
    method: 'PUT',
    path: /^\/api\/v1\/me\/account\/photo$/,
    parser: pictureBody
  },
  // The same photo, as a node administrator stores it for somebody.
  {
    method: 'PUT',
    path: /^\/api\/v1\/users\/[^/]+\/account\/photo$/,
    parser: pictureBody
  },
  {
    method: 'PUT',
    path: /^\/api\/v1\/me\/onboarding\/photo$/,
    parser: pictureBody
  },
  {
    method: 'POST',
    path: /^\/api\/v1\/(leagues|divisions|teams)$/,
    parser: pictureBody
  },
  {
    method: 'PUT',
    path: /^\/api\/v1\/groups\/(league|division|team)\/[^/]+$/,
    parser: pictureBody
  },
  // A venue's or field's photo.
  {
    method: 'PUT',
    path: /^\/api\/v1\/venues\/[^/]+$/,
    parser: pictureBody
  },
  {
    method: 'POST',
    path: /^\/api\/v1\/venues\/[^/]+\/fields$/,
    parser: pictureBody
  },
  {
    method: 'PUT',
    path: /^\/api\/v1\/venues\/[^/]+\/fields\/[^/]+$/,
    parser: pictureBody
  },
  {
    method: 'POST',
    path: /^\/api\/v1\/games\/[^/]+\/events$/,
    parser: gameBody
  },
  {
    method: 'PUT',
    path: /^\/api\/import\/v1\/games\/[^/]+\/plays$/,
    parser: importBody
  },
  {
    method: 'POST',
    path: /^\/api\/import\/v1\/games\/[^/]+\/plays$/,
    parser: importBody
  },
  {
    // A whole game's events, as large as the plays they go on.
    method: 'PATCH',
    path: /^\/api\/v1\/games\/[^/]+\/events$/,
    parser: gameBody
  },
  {
    method: 'POST',
    path: /^\/api\/v1\/me\/tess\/attachments$/,
    parser: tessBody
  },
  {
    method: 'PUT',
    path: /^\/api\/v1\/teams\/[^/]+\/logo$/,
    parser: pictureBody
  },
  {
    method: 'PUT',
    path: /^\/api\/v1\/teams\/[^/]+\/players\/[^/]+\/avatar$/,
    parser: pictureBody
  }
]

/**
 * The body parser `runWorker` mounts, after `withActor` and ahead of every
 * route.
 */
export const jsonBody: RequestHandler = (req, res, next) => {
  // Express accepts case differences and one trailing slash on these routes.
  const path = req.path.toLowerCase().replace(/\/$/, '')
  const large = LARGE_BODIES.find(
    entry => entry.method === req.method && entry.path.test(path)
  )
  const parser = large?.parser ?? smallBody
  parser(req, res, next)
}

/**
 * The parsed body as `cleaner` reads it, or a 400 carrying the cleaner's
 * reason when it refuses the body.
 */
export function cleanBody<T>(cleaner: (raw: unknown) => T, raw: unknown): T {
  try {
    return cleaner(raw)
  } catch (error) {
    throw badRequest(
      error instanceof Error ? error.message : 'Malformed request body'
    )
  }
}
