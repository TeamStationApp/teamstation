import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { baseline } from '../../../core/baselines'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  apiGet,
  BROWSER_CHAT_SPEC,
  type ChatWorld,
  chatWorld,
  type Device,
  type Devices,
  go,
  notNow,
  openChat,
  pause,
  press,
  pressText,
  send,
  tapFirst,
  typeInto,
  until,
  untilInChat,
  waitForText,
  withDevices
} from '../browser-chat/browserChat'
import { parkedBeforeChatAge } from '../history-recovery/recoveryBrowsers'

/**
 * What every person in a browser run can read, recorded and compared: the
 * check that history still opens, unchanged, when it is read again. Each
 * device reads every chat its person is in as the screen shows it: each
 * message's words, each attachment's name, "History is locked" and the
 * like. Lines that change only because somebody read something (read
 * receipts, unread counts, typing) are left out. It also reads the safety
 * number with every member of a direct message and with one member of each
 * other chat. Every device is read until two passes agree.
 */

type History = Record<string, Record<string, string[]>>

// A delivery tick (✓ or ✓✓) may lead any of these.
const VOLATILE = [
  /^✓*\s*Seen by/,
  /^✓*\s*Read by/,
  /^\d+ unread/,
  /typing/i,
  /^✓*\s*Sent$/,
  /^✓*\s*Delivered$/,
  // Linking devices, not history: a device that is not linked shows a new
  // code each time it opens, and a linked one the request's time.
  /^\d{3} \d{3}$/,
  /^(Web|iOS|Android) · \d{1,2}\/\d{1,2}\/\d{4}, /,
  // A message's time, which turns from "11:04 PM" to "Fri" once its day has
  // passed: two passes either side of midnight read the same history.
  /^\d{1,2}:\d{2}\s?[AP]M$/,
  /^(Yesterday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/
]

async function settledText(device: Device): Promise<string[]> {
  let last = ''
  let stableSince = Date.now()
  const end = Date.now() + 20000
  while (Date.now() < end) {
    const now = await device.page.evaluate(() => document.body.innerText)
    // A chat still opening has not settled, however long it shows that.
    if (now.includes('Opening chat…') || now.includes('Loading…')) {
      last = now
      stableSince = Date.now()
    } else if (now !== last) {
      last = now
      stableSince = Date.now()
    } else if (Date.now() - stableSince > 1500) {
      break
    }
    await pause(250)
  }
  // No ?? or ?. in a page function.
  const labels = await device.page.$$eval('[aria-label^="Open "]', nodes =>
    nodes
      .map(node => node.getAttribute('aria-label'))
      .filter((label): label is string => label !== null)
  )
  return [
    ...last
      .split('\n')
      .map(line => line.trim())
      .filter(line => line !== '' && !VOLATILE.some(rule => rule.test(line))),
    ...labels
  ]
}

async function safetyNumber(
  devices: Devices,
  device: Device,
  conversationId: string,
  name: string
): Promise<string> {
  await go(devices, device, `/chat/${conversationId}/members`)
  // Another device of this person asking to link puts its prompt over the
  // page; reading history answers nothing, so it is put off with Later.
  if (
    (await device.page.$('[data-testid="chat-device-approval-prompt"]')) != null
  ) {
    await pressText(device, 'Later')
    await until(
      'the approval prompt to go',
      async () =>
        (await device.page.$('[data-testid="chat-device-approval-prompt"]')) ==
        null
    )
  }
  // The row on the scene on top: a covered scene stays mounted beneath it.
  const row = `[aria-label^="Safety words with ${name}, "]`
  // The members list loads after the page: wait for the row, up to a while.
  const present = await until(
    `${name}'s row`,
    async () => (await device.page.$(row)) != null,
    15000
  ).catch(() => false)
  if (!present) return `${name}: no button`
  const top = `[data-scene-role="top"] ${row}`
  await tapFirst(device, (await device.page.$(top)) == null ? row : top)
  // Wait for the member row to go before reading the safety grid.
  await until(
    `the member row for ${name} to give way`,
    async () => (await device.page.$(top)) == null,
    30000
  )
  // The screen settles on the words, or on why there are none: somebody
  // who has not set up chat, or a number that cannot be loaded.
  const read = await until(
    `the safety words with ${name}`,
    async () =>
      await device.page.evaluate(
        (label: string, who: string) => {
          const grid = document.querySelector(`[aria-label="${label}"]`)
          if (grid !== null && grid.children.length > 0) {
            return [...grid.children].map(cell => cell.textContent).join(' ')
          }
          const text = document.body.innerText
          for (const why of [
            `${who} has not set up chat yet.`,
            'Chat could not be opened.'
          ]) {
            if (text.includes(why)) return why
          }
          return null
        },
        `Safety words with ${name}`,
        name
      ),
    30000
  )
  return `${name}: ${read.replace(/\s+/g, ' ').trim()}`
}

async function readDevice(
  devices: Devices,
  device: Device
): Promise<Record<string, string[]>> {
  await go(devices, device, '/chat')
  const chats = (await apiGet(device, '/chat/conversations')).body as
    Array<{ id: string; title: string; kind: string }> | undefined
  if (!Array.isArray(chats)) return { '': ['signed out'] }
  const read: Record<string, string[]> = {}
  for (const chat of [...chats].sort((a, b) => a.id.localeCompare(b.id))) {
    // The app reloads itself when a device's chat keys change, which can
    // land in the middle of a read: the whole chat is read again then.
    const readChat = async (): Promise<string[]> => {
      await go(devices, device, `/chat/${chat.id}`)
      const lines = await settledText(device)
      const members = ((
        await apiGet(device, `/chat/conversations/${chat.id}/members`)
      ).body ?? []) as Array<{ shortName: string; userId: string }>
      const me = (await apiGet(device, '/auth/me')).body as
        { id?: string } | undefined
      const others = members
        .filter(member => String(member.userId) !== String(me?.id))
        .map(member => member.shortName)
        .sort()
      for (const name of chat.kind === 'dm' ? others : others.slice(0, 1)) {
        lines.push(await safetyNumber(devices, device, chat.id, name))
      }
      return lines
    }
    let lines: string[] | undefined
    for (let attempt = 1; lines == null; attempt++) {
      try {
        lines = await readChat()
      } catch (error) {
        if (attempt === 3 || !String(error).includes('detached')) throw error
      }
    }
    read[`${chat.kind} ${chat.title}`] = lines
  }
  return read
}

async function readAll(devices: Devices, readers: Device[]): Promise<History> {
  const history: History = {}
  for (const device of readers) {
    history[device.key] = await readDevice(devices, device)
  }
  return history
}

/** Each chat two readings disagree on, with its first differing line. */
function differences(was: History, now: History): string[] {
  const found: string[] = []
  for (const profile of new Set([...Object.keys(was), ...Object.keys(now)])) {
    const chats = new Set([
      ...Object.keys(was[profile] ?? {}),
      ...Object.keys(now[profile] ?? {})
    ])
    for (const chat of chats) {
      const before = was[profile]?.[chat] ?? []
      const after = now[profile]?.[chat] ?? []
      let i = 0
      while (
        i < Math.max(before.length, after.length) &&
        before[i] === after[i]
      ) {
        i++
      }
      if (i === Math.max(before.length, after.length)) continue
      found.push(
        `${profile} / ${chat}: "${before[i] ?? ''}" then "${after[i] ?? ''}"`
      )
    }
  }
  return found
}

/**
 * Every device read until two passes in a row agree. Reading opens the app
 * as each person, and an open app grants the history to members' devices
 * that lack it, so a first pass can find "History is locked" that the
 * second does not.
 */
async function settledHistory(
  devices: Devices,
  readers: Device[],
  log: string[]
): Promise<History> {
  let last = await readAll(devices, readers)
  for (let pass = 2; pass <= 4; pass++) {
    const history = await readAll(devices, readers)
    const changed = differences(last, history)
    if (changed.length === 0) return history
    log.push(`Pass ${pass} read differently; reading again:`)
    for (const line of changed.slice(0, 10)) log.push(`  ${line}`)
    last = history
  }
  throw new Error('The history never settled in four passes')
}

/**
 * History for the readers to read: a team chat with a reply in it, and a
 * direct message, written from the people's own browsers.
 */
async function writeHistory(
  devices: Devices,
  world: ChatWorld
): Promise<Device[]> {
  const coach = await devices.device('Hc')
  await openChat(devices, coach, world.hawksMembers)
  await send(coach, 'Practice is at the north field')
  const parent = await devices.device('B')
  await openChat(devices, parent, world.hawksMembers)
  await waitForText(parent, 'Practice is at the north field')
  await send(parent, 'We will bring the water')
  await waitForText(coach, 'We will bring the water')
  const eagles = await devices.device('Ec')
  await go(devices, eagles, '/chat')
  await pressText(eagles, 'New message')
  await typeInto(eagles, 'Name', 'Drew')
  await press(eagles, 'Pick Drew Dalton')
  await pressText(eagles, 'Start conversation')
  await untilInChat(eagles)
  await notNow(eagles)
  await send(eagles, 'Ec to D2: practice moved')
  const other = await devices.device('D2')
  await openChat(devices, other, 'Eddie C')
  await waitForText(other, 'Ec to D2: practice moved')
  return [coach, parent, eagles, other]
}

/**
 * The history the run's people wrote reads the same on every device when it
 * is read again after `between`: recorded, then compared, and the last
 * reader's chat that holds the checkpoint's message opened for it.
 */
async function readsTheSameAfter(
  ctx: HarnessContext,
  between: () => Promise<void>
): Promise<void> {
  const world = await chatWorld(ctx)
  await withDevices(ctx, world, 'history', async devices => {
    const readers = await writeHistory(devices, world)
    const log: string[] = []
    const recorded = await settledHistory(devices, readers, log)
    writeFileSync(
      ctx.artifact('history.json'),
      JSON.stringify(recorded, null, 2)
    )
    await between()
    const again = await settledHistory(devices, readers, log)
    const changed = differences(recorded, again)
    writeFileSync(ctx.artifact('history.log'), log.join('\n') + '\n')
    assert.deepEqual(
      changed,
      [],
      `${changed.length} chats read differently:\n  ${changed.join('\n  ')}`
    )
    const chats = Object.values(recorded).reduce(
      (sum, read) => sum + Object.keys(read).length,
      0
    )
    writeFileSync(
      ctx.artifact('history.txt'),
      `every chat reads the same: ${Object.keys(recorded).length} devices, ${chats} chats\n`
    )
    // Each read ends on a chat's safety number: open the chat that holds
    // the checkpoint's message first.
    const last = readers[readers.length - 1]
    const shown = 'Ec to D2: practice moved'
    const lastChats = ((await apiGet(last, '/chat/conversations')).body ??
      []) as Array<{ id: string }>
    let opened = false
    for (const chat of lastChats) {
      await go(devices, last, `/chat/${chat.id}`)
      if ((await settledText(last)).some(line => line.includes(shown))) {
        opened = true
        break
      }
    }
    assert(opened, `no chat of the last reader shows “${shown}”`)
    await ctx.checkpoint('read-again', { expect: [{ text: shown }] }, last.m)
  })
}

/** Read again after the stack's API restarts. */
async function readsTheSameAgain(ctx: HarnessContext): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('needs the stack’s control route to restart its API')
  await readsTheSameAfter(ctx, async () => {
    await control.restartApi()
  })
}

