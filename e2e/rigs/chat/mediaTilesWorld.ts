/**
 * The media tile scenarios' people, conversations and synthetic media: the
 * `web-chat` world, whose reader is the coach (A). The other members are
 * chat engines, which write and draw nothing.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import jpeg from 'jpeg-js'
import WebSocket from 'ws'

import type { OutgoingFile } from '../../../src/app/chat/engine/send'
import type { TeamStationClient } from '../../../src/common/api'
import {
  GameSocket,
  type WebSocketConstructor
} from '../../../src/common/gameSocket'
import { asUserId } from '../../../src/common/userId'
import type { SeedTablePerson } from '../../../src/test/chatSeedTable'
import type { HarnessContext } from '../../core/spec'
import { encode, runFfmpeg } from '../../core/video'
import { glyph } from '../streaming/syntheticFrames'
import {
  authenticatedActor,
  type ChatLinkFixture,
  providerFor
} from './messageLinkFixture'

/** Who does what: A reads and writes in the app, the others are engines. */
const ROLES = {
  /** The reader, in the app under test. */
  A: 'hawksCoach',
  /** The other member of most conversations. */
  B: 'hawksSongs',
  /** A third member: holds the locked history, and is blocked at the end. */
  C: 'hawksAdmin',
  /** Gives and takes A's leave to post in the division's announcements. */
  S: 'divisionAdmin',
  /** Two people who are in none of the conversations. */
  X: 'leagueAdmin',
  Y: 'guardian'
} as const
export type Person = keyof typeof ROLES

export type Provider = Awaited<ReturnType<typeof providerFor>>

export interface MediaWorld {
  f: ChatLinkFixture
  people: Record<Person, SeedTablePerson>
  /** The division and its announcements, where only its staff may post. */
  division: string
  announcements: string
  /** A person's chat engine, started once. */
  engine: (person: Person) => Promise<Provider>
  /** Ends a person's engine; `engine` then starts another. */
  leave: (person: Person) => Promise<void>
  /** A person's own signed-in API client. */
  client: (person: Person) => Promise<TeamStationClient>
  /** A's conversation with these people, listed by each of their engines. */
  room: (people: Person[]) => Promise<string>
  /** Connects `person`, who types until the answered function is called. */
  typist: (
    person: Person,
    conversationId: string
  ) => Promise<{ start: () => void; stop: () => void }>
  stop: () => Promise<void>
}

/** Opens `conversationId` in an engine as soon as its list holds it. */
export async function openIn(
  provider: Provider,
  conversationId: string
): Promise<void> {
  const deadline = Date.now() + 30000
  while (
    !provider.engine.conversations().some(room => room.id === conversationId)
  ) {
    assert(Date.now() < deadline, 'The engine must list the conversation')
    await provider.engine.refresh()
    await delay(250)
  }
  await provider.engine.open(conversationId)
}

export async function mediaWorld(ctx: HarnessContext): Promise<MediaWorld> {
  const world = await ctx.fixture('web-chat')
  const keysDir = join(ctx.runDir, 'chat-keys-' + randomUUID().slice(0, 8))
  mkdirSync(keysDir, { recursive: true, mode: 0o700 })
  const person = (role: string): SeedTablePerson => {
    const account = world.accounts[role]
    assert(account != null, `the web-chat world has no ${role}`)
    return {
      userId: asUserId(account.userId),
      name: account.displayName,
      email: account.email,
      password: account.password
    }
  }
  const people: Record<Person, SeedTablePerson> = {
    A: person(ROLES.A),
    B: person(ROLES.B),
    C: person(ROLES.C),
    S: person(ROLES.S),
    X: person(ROLES.X),
    Y: person(ROLES.Y)
  }
  const { hawksMembers, divisionAnnouncements, division } = world.ids
  assert(
    hawksMembers != null && divisionAnnouncements != null && division != null
  )
  const account = (
    actor: Person,
    conversationId?: string
  ): { fixture: ChatLinkFixture; as: ChatLinkFixture['observer'] } => ({
    fixture:
      conversationId == null ? f : { ...f, conversationId, people: f.people },
    as: { actor, keyFile: join(keysDir, actor + '.json') }
  })
  const f: ChatLinkFixture = {
    origin: ctx.stack.origin,
    people,
    keysDir,
    observer: { actor: 'A', keyFile: join(keysDir, 'A.json') },
    sender: { actor: 'B', keyFile: join(keysDir, 'B.json') },
    conversationId: hawksMembers
  }
  const engines = new Map<Person, Promise<Provider>>()
  const typists = new Set<() => void>()
  const clients = new Map<Person, ReturnType<typeof authenticatedActor>>()
  const signedIn = async (
    person: Person
  ): ReturnType<typeof authenticatedActor> => {
    let made = clients.get(person)
    if (made == null) {
      const { fixture, as } = account(person)
      made = authenticatedActor(fixture, as, 'provider')
      clients.set(person, made)
    }
    return await made
  }
  const engine = async (person: Person): Promise<Provider> => {
    let made = engines.get(person)
    if (made == null) {
      // The division's administrator is on no team, so opens the announcements.
      const { fixture, as } = account(
        person,
        person === 'S' ? divisionAnnouncements : undefined
      )
      made = providerFor(fixture, as)
      engines.set(person, made)
    }
    return await made
  }
  const leave = async (person: Person): Promise<void> => {
    const provider = engines.get(person)
    engines.delete(person)
    if (provider == null) return
    const { engine: running } = await provider
    running.stop()
    await running.idle()
  }
  return {
    f,
    people,
    division,
    announcements: divisionAnnouncements,
    engine,
    leave,
    client: async person => (await signedIn(person)).client,
    room: async others => {
      const { client } = await signedIn('A')
      const made = await client.createDm(others.map(id => people[id].userId))
      for (const person of ['A' as const, ...others])
        await openIn(await engine(person), made.id)
      return made.id
    },
    typist: async (person, conversationId) => {
      const { token } = await signedIn(person)
      const socket = new GameSocket({
        baseUrl: f.origin + '/api/v1',
        token,
        WebSocketImpl: WebSocket as unknown as WebSocketConstructor
      })
      const stopHearing = socket.onChat(() => undefined)
      const deadline = Date.now() + 15000
      while (!socket.connected) {
        assert(Date.now() < deadline, 'The typing socket must connect')
        await delay(100)
      }
      let timer: ReturnType<typeof setInterval> | undefined
      const close = (): void => {
        clearInterval(timer)
        stopHearing()
        socket.close()
        typists.delete(close)
      }
      typists.add(close)
      return {
        start: () => {
          socket.sendTyping(conversationId)
          timer = setInterval(() => {
            socket.sendTyping(conversationId)
          }, 500)
        },
        stop: close
      }
    },
    stop: async () => {
      for (const close of [...typists]) close()
      for (const person of [...engines.keys()])
        await leave(person).catch(() => undefined)
    }
  }
}

