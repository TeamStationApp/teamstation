/* eslint-disable @typescript-eslint/prefer-optional-chain -- Serialized browser callbacks cannot capture Sucrase's generated helper functions. */
import { createHash, randomBytes } from 'node:crypto'

import { expect } from 'chai'
import { PNG } from 'pngjs'

import { makeId } from '../../../src/common/ids'
import type { FixtureManifest } from '../../core/fixtures'
import { isWaitTimeout } from '../../core/masonPage'
import { readJson } from '../../core/readback'
import type { HarnessContext } from '../../core/spec'
import type { Web } from '../../core/webReads'
import { contains, control, open } from './groupPages'

/**
 * The display names pass's navigation and page reads, on the
 * `display-names` world: where each screen is, and what its names, lines,
 * tiles and pictures read. Reads only, through the session's `web`; taps go
 * through Mason's steps.
 */

/**
 * How long a screen is left alone, in ms, once its text shows: for what it
 * draws after its text (a picture's element among them) to be in the page.
 */
const QUIET_MS = 500

/** How long, in ms, the pictures on screen get to load. */
const PICTURES_MS = 10000

/**
 * Whether every picture shown on screen has loaded, or with `listing` the
 * address of each that has not: an image not complete with a width, or a
 * `url()` background whose picture, loaded again through an image of the
 * page's own (kept on `window` between reads), is not. What is hidden or
 * off screen is left out, as `picturesOf` leaves it out.
 */
function unloadedPictures(listing: boolean): boolean | string[] {
  if (!('e2ePictures' in window)) Object.assign(window, { e2ePictures: {} })
  const preloads = (
    window as unknown as { e2ePictures: Record<string, HTMLImageElement> }
  ).e2ePictures
  const loaded = (image: HTMLImageElement): boolean =>
    image.complete && image.naturalWidth > 0
  const pattern = /url\(\s*["']?([^"')]+)["']?\s*\)/g
  const nodes = Array.from(document.querySelectorAll<HTMLElement>('body *'))
  const waiting: string[] = []
  for (const node of nodes) {
    const box = node.getBoundingClientRect()
    if (
      box.width <= 0 ||
      box.height <= 0 ||
      box.bottom <= 0 ||
      box.right <= 0 ||
      box.top >= innerHeight ||
      box.left >= innerWidth ||
      !node.checkVisibility()
    )
      continue
    if (node.tagName === 'IMG' && !loaded(node as HTMLImageElement))
      waiting.push((node as HTMLImageElement).src)
    const background = getComputedStyle(node).backgroundImage
    for (const found of Array.from(background.matchAll(pattern))) {
      const address = found[1]
      if (preloads[address] === undefined) {
        const image = document.createElement('img')
        image.src = address
        preloads[address] = image
      }
      if (!loaded(preloads[address])) waiting.push(address)
    }
  }
  return listing ? waiting : waiting.length === 0
}

/**
 * Leaves the screen alone for QUIET_MS, for what it draws after its text to
 * be in the page, then waits up to PICTURES_MS, through `web`, for every
 * picture shown on it to load (`unloadedPictures`), failing with the
 * addresses of those that did not.
 */
async function settle(web: Web): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, QUIET_MS))
  try {
    await web.web.waitFor(unloadedPictures, { timeout: PICTURES_MS }, false)
  } catch (error) {
    if (!isWaitTimeout(error) || error.lastError !== undefined) throw error
    const waiting = (await web.web.evaluate(unloadedPictures, true)) as string[]
    if (waiting.length > 0)
      expect.fail(
        `pictures shown that did not load within ${PICTURES_MS} ms: ${waiting.join(', ')}`
      )
  }
}

/** The world's screens, by what the legacy pass called them. */
export function screens(world: FixtureManifest): Record<string, string> {
  const { ids } = world
  return {
    leaguePeople: `/groups/league/${ids.leagueA}?tab=people`,
    hawks: `/teams/${ids.teamA}?tab=team`,
    owls: `/teams/${ids.owls}?tab=team`,
    division: `/groups/division/${ids.divisionA}?tab=teams`,
    divisionPeople: `/groups/division/${ids.divisionA}?tab=people`,
    tournamentOrgs: `/groups/division/${ids.divisionB}?tab=orgs`,
    tournamentTeams: `/groups/division/${ids.divisionB}?tab=teams`,
    practice: `/games/${ids.practice}?tab=info`
  }
}