/**
 * Written on another build, read on this one: the pinned baseline's web
 * build and API, made on the stack and served while the history is
 * written, then the stack's own, with the same database and browsers.
 */
async function madeByOneBuild(ctx: HarnessContext): Promise<void> {
  parkedBeforeChatAge()
  const builds = ctx.stack.builds
  await builds.build('other', {
    ref: baseline('chat-history-before-recovery'),
    api: true
  })
  await builds.serve({ web: 'other', api: 'other' })
  await readsTheSameAfter(ctx, async () => {
    await builds.serve({ web: 'current', api: 'current' })
  })
}

export default defineHarness({
  ...BROWSER_CHAT_SPEC,
  id: 'messaging/chat-history/history-reads-the-same',
  // It restarts the stack's API, and serves another build on the stack
  // (`stack-builds`), which no other scenario may share.
  exclusive: true,
  services: ['stack-builds'],
  title:
    'Every chat a person can read reads the same, word for word and safety number for safety number, when read again',
  covers: [
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/ChatInfoScreen.tsx',
    'src/app/chat/engine/**',
    'src/common/chatCrypto/**'
  ],
  // A cold stack build may take BUILD_TIMEOUT_MS (25 min); the sweep's ceiling, 3 × minutes, covers it and the scenario.
  minutes: 13,
  scenarios: {
    'every-chat-reads-the-same-after-a-restart': readsTheSameAgain,
    // The legacy check recorded on one build and compared on the next.
    'history-made-by-one-build-opens-on-another': madeByOneBuild
  }
})
