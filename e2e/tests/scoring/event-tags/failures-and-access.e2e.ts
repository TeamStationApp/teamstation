import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { tagTargets } from '../../../../src/common/eventTags'
import { signedOutUnlessAs } from '../../../core/accountSession'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { stackSql } from '../../../rigs/coach/coachApp'
import {
  apiAs,
  centre,
  type Node,
  openPhoneScorer,
  scorePath,
  sleep,
  until
} from '../../../rigs/scoring/phoneScorer'
import { tapPoint } from '../../../rigs/tapPoint'

/** The tag editor's text field, by its label. */
const NEW_TAG = { id: 'New tag', name: 'New tag' }

/**
 * Event tags when the server says no, or is slow, in Safari and in the app
 * on an iPhone (`event-tags`'s `edge` game):
 *
 * - a tag saved on an event the server no longer holds closes the editor
 *   and says so; once the event is back, the tag is saved by the held
 *   queue's Try Again, in Safari as in the app;
 * - a slow save cannot close an editor opened on another event since;
 * - after switching game and account, an old account's slow save neither
 *   closes the new editor nor reaches the new account's recent tags, which
 *   stay its own; signing out let it go (the app's Sign Out? says unsent
 *   changes are lost, and the old session is over), so it never lands;
 * - a member who may only read sees scoring read-only and cannot tag.
 *
 * The event is taken away and put back on the stack's database; a save is
 * held by the stack's fault server delaying the game's tag route. Nothing
 * in the app is a hook.
 */