/** A group's whole name in this world. */
export function named(world: FixtureManifest, name: string): string {
  return `${name} ${world.nonce}`
}

/**
 * Opens a chat screen at `path`, answering chat's one question of whether
 * its reader is 18 or older when it asks, waits for `ready` on it, then
 * settles it (`settle`): 500 ms, then up to 10 s for its pictures to load.
 */
export async function openChat(
  ctx: HarnessContext,
  web: Web,
  path: string,
  ready: string
): Promise<void> {
  await web.m.openLink({ link: `${ctx.stack.origin}${path}` })
  await web.web.waitFor(
    (wanted: string) => {
      const body = document.body.innerText
      return body.includes('18 or Older') || body.includes(wanted)
    },
    { timeout: 30000 },
    ready
  )
  if (
    await web.web.evaluate(() =>
      document.body.innerText.includes('18 or Older')
    )
  )
    await web.m.tapOn({ text: 'I’m 18 or Older', timeout: 15000 })
  await contains(web, ready)
  await settle(web)
}

/** The new-message picker, with `query` typed in its Name field. */
export async function openPicker(
  ctx: HarnessContext,
  web: Web,
  query: string
): Promise<void> {
  await openChat(ctx, web, '/chat/new', 'Start conversation')
  const field = '[aria-label="Name"]:is(input, textarea)'
  await web.m.tapOn({ css: field, timeout: 15000 })
  await web.m.inputText({ text: query, css: field })
}

/**
 * Opens `path` and waits for `text`, then settles it (`settle`): 500 ms,
 * then up to 10 s for every picture shown on it to load.
 */
export async function openSettled(
  ctx: HarnessContext,
  web: Web,
  path: string,
  text: string
): Promise<void> {
  await open(ctx, web, path, text)
  await settle(web)
}

/** The text of every leaf that holds `text`. */
export async function leavesWith(web: Web, text: string): Promise<string[]> {
  return await web.web.evaluate(
    (wanted: string) =>
      Array.from(document.querySelectorAll<HTMLElement>('body *'))
        .filter(
          node =>
            node.children.length === 0 &&
            node.textContent !== null &&
            node.textContent.includes(wanted)
        )
        .map(node => String(node.textContent)),
    text
  )
}

/** How many leaves read exactly `text`. */
export async function leavesReading(web: Web, text: string): Promise<number> {
  return (await leavesWith(web, text)).filter(leaf => leaf === text).length
}

/**
 * The background of every tile whose letters are `letters`, within `within`
 * (a CSS selector) when it is given.
 */
export async function tilesOf(
  web: Web,
  letters: string,
  within = 'body'
): Promise<string[]> {
  return await web.web.evaluate(
    (wanted: string, scope: string) =>
      Array.from(document.querySelectorAll<HTMLElement>(`${scope} *`))
        .filter(
          node => node.children.length === 0 && node.textContent === wanted
        )
        .map(node =>
          node.parentElement == null
            ? ''
            : getComputedStyle(node.parentElement).backgroundColor
        ),
    letters,
    within
  )
}

/**
 * Every picture shown on screen whose address holds `name`, within `within`
 * (a CSS selector): an image's source, or a background React Native Web
 * draws one with. What is hidden or off screen is left out.
 */
export async function picturesOf(
  web: Web,
  name: string,
  within = 'body'
): Promise<string[]> {
  return await web.web.evaluate(
    (wanted: string, scope: string) =>
      Array.from(document.querySelectorAll<HTMLElement>(`${scope} *`))
        .filter(node => {
          const box = node.getBoundingClientRect()
          return (
            node.checkVisibility() &&
            box.width > 0 &&
            box.height > 0 &&
            box.bottom > 0 &&
            box.right > 0 &&
            box.top < innerHeight &&
            box.left < innerWidth
          )
        })
        .flatMap(node => [
          node instanceof HTMLImageElement ? node.src : '',
          getComputedStyle(node).backgroundImage
        ])
        .filter(address => address.includes(wanted)),
    name,
    within
  )
}

