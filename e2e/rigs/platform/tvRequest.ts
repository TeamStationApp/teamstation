import { expect } from 'chai'

import type { HarnessContext, WebSession } from '../../core/spec'

/**
 * A TV's side of signing in, as the TV app does it: a TV login request
 * started on the stack's API with no session, and claimed with its secret,
 * plus the navigation the TV login specs share.
 */

export type TvPlatform = 'Apple TV' | 'Google TV'

export interface TvRequest {
  requestId: string
  clientSecret: string
  displayCode: string
  qrUrl: string
  expiresAt: number
}

/** The TV's own client: the stack's API with no session. */
export interface TvClient {
  startTvLogin: (platform: TvPlatform, appOrigin?: string) => Promise<TvRequest>
  claimTvLogin: (
    requestId: string,
    clientSecret: string
  ) => Promise<{ token: string } | { ready: false }>
}

/** The stack's API, as the TV app reaches it. */
export function stackApi(ctx: HarnessContext): string {
  return `${new URL(ctx.stack.origin).origin}/api/v1`
}

export async function tvClient(ctx: HarnessContext): Promise<TvClient> {
  const { TeamStationClient } = await import('../../../src/common/api')
  return new TeamStationClient({ baseUrl: stackApi(ctx) })
}

/** Starts a TV's login request, as a TV does, with no session. */
export async function startTv(
  ctx: HarnessContext,
  platform: TvPlatform,
  appOrigin?: string
): Promise<{ tv: TvClient; request: TvRequest }> {
  const tv = await tvClient(ctx)
  return { tv, request: await tv.startTvLogin(platform, appOrigin) }
}

/** The QR link's one-time token. */
export function qrToken(request: TvRequest): string {
  const token = new URL(request.qrUrl).searchParams.get('token')
  if (token == null)
    throw new Error(`the QR link has no token: ${request.qrUrl}`)
  return token
}

/**
 * The QR link at the stack itself: the same path and query, at the stack's
 * origin, whose own link route sends a browser to the server it names. The
 * QR's host is the TV app link host the stack is configured with, which is
 * not the stack.
 */
export function qrLinkOnStack(ctx: HarnessContext, request: TvRequest): string {
  const qr = new URL(request.qrUrl)
  return `${new URL(ctx.stack.origin).origin}${qr.pathname}${qr.search}`
}

/**
 * Throws unless the stack answers the QR link with the server's redirect to
 * `server`'s approval page, as a TeamStation host does (devops
 * `src/deploy/Caddyfile`, `siteAppLinkPaths`, sends `/tv-login` to the
 * server). A pool stack's proxy (devops `src/e2e/stacks/pool.mjs`
 * `caddyfileOf`) sends no app-link path to the server, so there the web app
 * answers the link itself, as it does any path: that answer is checked to be
 * the web app, never an error, and the unchecked redirect is recorded as a
 * degradation.
 */
export async function expectQrRedirect(
  ctx: HarnessContext,
  request: TvRequest,
  server: string
): Promise<void> {
  const answer = await fetch(qrLinkOnStack(ctx, request), {
    redirect: 'manual'
  })
  if (answer.status === 302) {
    expect(answer.headers.get('location')).equals(
      `${server}/account/tv?token=${qrToken(request)}`
    )
    return
  }
  expect(answer.status, 'the QR link is answered').equals(200)
  expect(await answer.text(), 'the web app answers the QR link').includes(
    '<title>TeamStation</title>'
  )
  ctx.degrade(
    'the stack proxies no app-link path to the server, so the web app answered /tv-login: its redirect is unchecked'
  )
}

/** The code as a person types it: the eight letters, lower case, no dash. */
export function typedCode(displayCode: string): string {
  return displayCode.replace(/[–-]/g, '').toLowerCase()
}

/** Throws unless the request is approved: its claim hands the TV a session. */
export async function expectClaimed(
  tv: TvClient,
  request: TvRequest
): Promise<void> {
  const claim = await tv.claimTvLogin(request.requestId, request.clientSecret)
  expect(claim, 'the TV claims a session').to.have.property('token')
}

/** Throws unless the request is still waiting: nobody approved it. */
export async function expectWaiting(
  tv: TvClient,
  request: TvRequest
): Promise<void> {
  expect(
    await tv.claimTvLogin(request.requestId, request.clientSecret),
    'the TV is not signed in'
  ).deep.equals({ ready: false })
}

/** The browser size the TV approval pages were first proved at. */
export const ACCOUNT_WINDOW = { width: 1280, height: 1400 }

/** A browser on the stack, signed in as `role` through the real password form. */
export async function signedInBrowser(
  ctx: HarnessContext,
  role: string
): Promise<WebSession> {
  const web = await ctx.browser(ACCOUNT_WINDOW)
  await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn(role, web.m)
  return web
}

/** A browser on the stack with nobody signed in. */
export async function signedOutBrowser(
  ctx: HarnessContext
): Promise<WebSession> {
  return await ctx.browser(ACCOUNT_WINDOW)
}

interface CodeNode {
  text?: string
  children?: CodeNode[]
}

/** The eight-letter code a TV shows (`ABCD–EFGH`), read from its hierarchy. */
export function shownCode(node: CodeNode): string | undefined {
  const match = /[A-Z]{4}[–-][A-Z]{4}/.exec(node.text ?? '')
  if (match != null) return match[0]
  for (const child of node.children ?? []) {
    const found = shownCode(child)
    if (found != null) return found
  }
  return undefined
}

/** The TeamStation TV develop build's scheme, which claims its server link. */
export const TV_SCHEME = 'teamstationtv-develop'

/** The link that keeps `origin` as the TV app's server for its next launch. */
export function tvServerLink(origin: string): string {
  return `${TV_SCHEME}://server?origin=${encodeURIComponent(origin)}`
}

interface TvDevice {
  stopApp: (options: { appId: string }) => Promise<unknown>
  killApp: (options: { appId: string }) => Promise<unknown>
  launchApp: (options: { appId: string; stopApp?: boolean }) => Promise<unknown>
  openLink: (options: { link: string }) => Promise<unknown>
}

/**
 * Points the TV app at the stack and launches it fresh: its develop build
 * keeps a server link's origin for the next launch, as the phone's does
 * (`e2e/rigs/app/pointAtStack.ts`).
 */
export async function pointTvAtStack(
  m: TvDevice,
  origin: string,
  appId: string,
  settleMs = 3000
): Promise<void> {
  await m.stopApp({ appId })
  await m.openLink({ link: tvServerLink(new URL(origin).origin) })
  await new Promise(resolve => setTimeout(resolve, settleMs))
  await m.killApp({ appId })
  await m.launchApp({ appId })
}