/** Ids go into the backup table's statements as literals; these are safe. */
function safeId(id: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Unsafe id ${id}`)
  return id
}

/** How long the fault server holds a held tag save. */
const HELD_MS = 20000
/**
 * How long it holds the save made before the account switch: the fault
 * server's most, so the sign-out is over before the save is let through.
 */
const SWITCH_HELD_MS = 60000

async function edges(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('event-tags')
  const game = safeId(world.ids.edge)
  const home = world.ids.edgeHome
  const backup = `e2e_dropped_${safeId(world.nonce)}`
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes to hold a save')
  const { client } = await apiAs(ctx, world.accounts.scorer)
  const other = await apiAs(ctx, world.accounts.admin)
  const app = await openPhoneScorer(ctx, 'scorer')
  const { m, browser } = app
  const name = browser ? 'safari' : 'native'
  const report: string[] = []
  const log = (line: string): void => {
    report.push(line)
  }
  let dropped = false
  const fixture = {
    /** Takes the struck-out batter's play away, keeping it to put back. */
    drop: async () => {
      await stackSql(
        ctx,
        `create table ${backup} as select * from events where "gameId" = '${game}' and "atBatIndex" = 0`
      )
      await stackSql(
        ctx,
        `delete from events where "gameId" = $1 and "atBatIndex" = 0`,
        [game]
      )
      dropped = true
    },
    restore: async () => {
      if (!dropped) return
      // events has generated columns ("atBatIndex" among them), which an
      // insert may not name: copy back only the stored ones.
      await stackSql(
        ctx,
        `do $$declare cols text; begin select string_agg(quote_ident(attname), ', ' order by attnum) into cols from pg_attribute where attrelid = 'events'::regclass and attnum > 0 and not attisdropped and attgenerated = ''; execute format('insert into events (%s) select %s from ${backup}', cols, cols); end$$`
      )
      await stackSql(ctx, `drop table ${backup}`)
      dropped = false
    },
    lock: async (ms = HELD_MS) => {
      await control.call('PUT', 'delay', {
        prefix: `/api/v1/games/${game}/tags`,
        ms
      })
    },
    release: async () => {
      await control.call('PUT', 'delay', null)
    }
  }
  const nodes = async (): Promise<Node[]> => await app.nodes()
  const has = async (text: string): Promise<boolean> =>
    (await nodes()).some(node => node.text === text)
  const visible = async (text: string): Promise<void> => {
    await m.assertVisible({ text, timeout: 20000 })
  }
  const absent = async (text: string): Promise<void> => {
    await m.assertNotVisible({ text, timeout: 10000 })
  }
  const tap = async (text: string | RegExp): Promise<void> => {
    // A history row names its tag after its event once it has one, and a
    // row's tag changes from step to step here: match the event alone. A
    // pattern picks a row by its wording, as a completed play's row reads
    // the play in the app's own words.
    const pattern = typeof text === 'string' ? undefined : text
    const row =
      typeof text === 'string' && text.startsWith('Tag event: ')
        ? `${text}, tagged `
        : undefined
    const choices = (await nodes()).filter(
      node =>
        (pattern != null
          ? pattern.test(node.text ?? '')
          : node.text === text ||
            (row != null && (node.text ?? '').startsWith(row))) &&
        node.bounds != null
    )
    const found = choices.find(node => node.type === 'Button') ?? choices[0]
    if (found?.bounds == null) {
      await m.tapOn({
        text:
          pattern != null
            ? // Maestro matches the whole label: the row's description and
              // tag follow the wording the pattern picks it by.
              `${pattern.source}.*`
            : row == null
              ? `^${text as string}$`
              : `^${text as string}(, tagged .*)?$`,
        timeout: 10000
      })
      return
    }
    const at = centre(found.bounds)
    await m.tapOnPoint(tapPoint(at))
  }
  const field = async (): Promise<void> => {
    await visible('Open scoring menu')
    // The field is drawn with its fielders. Natively a nameplate says so:
    // the field writes first name and last initial, so Host 08 reads
    // `Host 0`, as every Host fielder does. Safari keeps the nameplates out
    // of its accessibility tree and names the pitcher in the field's
    // summary instead, by the name the field draws: `… · Pitcher Host 0 ·
    // …` for the read-only member, who reads short names (`Host 0N` where
    // the reader sees full names). The summary can follow the field: poll.
    await until(
      async () =>
        (await nodes()).some(
          node =>
            node.text === 'Host 0' ||
            /· Pitcher Host 0\d*(?: ·|$)/.test(node.text ?? '')
        ),
      'The field showed no Host fielder',
      30000
    )
    const warning = (await nodes()).find(
      node => node.text?.includes('Open debugger to view warnings.') === true
    )
    if (warning?.bounds != null)
      await m.tapOnPoint(
        tapPoint({
          x: warning.bounds.x + warning.bounds.width - 24,
          y: warning.bounds.y + warning.bounds.height / 2
        })
      )
  }
  const openScore = async (id = game): Promise<void> => {
    await app.open(scorePath(id) + (browser ? `?edge=${Date.now()}` : ''))
    await field()
  }
  const hold = async (text?: string): Promise<void> => {
    const found = (await nodes()).find(node =>
      text == null
        ? node.text?.startsWith('Undo ') === true
        : node.text === text
    )
    expect(found?.bounds, 'History control must be visible').to.not.equal(
      undefined
    )
    const at = centre(found!.bounds!)
    await m.tapOnPoint({ ...tapPoint(at), duration: 2200 })
  }
  const editor = async (): Promise<void> => {
    await hold()
    await visible('Tap event to assign a tag.')
    // The edge game's first batter strikes out swinging on C, C, S. A
    // completed row reads the play in the app's own words when the phone
    // scored it; the edge game was scored on the server, so the row may read
    // its stored title, Strikeout, instead.
    await tap(/^Tag event: (Strikeout|.+ strikes out swinging)\b/)
    await visible('New tag')
  }
  const type = async (value: string): Promise<void> => {
    await typeIntoField(m, NEW_TAG, value)
    // The keyboard's Done submits the field (the editor's onSubmitEditing);
    // hideKeyboard may swipe down instead, and the editor's sheet swipes to
    // dismiss, unsaved. A Save tag still showing is pressed by the caller,
    // once a saved editor has slid away.
    await m.pressKey({ key: 'Enter' })
    await m.waitForAnimationToEnd()
  }
  /** Whether the server holds `tag` on any event of the game. */
  const serverHas = async (tag: string): Promise<boolean> => {
    const stored = await client.gameEvents(game)
    return [
      ...stored.plays,
      ...(stored.currentPlay == null ? [] : [stored.currentPlay])
    ]
      .flatMap(tagTargets)
      .some(value => value.tag === tag)
  }
  const exit = async (): Promise<void> => {
    if (await has('Cancel')) await tap('Cancel')
    if (await has('Open scoring menu')) {
      await tap('Open scoring menu')
      await tap('Exit Current Game')
      await until(
        async () =>
          (await has('Discard and Exit')) ||
          (await nodes()).some(
            node => node.text?.startsWith('Account,') === true
          ),
        'Scoring exit did not finish'
      )
      if (await has('Discard and Exit')) await tap('Discard and Exit')
    }
  }
  const switchUser = async (role: string): Promise<void> => {
    await exit()
    // exit() is done once an "Account," node is in the tree, and the game
    // page's header is there while the scoring screen still slides away
    // over it. Tapped then, the account button opens nothing, and the
    // shared sign-out scrolls the game page for a Sign out it never opened
    // (Safari, sweep 13: the Box score under "Account, Vin Scully", no
    // menu). The scoring screen must be gone and the button hold still
    // across two looks first.
    await m.assertNotVisible({ text: '^Open scoring menu$', timeout: 15000 })
    let account: Node | undefined
    let previous: string | undefined
    await until(
      async () => {
        account = (await nodes()).find(
          node =>
            node.text?.startsWith('Account,') === true && node.bounds != null
        )
        const now =
          account?.bounds == null ? undefined : JSON.stringify(account.bounds)
        const steady = now != null && now === previous
        previous = now
        return steady
      },
      'The account button never held still after leaving scoring',
      15000,
      400
    )
    expect(account?.text, 'Account navigation must be reachable').to.not.equal(
      undefined
    )
    // The shared sign-out taps Sign out clear of the tab bar and the offline
    // notice a held save puts up, and answers the Sign Out? that save asks.
    await signedOutUnlessAs(m, undefined)
    await visible('Sign in to TeamStation')
    await ctx.signIn(role, m)
  }
  const clearTags = async (): Promise<void> => {
    const stored = await client.gameEvents(game)
    for (const target of [
      ...stored.plays,
      ...(stored.currentPlay == null ? [] : [stored.currentPlay])
    ].flatMap(tagTargets))
      if (target.tag != null) await client.saveEventTag(game, target.id, null)
  }
  try {
    await app.open(scorePath(home, false))
    const accountHistory = (await other.client.tagChoices()).recent
    log(`${name}: begin real failure/retry and stale-completion cases`)
    await clearTags()
    await openScore()
    await editor()
    // What the API logged of the game's tags and events from here on is
    // kept with a failed retry, so the run shows what the app sent.
    const dropAt = Date.now()
    await fixture.drop()
    await type('great catch')
    if (await has('Save tag')) await tap('Save tag')
    // Saving closes the editor at once; the refusal is said behind it by
    // the held-game notice ("Not sent: …") over the queued tag, in Safari
    // as in the app: sweep 12's Safari drew "Not sent: This scoring event
    // no longer exists" in the notice strip, no toast.
    await absent('New tag')
    // The notice is one button, Unsent changes (HeldGameNotice's
    // accessibilityLabel, which Safari's tree also reads instead of its
    // text); its sheet says the message in full, with Try Again.
    await tap('Unsent changes')
    await visible('.*This scoring event no longer exists.*')
    await fixture.restore()
    // The refused tag is held on the game's queue, as entered: Try Again
    // sends it again, under the same key.
    await tap('Try Again')
    try {
      await until(
        async () => await serverHas('great catch'),
        'The restored target did not take the tag'
      )
    } catch (error) {
      // Sweep 5 ended here on iOS with no held notice left and no tag
      // stored: say whether the queue still holds the tag, and why.
      const held = await has('Unsent changes')
      if (held) await tap('Unsent changes')
      const said = (await nodes())
        .map(node => node.text ?? '')
        .filter(text => /no longer exists|Not sent|server|Try Again/.test(text))
      await m.takeScreenshot({ path: ctx.artifact('restored-retry.png') })
      const lines =
        typeof control.apiLog === 'function'
          ? await control
              .apiLog(dropAt)
              .catch((reason: unknown) => [
                { at: Date.now(), text: `no API log: ${String(reason)}` }
              ])
          : [{ at: Date.now(), text: 'no API log on this stack' }]
      writeFileSync(
        ctx.artifact('restored-retry-requests.log'),
        lines
          .filter(
            line =>
              line.text.startsWith('no API log') ||
              line.text.includes(`/games/${game}/tags`) ||
              line.text.includes(`/games/${game}/events`)
          )
          .map(line => `${new Date(line.at).toISOString()} ${line.text}`)
          .join('\n') + '\n'
      )
      throw new Error(
        `The restored target did not take the tag (held notice ${held ? 'back' : 'gone'}${said.length > 0 ? `: ${said.join(' | ')}` : ''})`,
        { cause: error }
      )
    }
    log(
      `${name}: real target404 closes the editor and says so; restored target retries successfully PASS`
    )
    await editor()
    const stored = await client.gameEvents(game)
    const target = stored.plays
      .flatMap(tagTargets)
      .find((value: any) => value.completed === true)
    expect(target, 'The completed event must exist').to.not.equal(undefined)
    await fixture.lock()
    await type('quick release')
    if (await has('Save tag')) await tap('Save tag')
    // The editor closes at once, the save still held by the server.
    await absent('New tag')
    await hold()
    await tap('Tag event: Called Strike')
    await visible('New tag')
    await fixture.release()
    await until(
      async () =>
        (await client.gameEvents(game)).plays
          .flatMap(tagTargets)
          .find((value: any) => value.id === target.id)?.tag ===
        'quick release',
      'Old save did not complete',
      HELD_MS + 15000
    )
    await sleep(1000)
    await visible('Called Strike')
    await visible('New tag')
    await tap('Cancel')
    log(
      `${name}: old queued save cannot close a newly selected event editor PASS`
    )
    await editor()
    await fixture.lock(SWITCH_HELD_MS)
    const sentAt = Date.now()
    await type('sharp defense')
    if (await has('Save tag')) await tap('Save tag')
    await absent('New tag')
    // Signing out with the save still held: the app asks Sign Out? (the
    // change "has not been sent and will be lost"), the shared sign-out
    // answers Sign Out, and the phone's queue and the old session go
    // (App.tsx onSignOutRequest / signOutNow). The held request reaches the
    // server only after that, on a session that is over.
    await switchUser('admin')
    const signedOutBeforeRelease = Date.now() < sentAt + SWITCH_HELD_MS
    await openScore(home)
    await editor()
    if (accountHistory.length === 0) await absent('Recent tags')
    else await visible('Recent tags')
    await fixture.release()
    // The fault server lets the held save through once its hold is over,
    // whatever release says since: wait it out, and for its answer.
    await sleep(Math.max(0, sentAt + SWITCH_HELD_MS + 5000 - Date.now()))
    await sleep(1000)
    await visible('New tag')
    const oldTag = (await client.gameEvents(game)).plays
      .flatMap(tagTargets)
      .find((value: any) => value.id === target.id)?.tag
    if (signedOutBeforeRelease)
      expect(
        oldTag,
        'A save the old account signed out on must not land after its session ended'
      ).to.equal('quick release')
    else
      log(
        `${name}: the switch outlasted the hold; the old save ${oldTag === 'sharp defense' ? 'landed before sign-out' : 'did not land'}`
      )
    expect(
      (await other.client.tagChoices()).recent,
      'Old-account completion must not alter the new account history'
    ).to.deep.equal(accountHistory)
    if (accountHistory.length === 0) await absent('Recent tags')
    await tap('Cancel')
    // The new account reuses a tag the game's other events carry. Popular
    // tags count the tags events hold now (tagChoices in eventTags.ts), and
    // every save above went to the one completed event, the strikeout:
    // "quick release" replaced "great catch" there, so that is the pill.
    const [reused] = (await client.tagChoices()).popular
    expect(reused?.tag, 'A tag in use must be popular').to.not.equal(undefined)
    await openScore()
    await editor()
    await visible('Popular tags')
    await tap(`Use tag ${reused.tag}`)
    await absent('New tag')
    await until(
      async () => (await other.client.tagChoices()).recent.includes(reused.tag),
      'The new account did not record its reuse'
    )
    await editor()
    await visible('Recent tags')
    await tap('Cancel')
    log(
      `${name}: game/account switch invalidates old selection; fresh account history remains isolated and reuse is recorded PASS`
    )
    await switchUser('member')
    await openScore()
    await tap('Ball')
    await visible('Scoring is read-only')
    await visible('Nothing to undo')
    await hold('Nothing to undo')
    await absent('Tap event to assign a tag.')
    await absent('New tag')
    log(
      `${name}: actual member403 makes scoring read-only and blocks tag editing PASS`
    )
  } finally {
    await fixture.release().catch(() => undefined)
    await fixture.restore().catch(() => undefined)
    await clearTags().catch(() => undefined)
    writeFileSync(ctx.artifact('tags-edge.log'), report.join('\n') + '\n')
  }
}

const iphone = {
  // The scoring field draws in 3D: a GPU, so a physical iPhone.
  devices: [
    { role: 'device', needs: ['ios-phone', 'gpu'], simulator: 'never' as const }
  ]
}

export default defineHarness({
  id: 'scoring/event-tags/failures-and-access',
  title: 'Event tags survive refused and slow saves, and readers cannot tag',
  kind: 'e2e',
  covers: [
    'src/app/scoring/EventTagEditor.tsx',
    'src/app/scoring/localEventTags.ts',
    'src/server/events/eventTags.ts'
  ],
  stack: 'isolated',
  fixtures: ['event-tags'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': iphone,
    'ios-app': iphone
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'failures-and-access': edges
  }
})