/** A generated photo: bands of colour, wide or tall, no picture of anybody. */
export function photo(
  fileName: string,
  width: number,
  height: number,
  hue: number
): OutgoingFile {
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4
      const square = (Math.floor(x / 40) + Math.floor(y / 40)) % 2 === 0
      data[at] = square ? hue : 255 - hue
      data[at + 1] = Math.round((255 * x) / width)
      data[at + 2] = Math.round((255 * y) / height)
      data[at + 3] = 255
    }
  return {
    fileName,
    contentType: 'image/jpeg',
    width,
    height,
    bytes: new Uint8Array(jpeg.encode({ data, width, height }, 85).data)
  }
}

/** Six seconds of moving colour with a tone, as H.264 and AAC. */
export async function practiceClip(ctx: HarnessContext): Promise<OutgoingFile> {
  const silent = ctx.artifact('practice-silent.mp4')
  const clip = ctx.artifact('practice-clip.mp4')
  encode(
    Array.from({ length: 60 }, (_, frame) => ({
      image: photo('frame.jpg', 640, 360, frame * 4).bytes,
      at: frame / 10
    })),
    silent,
    ctx.artifact('clip-frames')
  )
  await runFfmpeg([
    ...['-y', '-loglevel', 'error', '-i', silent],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'],
    ...['-c:v', 'copy', '-c:a', 'aac', '-b:a', '64k', '-shortest', clip]
  ])
  return {
    fileName: 'practice-clip.mp4',
    contentType: 'video/mp4',
    width: 640,
    height: 360,
    bytes: new Uint8Array(readFileSync(clip))
  }
}

/** Its running time to the tenth, white in a dark band across a frame. */
function burnTime(data: Buffer, width: number, tenths: number): void {
  const words = `00:00:${String(Math.floor(tenths / 10)).padStart(2, '0')}.${tenths % 10}`
  const scale = 9
  const [left, top] = [40, 140]
  const paint = (x: number, y: number, value: number): void => {
    data.fill(value, (y * width + x) * 4, (y * width + x) * 4 + 3)
  }
  for (let y = top - 30; y < top + 7 * scale + 30; y++)
    for (let x = 0; x < width; x++) paint(x, y, 16)
  Array.from(words).forEach((char, index) => {
    const bits = glyph(char)
    for (let y = 0; y < 7 * scale; y++)
      for (let x = 0; x < 5 * scale; x++)
        if (bits[Math.floor(y / scale) * 5 + Math.floor(x / scale)] === '1')
          paint(left + index * 6 * scale + x, top + y, 255)
  })
}

/**
 * Six seconds whose frames say their time, with a tone and one key frame, at 0.
 * Padded to some 1.5 MB: a poster is told from it by its size.
 */
export async function timedClip(ctx: HarnessContext): Promise<OutgoingFile> {
  const [width, height] = [640, 360]
  const silent = ctx.artifact('timed-silent.mp4')
  const path = ctx.artifact('timed-clip.mp4')
  encode(
    Array.from({ length: 60 }, (_, tenths) => {
      const data = Buffer.from(
        jpeg.decode(photo('frame.jpg', width, height, tenths * 4).bytes).data
      )
      burnTime(data, width, tenths)
      return {
        image: new Uint8Array(jpeg.encode({ data, width, height }, 92).data),
        at: tenths / 10
      }
    }),
    silent,
    ctx.artifact('timed-frames')
  )
  await runFfmpeg([
    ...['-y', '-loglevel', 'error', '-i', silent],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'],
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
    ...['-b:v', '2M', '-minrate', '2M', '-maxrate', '2M', '-bufsize', '2M'],
    ...['-x264-params', 'nal-hrd=cbr', '-g', '300', '-sc_threshold', '0'],
    ...['-c:a', 'aac', '-b:a', '64k', '-shortest', path]
  ])
  return {
    fileName: 'practice-clip.mp4',
    contentType: 'video/mp4',
    width,
    height,
    bytes: new Uint8Array(readFileSync(path))
  }
}

export function textFile(fileName: string): OutgoingFile {
  return {
    fileName,
    contentType: 'text/plain',
    bytes: new TextEncoder().encode('Bring the lineup sheet to practice.\n')
  }
}

export const LONG =
  'Practice moves to the far field on Thursday. Bring both helmets, the green bases and enough water for everybody. '.repeat(
    5
  )
