import type { AddressInfo } from 'node:net'

import express from 'express'

import { makeDatabase } from '../server/db/database'
import { jsonBody } from '../server/jsonBody'
import { withActor } from '../server/middleware/withAuth'
import { errorHandler } from '../server/middleware/withErrors'
import type { ModelProviders } from '../server/modelSettings'
import { nodeAdministrationRoutes } from '../server/routes/nodeAdministration'
import { tessRoutes } from '../server/routes/tess'

export interface NodeInstance {
  origin: string
  request: (
    method: string,
    path: string,
    body: unknown,
    token: string | undefined
  ) => Promise<{ status: number; body: any }>
  close: () => Promise<void>
}

/**
 * One server process of a node: its own app and its own connections to the
 * node's database, with the node administration and Tess routes. Two of them
 * on one database are a node's two workers.
 */
export async function nodeInstance(
  databaseUrl: string,
  models: ModelProviders,
  /** Heard as Tess's tools read `GET /me/roles`, before it is answered. */
  onRoles: () => Promise<void> = async () => {}
): Promise<NodeInstance> {
  const db = makeDatabase(databaseUrl)
  let origin = ''
  const app = express()
  app.use(withActor(db))
  app.use(jsonBody)
  app.get('/api/v1/me/roles', (_req, res) => {
    onRoles().then(
      () => res.json([]),
      () => res.status(500).json({})
    )
  })
  app.use('/api/v1', nodeAdministrationRoutes(db, 'localhost', { models }))
  app.use(
    '/api/v1',
    tessRoutes(db, { settings: models.tess, origin: () => origin })
  )
  app.use(errorHandler)
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>(resolve => server.once('listening', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    origin,
    request: async (method, path, body, token) => {
      const answer = await fetch(`${origin}/api/v1${path}`, {
        method,
        headers: {
          ...(token == null ? {} : { authorization: `Bearer ${token}` }),
          ...(body === undefined ? {} : { 'content-type': 'application/json' })
        },
        body:
          body === undefined
            ? undefined
            : typeof body === 'string'
              ? body
              : JSON.stringify(body)
      })
      return { status: answer.status, body: await answer.json() }
    },
    close: async () => {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      await db.destroy()
    }
  }
}
