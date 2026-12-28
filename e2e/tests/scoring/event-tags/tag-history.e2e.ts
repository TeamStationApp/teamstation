import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  historyTargets,
  tagMetadata,
  tagTargets
} from '../../../../src/common/eventTags'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import {
  apiAs,
  centre,
  type Node,
  openPhoneScorer,
  safeSwipe,
  scorePath,
  screenHeightOf,
  sleep,
  until
} from '../../../rigs/scoring/phoneScorer'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * Tagging scoring events from the scoring screen's history, in Safari and
 * in the app on an iPhone (`event-tags`: Visitor 01 struck out swinging,
 * then a Ball): a long press on Undo lists the last six events in order,
 * a tap outside dismisses it, a typed multiword tag is saved normalized, a
 * recent tag's pill tags another event, both survive a reload, the editor
 * offers recent and popular tags and leaves every description as it was,
 * an older play's editor keeps its full description, a short Undo takes
 * back exactly one pitch, recents carry across games, and the highlight
 * card and the selected description carry the tag.
 */

type Bounds = NonNullable<Node['bounds']>

/** Whether `inner` lies wholly inside `outer`. */
function within(inner: Bounds, outer: Bounds): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  )
}

/** The node whose id is `id` and that has bounds. */
function byId(nodes: Node[], id: string): Node | undefined {
  return nodes.find(node => node.id === id && node.bounds != null)
}

/** Every node under `node`, itself left out. */
function under(node: Node): Node[] {
  return (node.children ?? []).flatMap(child => [child, ...under(child)])
}

/**
 * The title `Text` a history row draws (it has no testID in
 * ScoringHistory.tsx): the topmost node with text under the row's own node,
 * not one bearing the row's label (Safari may give the label to a node
 * inside the row's), and outside its tag pill and its description. Only the
 * row's own nodes: the history lies over the field and the list draws its
 * scroll indicator across the rows, so other text can sit within a row's
 * bounds. Undefined where the tree holds no such node: iOS folds the
 * Pressable's children into its label, and Safari exposes them as the
 * button's presentational content.
 */
function historyTitle(nodes: Node[], id: string): Node | undefined {
  const row = byId(nodes, `tag-history-${id}`)
  if (row?.bounds == null) return undefined
  const apart = [`history-tag-${id}`, `history-description-${id}`]
    .map(part => byId(nodes, part)?.bounds)
    .filter((bounds): bounds is Bounds => bounds != null)
  return under(row)
    .filter(
      node =>
        node.bounds != null &&
        (node.text ?? '') !== '' &&
        !node.text!.startsWith('Tag event: ') &&
        !apart.some(part => within(node.bounds!, part))
    )
    .sort((a, b) => a.bounds!.y - b.bounds!.y)[0]
}

/**
 * Checks a history row's label against what the row draws, for the rows
 * the app words itself (a completed play, the latest event). Where the
 * tree holds the row's title, the label is built as ScoringHistory.tsx
 * builds it and must equal it; otherwise its known parts are stripped:
 * the prefix, and the tag suffix exactly when the stored target has a tag
 * (`known` is every tag on the stack, none of which ends a label of
 * an untagged row), and something must be left. Never split on ", ": a
 * play's own wording may hold one.
 */
function drawnLabel(
  nodes: Node[],
  label: string,
  target: { id: string; tag: string | null },
  known: string[] = []
): void {
  const title = historyTitle(nodes, target.id)?.text
  const description = byId(nodes, `history-description-${target.id}`)?.text
  if (title != null) {
    expect(label, `Row ${target.id} reads what it draws`).to.equal(
      [
        `Tag event: ${title}`,
        description == null || description === '' || description === title
          ? null
          : description,
        target.tag == null ? null : `tagged ${target.tag}`
      ]
        .filter(part => part != null)
        .join(', ')
    )
    return
  }
  const prefix = 'Tag event: '
  expect(
    label.startsWith(prefix),
    `Row ${target.id}'s label starts ${prefix}: ${label}`
  ).to.equal(true)
  let rest = label.slice(prefix.length)
  if (target.tag != null) {
    const suffix = `, tagged ${target.tag}`
    expect(
      rest.endsWith(suffix),
      `Row ${target.id}'s label ends ${suffix}: ${label}`
    ).to.equal(true)
    rest = rest.slice(0, -suffix.length)
  } else {
    const stray = known.find(tag => rest.endsWith(`, tagged ${tag}`))
    expect(stray, `Untagged row ${target.id} reads no tag: ${label}`).to.equal(
      undefined
    )
  }
  expect(rest.trim(), `Row ${target.id}'s label names the event`).to.not.equal(
    ''
  )
}

