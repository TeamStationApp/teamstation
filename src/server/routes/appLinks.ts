import { type Request, type Response, Router } from 'express'

import { badRequest } from '../../common/errors'
import { PRIMARY_HOST, WEB_HOST } from '../../common/primaryUrl'
import { isTvServerOrigin } from '../../common/tvLogin'
import type { AppLink, AppLinksConfig } from '../appLinks/config'

export interface AppLinkRouteOptions {
  appLinks: AppLinksConfig
  /** This server's own origin, where a link with no `server` goes. */
  publicUrl: string
}

/** The production TeamStation app's link host. */
const PRODUCTION_APP = `https://${PRIMARY_HOST}`

/** What a sign-in link's token looks like: `makeToken`'s base64url. */
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/

/**
 * What an app's link host answers, for the hosts in `appLinks.apps`, and the
 * credential sharing the public site's own host answers.
 *
 * Apple and Google decide whether a link may open an app by fetching a file
 * from the link's host, and follow no redirect to get it, so each host must
 * answer for its own app: which app is asked about is the `Host` header, not
 * the path. Both files are built from the deployment's config, so the team
 * that signs the iOS apps and the keys that sign the Android ones are never
 * written in this repository.
 *
 * `/signin/<token>` is for the browser that has no app: an installed app is
 * handed the link by its operating system and never asks for it. It sends
 * the browser to the web sign-in of the server that issued the link, and
 * only to this server or one it knows, so a link cannot be made into an open
 * redirect. The token is never spent here; mail scanners follow links.
 */
export function appLinkRoutes(options: AppLinkRouteOptions): Router {
  const router = Router()
  const byHost = new Map<string, AppLink>(
    options.appLinks.apps.map(app => [new URL(app.origin).host, app])
  )
  const publicOrigin = new URL(options.publicUrl).origin
  const servers = new Set([publicOrigin, ...options.appLinks.knownServers])

  const appFor = (req: Request): AppLink | undefined =>
    byHost.get((req.headers.host ?? '').toLowerCase())

  const sendJson = (res: Response, body: unknown): void => {
    res.set('cache-control', 'public, max-age=3600')
    res.type('application/json').send(JSON.stringify(body))
  }

  // A password is saved for the host its sign-in page is on, so the public
  // site's host, and only it, shares sign-in credentials with the TeamStation
  // app (`webcredentials` for iOS, `get_login_creds` for Android): a password
  // saved for the web sign-in is offered in the app and the other way round.
  // On a server that is its app's link host too, one file says both things.
  // In production they are two hosts, and the site's file claims no links.
  // A development server registers the production app beside its own, and must
  // not have its passwords offered there: where the public origin is a
  // registered TeamStation app's own, that app alone is granted. Where it is
  // none's, every registered TeamStation app is, but the production app only
  // on production's own site.
  const publicHost = new URL(publicOrigin).host
  const isPublicSite = (req: Request): boolean =>
    (req.headers.host ?? '').toLowerCase() === publicHost
  /** The TeamStation app itself, not Director, Cameraman or Watcher. */
  const isCompanion = (app: AppLink): boolean =>
    app.tvLogin === true || app.origin === PRODUCTION_APP
  const companions = options.appLinks.apps.filter(isCompanion)
  const siteApps = companions.filter(app => app.origin === publicOrigin)
  const credentialed =
    siteApps.length > 0
      ? siteApps
      : companions.filter(
          app => app.origin !== PRODUCTION_APP || publicHost === WEB_HOST
        )

  router.get('/.well-known/apple-app-site-association', (req, res, next) => {
    const app = appFor(req)
    const credentialApps = isPublicSite(req)
      ? credentialed.flatMap(companion => companion.apple?.appIds ?? [])
      : []
    if (app?.apple == null && credentialApps.length === 0) {
      next()
      return
    }
    sendJson(res, {
      ...(app?.apple == null
        ? {}
        : {
            applinks: {
              details: [
                {
                  appIDs: app.apple.appIds,
                  components: [
                    { '/': '/signin/*' },
                    ...(isCompanion(app) ? [{ '/': '/tv-login' }] : [])
                  ]
                }
              ]
            }
          }),
      ...(credentialApps.length === 0
        ? {}
        : { webcredentials: { apps: credentialApps } })
    })
  })

  router.get('/.well-known/assetlinks.json', (req, res, next) => {
    const links = appFor(req)?.android
    const credentials = isPublicSite(req)
      ? credentialed.flatMap(companion => companion.android ?? [])
      : []
    if (links == null && credentials.length === 0) {
      next()
      return
    }
    const statement = (
      relations: string[],
      android: NonNullable<AppLink['android']>
    ): object => ({
      relation: relations.map(name => `delegate_permission/common.${name}`),
      target: {
        namespace: 'android_app',
        package_name: android.packageName,
        sha256_cert_fingerprints: android.sha256CertFingerprints
      }
    })
    // The `web` statement is the app's claim on this site: the app's
    // `asset_statements` resource includes this file, so both halves of the
    // credential-sharing link come from the one host.
    sendJson(res, [
      ...(links == null ? [] : [statement(['handle_all_urls'], links)]),
      ...credentials.map(android => statement(['get_login_creds'], android)),
      ...(credentials.length === 0
        ? []
        : [
            {
              relation: ['delegate_permission/common.get_login_creds'],
              target: { namespace: 'web', site: publicOrigin }
            }
          ])
    ])
  })

  router.get('/tv-login', (req, res, next) => {
    // Redirect to the browser-only confirmation route. Link previews must neither spend
    // the credential nor forward it as a referrer or cache a private page.
    res.set('cache-control', 'no-store')
    res.set('referrer-policy', 'no-referrer')
    const asked = req.query.server ?? publicOrigin
    if (
      typeof asked !== 'string' ||
      !isTvServerOrigin(asked) ||
      !servers.has(asked) ||
      typeof req.query.token !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(req.query.token)
    ) {
      next(badRequest('That TV link is for a server this one does not know'))
      return
    }
    if (
      appFor(req) == null &&
      new URL(asked).host !== (req.headers.host ?? '').toLowerCase()
    ) {
      next(badRequest('That is not a TV app link host'))
      return
    }
    res.redirect(
      302,
      `${asked}/account/tv?token=${encodeURIComponent(req.query.token)}`
    )
  })

  router.get('/signin/:token', (req, res, next) => {
    if (appFor(req) == null) {
      next()
      return
    }
    res.set('cache-control', 'no-store')
    res.set('referrer-policy', 'no-referrer')
    const token = req.params.token
    if (!TOKEN.test(token)) {
      next(badRequest('That is not a sign-in link'))
      return
    }
    const asked = req.query.server
    if (asked != null && typeof asked !== 'string') {
      next(badRequest('That is not a sign-in link'))
      return
    }
    const server = asked ?? publicOrigin
    if (!servers.has(server)) {
      next(badRequest('That link is for a server this one does not know'))
      return
    }
    res.redirect(302, `${server}/signin/${token}`)
  })

  return router
}