/**
 * What the tile beside a name shows: in the row holding the leaf that reads
 * exactly `name` on screen, its pictures whose address holds `picture`, and
 * any letters drawn in it. The row is the nearest box round the name that
 * holds a tile level with it, a picture or letters: the name's own box
 * often holds the name alone, and its column a line under it too, with the
 * tile beside them both. A tile in another row, above or below, is never
 * this row's.
 */
export async function tileBeside(
  web: Web,
  name: string,
  picture: string
): Promise<{ pictures: string[]; letters: string[] }> {
  return await web.web.evaluate(
    (wanted: string, address: string) => {
      const leaf = Array.from(
        document.querySelectorAll<HTMLElement>('body *')
      ).find(node => {
        const box = node.getBoundingClientRect()
        return (
          node.children.length === 0 &&
          node.textContent === wanted &&
          node.checkVisibility() &&
          box.width > 0 &&
          box.top >= 0 &&
          box.top < innerHeight
        )
      })
      if (leaf === undefined) return { pictures: [], letters: [] }
      const band = leaf.getBoundingClientRect()
      const level = (node: HTMLElement): boolean => {
        const box = node.getBoundingClientRect()
        return box.height > 0 && box.bottom > band.top && box.top < band.bottom
      }
      const sources = (node: HTMLElement): string[] =>
        [
          node instanceof HTMLImageElement ? node.src : '',
          getComputedStyle(node).backgroundImage
        ].filter(source => source !== '' && source !== 'none')
      const lettered = (node: HTMLElement): boolean =>
        node !== leaf &&
        node.children.length === 0 &&
        /^[A-Z]{1,2}$/.test(String(node.textContent))
      let row = leaf.parentElement
      while (row !== null && row !== document.body) {
        const inside = Array.from(
          row.querySelectorAll<HTMLElement>('*')
        ).filter(level)
        if (inside.some(node => sources(node).length > 0 || lettered(node)))
          return {
            pictures: inside
              .flatMap(sources)
              .filter(source => source.includes(address)),
            letters: inside
              .filter(lettered)
              .map(node => String(node.textContent))
          }
        row = row.parentElement
      }
      return { pictures: [], letters: [] }
    },
    name,
    picture
  )
}

/**
 * The row of the leaf reading exactly `name`: up to the first box holding
 * more than the name, so its affiliation line is in it.
 */
export async function rowOf(web: Web, name: string): Promise<string> {
  return await web.web.evaluate((wanted: string) => {
    const leaf = Array.from(
      document.querySelectorAll<HTMLElement>('body *')
    ).find(node => node.children.length === 0 && node.textContent === wanted)
    let box = leaf == null ? null : leaf.parentElement
    while (box !== null && box.textContent === wanted) box = box.parentElement
    return box === null ? '' : String(box.textContent)
  }, name)
}

/** A square picture of one colour, as a PNG's bytes. */
export function plainPicture(size = 256): Buffer {
  const png = new PNG({ width: size, height: size })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 21
    png.data[i + 1] = 101
    png.data[i + 2] = 192
    png.data[i + 3] = 255
  }
  return PNG.sync.write(png)
}

/**
 * Gives the league a picture as its administrator would, through the API's
 * own upload, which stores it in the stack's media store: a seed cannot.
 * Answers the last part of where it is stored, which every address the app
 * draws it from holds.
 */
export async function giveLeaguePicture(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<string> {
  const db = control(ctx)
  const token = randomBytes(32).toString('base64url')
  await db.sql(
    `insert into auth_sessions (id, user_id, token_hash, user_agent, expires_at)
       values ($1, $2, $3, 'e2e setup', now() + interval '1 hour')`,
    [
      makeId('authSession'),
      world.accounts.leagueAdmin.userId,
      createHash('sha256').update(token).digest('hex')
    ]
  )
  await readJson(
    ctx.stack.origin,
    `/api/v1/groups/league/${world.ids.leagueA}`,
    {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        picture: {
          image: {
            contentType: 'image/png',
            base64: plainPicture().toString('base64')
          }
        }
      })
    }
  )
  const { rows } = await db.sql('select logo_path from leagues where id = $1', [
    world.ids.leagueA
  ])
  const found = rows[0]?.logo_path
  const stored = typeof found === 'string' ? found : ''
  if (stored === '') throw new Error('the league’s picture was not stored')
  return stored.split('/').filter(Boolean).pop()!
}