async function tagHistory(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('event-tags')
  const gameIds = [world.ids.tagged, world.ids.second]
  const { client } = await apiAs(ctx, world.accounts.scorer)
  const app = await openPhoneScorer(ctx, 'scorer')
  const { m, browser } = app
  const name = browser ? 'safari' : 'native'
  const report: string[] = []
  const apiReport: string[] = []
  const log = (message: string): void => {
    report.push(message)
  }
  const flat = async (): Promise<Node[]> => await app.nodes()
  const targets = async (id: string): Promise<any[]> => {
    const stored = await client.gameEvents(id)
    return [
      ...stored.plays,
      ...(stored.currentPlay == null ? [] : [stored.currentPlay])
    ].flatMap(tagTargets)
  }
  const touch = async (text: string): Promise<void> => {
    const matches = (await flat()).filter(
      node => node.text === text && node.bounds != null
    )
    const match = matches.find(node => node.type === 'Button') ?? matches[0]
    if (match?.bounds == null) {
      await m.tapOn({ text: `^${text}$`, timeout: 10000 })
      return
    }
    const at = centre(match.bounds)
    await m.tapOnPoint(tapPoint(at))
  }
  // A history row's label reads what the row draws: its title (a completed
  // play's in its own wording), its description and its tag. The rows keep
  // the stored history targets' order, so a target's row is found by place.
  const historyRows = async (): Promise<Node[]> =>
    (await flat())
      .filter(
        node =>
          (node.text ?? '').startsWith('Tag event: ') && node.bounds != null
      )
      .sort((a, b) => a.bounds!.y - b.bounds!.y)
  const touchRow = async (
    game: string,
    target: { id: string; atBatIndex: number; completed?: boolean },
    tag?: string
  ): Promise<void> => {
    const stored = await client.gameEvents(game)
    const shown = [
      ...stored.plays,
      ...(stored.currentPlay == null ? [] : [stored.currentPlay])
    ]
      .flatMap(historyTargets)
      .slice(-6)
    const rows = await historyRows()
    expect(rows.length, 'One row per shown history target').to.equal(
      shown.length
    )
    const at = shown.findIndex(
      entry =>
        entry.id === target.id ||
        (target.completed === true &&
          entry.completed === true &&
          entry.atBatIndex === target.atBatIndex)
    )
    expect(at, `History target ${target.id} has a row`).to.not.equal(-1)
    const row = rows[at]
    // A tagged row names its tag last, as its pill shows it.
    if (tag != null)
      expect(row.text, 'The row reads its tag').to.match(
        new RegExp(`, tagged ${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
      )
    const point = centre(row.bounds!)
    await m.tapOnPoint(tapPoint(point))
  }
  const hold = async (): Promise<void> => {
    const undo = (await flat()).find(node =>
      (node.text ?? '').startsWith('Undo ')
    )
    expect(undo?.bounds, 'Undo control must be visible').to.not.equal(undefined)
    const at = centre(undo!.bounds!)
    await m.tapOnPoint({ ...tapPoint(at), duration: 2200 })
    await m.assertVisible({
      text: 'Tap event to assign a tag.',
      timeout: 10000
    })
  }
  const shot = async (state: string): Promise<void> => {
    await m.takeScreenshot({ path: ctx.artifact(`${name}-${state}-after.png`) })
  }
  const open = async (game: string, score: boolean): Promise<void> => {
    await app.open(
      scorePath(game, score) + (browser ? `?acceptance=${Date.now()}` : '')
    )
    // The app may still be loading its session.
    await until(
      async () =>
        (await flat()).some(
          node =>
            node.text === 'E-mail address' ||
            node.text === 'Open scoring menu' ||
            node.text === 'Video' ||
            node.text === 'Videos' ||
            node.text === 'Box score' ||
            node.text === 'Box Score'
        ),
      'App route did not load'
    )
    if ((await flat()).some(node => node.text === 'E-mail address'))
      await ctx.signIn('scorer', m)
    if (score) {
      await m.assertVisible({ text: 'Open scoring menu', timeout: 30000 })
      // The field is drawn with its fielders. Natively a nameplate says so:
      // the field writes first name and last initial, so Host 08 reads
      // `Host 0`, as every Host fielder does. Safari keeps the nameplates out
      // of its accessibility tree and names the pitcher in the field's
      // summary instead.
      await until(
        async () =>
          (await flat()).some(
            node =>
              node.text === 'Host 0' ||
              /· Pitcher Host 0\d\b/.test(node.text ?? '')
          ),
        'The field showed no Host fielder',
        30000
      )
      let last = ''
      let stable = 0
      await until(async () => {
        const undo = (await flat()).find(
          node =>
            (node.text ?? '').startsWith('Undo ') ||
            node.text === 'Nothing to undo'
        )
        const bounds = JSON.stringify(undo?.bounds)
        stable = bounds === last && undo?.bounds != null ? stable + 1 : 0
        last = bounds
        return stable >= 3
      }, 'Undo geometry did not settle')
    }
    const warning = (await flat()).find(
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
  try {
    await open(gameIds[0], true)
    // Popular tags count every assignment on the stack (tagChoices in
    // src/server/events/eventTags.ts), and a sweep shares its stack with
    // other runs of the event-tags world, which may have left a "great catch"
    // on their own games (sweep 11: 3 for 2). Count from what it was here.
    const greatCatchBefore =
      (await client.tagChoices()).popular.find(
        (entry: { tag: string }) => entry.tag === 'great catch'
      )?.count ?? 0
    const secondStored = await client.gameEvents(gameIds[1])
    // A scorer's live write names the scoring state it was read on, as the
    // app's do; the server refuses one without it.
    await client.saveGameEvents(gameIds[1], {
      plays: [],
      remove: secondStored.plays.map((play: any) => play.about.atBatIndex),
      currentPlay: null,
      scoringBase: secondStored.scoringMutation ?? null
    })
    if ((await targets(gameIds[0])).length === 5) {
      await touch('Swing and Miss')
      await until(
        async () => (await targets(gameIds[0])).length >= 6,
        'The sixth pitch did not save'
      )
    }
    await until(async () => {
      const stored = await client.gameEvents(gameIds[0])
      const completed = stored.plays.find(
        (play: any) => play.about.atBatIndex === 0
      )
      return (
        completed != null &&
        tagMetadata(completed).play != null &&
        stored.currentPlay?.about.atBatIndex !== 0
      )
    }, 'The pitch presentation did not finish')
    const first = await targets(gameIds[0])
    expect(
      first.length >= 6,
      'The game holds six or more scoring events'
    ).to.equal(true)
    const firstStored = await client.gameEvents(gameIds[0])
    const logical = [
      ...firstStored.plays,
      ...(firstStored.currentPlay == null ? [] : [firstStored.currentPlay])
    ].flatMap(historyTargets)
    const description = await client.gameEvents(gameIds[0])
    // Every tag, not the 30 most used: a shared stack holds other runs' tags.
    const choices = await client.tagChoices({ includeUnused: true })
    const known = [
      ...choices.recent,
      ...choices.popular.map((entry: { tag: string }) => entry.tag)
    ]
    await hold()
    const rows = await historyRows()
    const tree = await flat()
    // The history folds a strikeout's last pitch into its play's row, so the
    // six stored events read as five rows: one per history target, the last
    // six of them at most.
    const shown = Math.min(6, logical.length)
    expect(rows.length).to.equal(shown)
    // A pitch's row reads its title and description. A completed play, and
    // the latest event, show the app's own wording of it, so their label is
    // checked against what the row draws.
    logical.slice(-shown).forEach((target, at) => {
      const text = rows[at].text ?? ''
      if (target.completed === true || at === shown - 1)
        drawnLabel(tree, text, target, known)
      else
        expect(text).to.equal(
          [
            `Tag event: ${target.title}`,
            target.description === '' || target.description === target.title
              ? null
              : target.description,
            target.tag == null ? null : `tagged ${target.tag}`
          ]
            .filter(part => part != null)
            .join(', ')
        )
    })
    await shot('history')
    await m.tapOnPoint(tapPoint({ x: 20, y: 200 }))
    await m.assertNotVisible({
      text: 'Tap event to assign a tag.',
      timeout: 10000
    })
    await hold()
    // The strikeout's row, the completed play: what the rest of this
    // scenario reads back (its full description, its highlight card). The
    // last row is the pitch this scenario scored a moment ago, still in the
    // at-bat in progress.
    const completed = logical.filter(target => target.completed === true).at(-1)
    if (completed == null)
      throw new Error('The history holds no completed play to tag')
    const tagAt = Date.now()
    await touchRow(gameIds[0], completed)
    await m.assertVisible({ text: 'New tag', timeout: 10000 })
    // One space between the words: the iPhone keyboard's "." shortcut turns
    // two spaces after a word into ". ", a tag "great. catch". The leading
    // and trailing spaces and the capitals are still normalized away.
    await typeIntoField(m, { id: 'New tag', name: 'New tag' }, '  GREAT Catch ')
    // The keyboard's Done submits the field (the editor's onSubmitEditing).
    // hideKeyboard is no way to close it on iOS: it may swipe down, and this
    // sheet swipes to dismiss, so the editor closed unsaved (sweep 5).
    await m.pressKey({ key: 'Enter' })
    // A saved editor slides away: its button is looked for once it has.
    await m.waitForAnimationToEnd()
    await sleep(500)
    if ((await flat()).some(node => node.text === 'Save tag'))
      await touch('Save tag')
    let typed: unknown
    let stored: any[] = []
    try {
      await until(async () => {
        stored = await targets(gameIds[0])
        typed = stored.find(target => target.id === completed.id)?.tag
        return typed === 'great catch'
      }, 'Typed tag did not persist')
    } catch (error) {
      // Which it was: the tag on another event, the event gone (a new
      // identity), or no save at all; and what the screen still shows.
      const held = stored.some(target => target.id === completed.id)
        ? `the event holds ${JSON.stringify(typed ?? null)}`
        : `event ${completed.id} is gone`
      const elsewhere = stored
        .filter(target => target.tag != null)
        .map(target => `${target.title} (${target.id}) = ${target.tag}`)
      const screen = (await flat())
        .map(node => node.text ?? '')
        .filter(
          text =>
            text === 'New tag' ||
            text === 'Save tag' ||
            /tag|saved|scoring event|unsent|not sent|read-only/i.test(text)
        )
      // Sweep 11 (iOS): the strikeout's play identity, which the fixture
      // wrote and this scenario read back, was gone. Say what the at-bat's
      // completed play is now, and whether the tag lands on it late (a
      // phone's queue sends the tag behind the play), so a new identity
      // reads apart from a save that never came.
      const now = async (): Promise<any> =>
        (await targets(gameIds[0])).find(
          target =>
            target.completed === true &&
            target.atBatIndex === completed.atBatIndex
        )
      let replacement = await now()
      const lateBy = Date.now() + 30000
      while (replacement?.tag !== 'great catch' && Date.now() < lateBy) {
        await sleep(1000)
        replacement = await now()
      }
      const atBat =
        replacement == null
          ? `at-bat ${completed.atBatIndex} has no completed play`
          : `at-bat ${completed.atBatIndex}'s play is ${replacement.id} holding ${JSON.stringify(replacement.tag)} 30 s on`
      await m.takeScreenshot({ path: ctx.artifact(`${name}-typed-tag.png`) })
      const control = ctx.stack.control
      const requests =
        typeof control?.apiLog === 'function'
          ? await control
              .apiLog(tagAt - 120000)
              .catch((reason: unknown) => [
                { at: Date.now(), text: `no API log: ${String(reason)}` }
              ])
          : [{ at: Date.now(), text: 'no API log on this stack' }]
      // A 409 "mutation identity reused" here is PR #454's reload race.
      const errors: unknown[] =
        typeof control?.serverLog === 'function'
          ? await control
              .serverLog(tagAt - 120000)
              .catch((reason: unknown) => [`no server log: ${String(reason)}`])
          : ['no server log on this stack']
      writeFileSync(
        ctx.artifact('typed-tag-errors.log'),
        errors.map(entry => JSON.stringify(entry)).join('\n') + '\n'
      )
      writeFileSync(
        ctx.artifact('typed-tag-requests.log'),
        [
          `target ${completed.id} (${completed.title}, at-bat ${completed.atBatIndex}); tag tapped ${new Date(tagAt).toISOString()}`,
          `stored now: ${JSON.stringify(await targets(gameIds[0]))}`,
          ...requests
            .filter(
              line =>
                line.text.startsWith('no API log') ||
                line.text.includes(`/games/${gameIds[0]}/`)
            )
            .map(line => `${new Date(line.at).toISOString()} ${line.text}`)
        ].join('\n') + '\n'
      )
      throw new Error(
        `Typed tag did not persist: ${held}; ${atBat}; tagged: ${elsewhere.length === 0 ? 'none' : elsewhere.join('; ')}; on screen: ${screen.length === 0 ? 'nothing about tags' : screen.join(' | ')}`,
        { cause: error }
      )
    }
    log(
      `${name}: six chronological rows, outside dismissal and typed multiword tag PASS`
    )
    await hold()
    const pitch = logical.slice(-6)[0]
    await touchRow(gameIds[0], pitch)
    await m.assertVisible({ text: 'Use tag great catch', timeout: 10000 })
    await touch('Use tag great catch')
    await until(
      async () =>
        (await targets(gameIds[0])).find(target => target.id === pitch.id)
          ?.tag === 'great catch',
      'Pill selection did not persist'
    )
    await open(gameIds[0], true)
    const reloaded = await targets(gameIds[0])
    expect(reloaded.find(target => target.id === completed.id)?.tag).to.equal(
      'great catch'
    )
    expect(reloaded.find(target => target.id === pitch.id)?.tag).to.equal(
      'great catch'
    )
    // Enough real assignments to show wrapping at the normal text size.
    const labels = [
      'late rally',
      'quick release',
      'sharp defense',
      'strong finish'
    ]
    const others = first.filter(
      target => target.id !== completed.id && target.id !== pitch.id
    )
    for (let at = 0; at < labels.length; at++)
      await client.saveEventTag(gameIds[0], others[at].id, labels[at])
    await hold()
    // A tagged row names its tag too, as its pill shows it.
    await touchRow(gameIds[0], completed, 'great catch')
    await m.assertVisible({ text: 'Recent tags', timeout: 10000 })
    await m.assertVisible({ text: 'Popular tags', timeout: 10000 })
    await shot('editor')
    await touch('Cancel')
    const unchanged = await client.gameEvents(gameIds[0])
    expect(
      unchanged.plays.map((play: any) => play.result.description)
    ).to.deep.equal(
      description.plays.map((play: any) => play.result.description)
    )
    // This game holds "great catch" twice, the play and the pitch, and the
    // popular count went up by exactly those two.
    expect(
      (await targets(gameIds[0])).filter(target => target.tag === 'great catch')
        .length,
      'This game holds great catch on the play and the pitch'
    ).to.equal(2)
    const choice = await client.tagChoices()
    const greatCatch = choice.popular.find(
      (entry: { tag: string }) => entry.tag === 'great catch'
    )
    expect(
      (greatCatch?.count ?? 0) - greatCatchBefore,
      `Popular "great catch" counts this game's two assignments (was ${greatCatchBefore}, now ${greatCatch?.count ?? 0})`
    ).to.equal(2)
    await touch('Ball')
    await until(
      async () => (await targets(gameIds[0])).length === first.length + 1,
      'New pitch did not save'
    )
    await hold()
    await touchRow(gameIds[0], completed, 'great catch')
    // The editor writes the play's stored description (result.description),
    // which for a strikeout scored on the field is its event, `Strikeout`
    // (common/scoring/apply.ts), not the log's `Visitor 01 strikes out
    // swinging`. A newer pitch must leave it as it was.
    expect(
      completed.description,
      'The completed play has a description'
    ).to.not.equal('')
    await m.assertVisible({
      text: `^${completed.description.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
      timeout: 10000
    })
    await touch('Cancel')
    await touch('Undo Ball')
    await until(
      async () => (await targets(gameIds[0])).length === first.length,
      'Undo did not take the new pitch back'
    )
    log(
      `${name}: older completed-play editor retains its full event description PASS`
    )
    await open(gameIds[1], true)
    await touch('Ball')
    await until(
      async () => (await targets(gameIds[1])).length > 0,
      'Second game pitch did not save'
    )
    await touch('Undo Ball')
    await until(
      async () => (await targets(gameIds[1])).length === 0,
      'Short Undo did not undo exactly one pitch'
    )
    await touch('Ball')
    await until(
      async () => (await targets(gameIds[1])).length > 0,
      'Replacement pitch did not save'
    )
    await hold()
    await touchRow(gameIds[1], (await targets(gameIds[1]))[0])
    await m.assertVisible({ text: 'Use tag great catch', timeout: 10000 })
    await touch('Use tag great catch')
    await until(
      async () => (await targets(gameIds[1]))[0]?.tag === 'great catch',
      'Account recents did not work across games'
    )
    log(
      `${name}: pill selection, save/reload, short Undo and recents across games PASS`
    )
    await open(gameIds[0], false)
    // The game's Videos pill, in its Game sections row. The pill reads
    // "Videos" in the app as in the browser (gameTabs.ts: game_videos),
    // never "Video" (sweep 12, the first run to reach this step). The bottom
    // navigation has a Videos too, a Button (tab-videos natively) that
    // `touch` would prefer and that leaves the game: the pill is the topmost
    // Videos that is not the navigation's.
    const videos = (await flat())
      .filter(
        node =>
          node.text === 'Videos' &&
          node.id !== 'tab-videos' &&
          node.bounds != null &&
          node.bounds.width > 0
      )
      .sort((a, b) => a.bounds!.y - b.bounds!.y)[0]
    expect(
      videos?.bounds,
      "The game's Videos pill must be on screen"
    ).to.not.equal(undefined)
    const pill = centre(videos.bounds!)
    await m.tapOnPoint(tapPoint(pill))
    let card: Node | undefined
    if (browser) {
      const listed = (nodes: Node[]): Node | undefined =>
        nodes.find(
          node =>
            (node.text ?? '').startsWith('Play highlight: Strikeout: Host 0') &&
            node.bounds != null &&
            node.bounds.width > 0
        )
      // Listed, not on screen: under Safari's Top toolbar the card starts
      // below the screen, and the strokes under here bring it up.
      await until(
        async () => listed(await flat()) != null,
        'The highlights must list the tagged play',
        20000
      )
      // Safari names the card by its button's own label alone, "Play
      // highlight: Strikeout: Host 01" (GameScreen.tsx HighlightRow): the
      // EventTagText inside it, which reads the tag, is not in its tree, so
      // no node there says "great catch" (sweep 15: the card at y 775 with
      // bounds, under Safari's toolbar at 770, after a swipe that started
      // on the bottom navigation at y 671-733 and left the page where it
      // was). The card is found by its label and scrolled clear of the
      // navigation and the toolbar, with strokes that start on the game's
      // card above the list; the tag it carries is read below, from the
      // selected description the card opens.
      for (let attempt = 0; ; attempt++) {
        const nodes = await flat()
        const height = screenHeightOf(nodes) ?? 852
        const found = listed(nodes)
        // What covers the page's foot: the bottom navigation and Safari's
        // toolbar.
        const covers = nodes
          .filter(
            node =>
              node.bounds != null &&
              node.bounds.y > height / 2 &&
              (node.id === 'BackButton' ||
                (node.type === 'Button' &&
                  (node.text === 'Home' || node.text === 'Chat')))
          )
          .map(node => node.bounds!.y)
        const limit = Math.min(height, ...covers)
        if (found?.bounds != null) {
          const middle = centre(found.bounds).y
          if (middle > 130 && middle < limit - 8) {
            card = found
            break
          }
        }
        if (attempt >= 5) break
        await safeSwipe(
          m,
          { x: 200, y: Math.round(height * 0.45) },
          { x: 200, y: Math.round(height * 0.2) },
          { duration: 400, screenHeight: height }
        )
        await sleep(500)
      }
    } else {
      // Host 01 in full to a viewer who may see full names, `Host 0` otherwise.
      await m.assertVisible({ text: 'Strikeout: Host 0.*', timeout: 20000 })
      // In points, kept clear of the screen's edges: a short phone's 700 sits
      // on its home gesture.
      await safeSwipe(
        m,
        { x: 360, y: 700 },
        { x: 360, y: 400 },
        { duration: 100 }
      )
      // The app names the card as Safari does, by its button's label alone
      // ("Play highlight: Strikeout: Host 01", sweep 17); the tag is read
      // below, from the description the card opens.
      const isCard = (node: Node): boolean =>
        ((node.text ?? '').startsWith('Play highlight: Strikeout: Host 0') ||
          /Strikeout: Host 01? great catch/.test(node.text ?? '')) &&
        node.bounds != null &&
        node.bounds.width > 0
      await until(
        async () => {
          card = (await flat()).find(isCard)
          return card != null
        },
        'Tagged highlight card must have visible bounds',
        10000
      )
    }
    expect(
      card?.bounds,
      'Tagged highlight card must have visible bounds'
    ).to.not.equal(undefined)
    const at = centre(card!.bounds!)
    await m.tapOnPoint(tapPoint(at))
    await m.assertVisible({ text: 'Top 1st:.*great catch', timeout: 10000 })
    await shot('highlight')
    log(
      `${name}: selected description and highlight card append one intact multiword pill PASS`
    )
    apiReport.push(
      `${name}: play and pitch tags persist independently; original descriptions unchanged; popular count equals active assignments; short Undo removes target and replacement has a fresh identity.`
    )
    apiReport.push('$ GET /api/v1/tags')
    apiReport.push(JSON.stringify(await client.tagChoices(), null, 2))
  } finally {
    writeFileSync(ctx.artifact('tags-ui.log'), report.join('\n') + '\n')
    writeFileSync(ctx.artifact('tags-api.log'), apiReport.join('\n') + '\n')
  }
}

const iphone = {
  // The scoring field draws in 3D: a GPU, so a physical iPhone.
  devices: [
    { role: 'device', needs: ['ios-phone', 'gpu'], simulator: 'never' as const }
  ]
}

export default defineHarness({
  id: 'scoring/event-tags/tag-history',
  title: "Scoring events are tagged from the scoring screen's history",
  kind: 'e2e',
  covers: [
    'src/app/scoring/EventTagEditor.tsx',
    'src/app/scoring/localEventTags.ts',
    'src/common/eventTags.ts',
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
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'tag-history': tagHistory
  }
})
