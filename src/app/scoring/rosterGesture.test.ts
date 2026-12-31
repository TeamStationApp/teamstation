import { expect } from 'chai'
import { describe, it } from 'mocha'

import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { RosterGesture, type RosterPreview } from './rosterGesture'
import { ROSTER_CARD_GAP } from './rosterLayout'

const box = { x: 100, y: 100, width: 100, height: 200 }
describe('shared roster dragging', function () {
  it('spaces roster cards one rem apart, the body text size in both themes', function () {
    expect(ROSTER_CARD_GAP).equals(16)
    expect(ROSTER_CARD_GAP).equals(tsBallpark.rem(1))
    expect(ROSTER_CARD_GAP).equals(tsDark.rem(1))
  })
  it('distinguishes taps, valid drops, invalid releases and clipped targets', async function () {
    const previews: Array<RosterPreview | null> = []
    const drops: number[] = []
    const engine = new RosterGesture(p => previews.push(p))
    engine.targets.set('row', {
      measure: async () => box,
      drop: id => drops.push(id)
    })
    await engine.move({ x: 120, y: 120 })
    expect(await engine.release({ x: 120, y: 120 })).equals(false)
    engine.begin(1, 'One', { x: 0, y: 0 })
    await engine.move({ x: 3, y: 4 })
    expect(await engine.release({ x: 120, y: 120 })).equals(false)
    expect(drops).deep.equals([])
    engine.begin(2, 'Two', { x: 0, y: 0 })
    await engine.move({ x: 120, y: 120 })
    expect(previews.at(-1)?.target).equals('row')
    expect(await engine.release({ x: 120, y: 120 })).equals(true)
    expect(drops).deep.equals([2])
    engine.begin(3, 'Three', { x: 0, y: 0 })
    await engine.move({ x: 120, y: 120 })
    await engine.release({ x: 400, y: 400 })
    engine.targets.get('row')!.clip = async () => ({ ...box, height: 10 })
    engine.begin(4, 'Four', { x: 0, y: 0 })
    await engine.move({ x: 120, y: 120 })
    expect(previews.at(-1)?.target).equals(undefined)
    await engine.release({ x: 120, y: 120 })
    expect(drops).deep.equals([2])
    expect(engine.active).equals(null)
  })
  it('measures a card lifted while its list still moves where the list comes to rest, and not at all once the lift is over', async function () {
    const engine = new RosterGesture(() => undefined)
    let y = 300
    let measures = 0
    engine.sources.set('row-1', {
      measure: async () => {
        measures++
        return { ...box, y }
      },
      content: null
    })
    engine.listMoves(40)
    engine.begin(1, 'One', { x: 120, y: 120 }, 'row-1')
    y = 100
    await engine.move({ x: 130, y: 140 })
    expect(engine.preview?.cardRect).deep.equals(box)
    expect(engine.preview?.grab).deep.equals({ x: 20, y: 20 })
    engine.cancel()
    expect(measures).equals(1)
    engine.listMoves(40)
    engine.begin(2, 'Two', { x: 120, y: 120 }, 'row-1')
    engine.cancel()
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(measures).equals(1)
    expect(engine.preview).equals(null)
  })
  it('says whether a drag left the places of its list as they were', async function () {
    const engine = new RosterGesture(() => undefined)
    const row = { measure: async () => box, drop: () => undefined }
    engine.targets.set('row', { ...row, insertion: 'row' })
    const letGo = async (point: { x: number; y: number }): Promise<boolean> => {
      engine.begin(1, 'One', { x: 0, y: 0 })
      await engine.move(point)
      await engine.release(point)
      return engine.restores
    }
    expect(await letGo({ x: 900, y: 900 })).equals(true)
    expect(await letGo({ x: 120, y: 120 })).equals(false)
    // A locked slot takes the card without making a place for it.
    engine.targets.set('row', row)
    expect(await letGo({ x: 120, y: 120 })).equals(true)
    engine.targets.set('row', { ...row, insertion: 'row' })
    await letGo({ x: 120, y: 120 })
    // A cancel with nothing held changes nothing; one of a held card counts.
    engine.cancel()
    expect(engine.restores).equals(false)
    engine.begin(1, 'One', { x: 0, y: 0 })
    engine.cancel()
    expect(engine.restores).equals(true)
  })
  it('chooses the smallest nested target and uses fresh bounds on release', async function () {
    const drops: string[] = []
    const engine = new RosterGesture(() => undefined)
    engine.targets.set('column', {
      measure: async () => box,
      drop: () => drops.push('column')
    })
    let y = 110
    engine.targets.set('row', {
      measure: async () => ({ ...box, y, height: 40 }),
      drop: () => drops.push('row')
    })
    engine.begin(1, 'One', { x: 0, y: 0 })
    await engine.move({ x: 120, y: 120 })
    y = 200
    await engine.release({ x: 120, y: 120 })
    engine.begin(1, 'One', { x: 0, y: 0 })
    await engine.move({ x: 120, y: 220 })
    await engine.release({ x: 120, y: 220 })
    expect(drops).deep.equals(['column', 'row'])
  })
  it('discards stale asynchronous hover and release after team/mode cancellation', async function () {
    const previews: Array<RosterPreview | null> = []
    const drops: number[] = []
    const pending: Array<() => void> = []
    const engine = new RosterGesture(p => previews.push(p))
    engine.targets.set('row', {
      measure: async () =>
        await new Promise(resolve =>
          pending.push(() => {
            resolve(box)
          })
        ),
      drop: id => drops.push(id)
    })
    engine.begin(1, 'One', { x: 0, y: 0 })
    const move = engine.move({ x: 120, y: 120 })
    const release = engine.release({ x: 120, y: 120 })
    engine.cancel()
    for (const resolve of pending) resolve()
    await move
    expect(await release).equals(true)
    expect(previews.at(-1)).equals(null)
    expect(drops).deep.equals([])
  })
  it('previews insertion edges and recomputes them at release', async function () {
    const engine = new RosterGesture(() => undefined)
    const drops: Array<string | undefined> = []
    engine.targets.set('lineup', {
      measure: async () => box,
      insertion: 'row',
      drop: (_, edge) => drops.push(edge)
    })
    engine.begin(1, 'One', { x: 0, y: 0 })
    await engine.move({ x: 120, y: 120 })
    expect(engine.preview?.edge).equals('before')
    await engine.move({ x: 120, y: 220 })
    expect(engine.preview?.edge).equals('after')
    await engine.release({ x: 120, y: 120 })
    expect(drops).deep.equals(['before'])
    engine.targets.get('lineup')!.insertion = 'end'
    engine.begin(1, 'One', { x: 0, y: 0 })
    await engine.move({ x: 120, y: 220 })
    expect(engine.preview?.edge).equals('before')
    await engine.release({ x: 120, y: 220 })
    expect(engine.preview).equals(null)
  })
  it('splits the gap between two lineup cards between them, so a release there is never lost', async function () {
    const engine = new RosterGesture(() => undefined)
    const drops: string[] = []
    for (const [key, y] of [
      ['lineup-0', 100],
      ['lineup-1', 100 + 48 + ROSTER_CARD_GAP]
    ] as const)
      engine.targets.set(key, {
        measure: async () => ({ x: 100, y, width: 200, height: 48 }),
        insertion: 'row',
        drop: (_, edge) => drops.push(`${key} ${edge}`)
      })
    const middle = 148 + ROSTER_CARD_GAP / 2
    for (const y of [
      100 - ROSTER_CARD_GAP / 2,
      middle - 1,
      middle + 1,
      100 - ROSTER_CARD_GAP / 2 - 1
    ]) {
      engine.begin(1, 'One', { x: 0, y: 0 })
      await engine.move({ x: 150, y })
      await engine.release({ x: 150, y })
    }
    expect(drops).deep.equals([
      'lineup-0 before',
      'lineup-0 after',
      'lineup-1 before'
    ])
  })
  it('splits the gap between two defensive positions between them as well', async function () {
    const engine = new RosterGesture(() => undefined)
    const drops: string[] = []
    for (const [key, y] of [
      ['defense-P', 100],
      ['defense-C', 100 + 48 + ROSTER_CARD_GAP]
    ] as const)
      engine.targets.set(key, {
        measure: async () => ({ x: 100, y, width: 200, height: 48 }),
        drop: () => drops.push(key)
      })
    const middle = 148 + ROSTER_CARD_GAP / 2
    for (const y of [middle - 1, middle + 1]) {
      engine.begin(1, 'One', { x: 0, y: 0 })
      await engine.move({ x: 150, y })
      await engine.release({ x: 150, y })
    }
    expect(drops).deep.equals(['defense-P', 'defense-C'])
  })
  for (const height of [80, 120, 240]) {
    for (const reversed of [false, true]) {
      it(`drops on the visible SS/P edge instead of neighboring padding at ${height}px (reversed ${reversed})`, async function () {
        const engine = new RosterGesture(() => undefined)
        const drops: string[] = []
        const cardHeight = Math.max(12, Math.min(36, height * 0.18))
        const targets = [
          [
            'defense-P',
            { x: 105, y: height * 0.51, width: 90, height: cardHeight }
          ],
          [
            'defense-SS',
            { x: 54, y: height * 0.3, width: 90, height: cardHeight }
          ]
        ] as const
        for (const [key, rect] of reversed ? [...targets].reverse() : targets)
          engine.targets.set(key, {
            measure: async () => rect,
            drop: () => drops.push(key)
          })
        for (const point of [
          { x: 120, y: height * 0.3 + cardHeight - 1 },
          { x: 120, y: height * 0.51 + 1 }
        ]) {
          engine.begin(1, 'One', { x: 0, y: 0 })
          await engine.move(point)
          await engine.release(point)
        }
        expect(drops).deep.equals(['defense-SS', 'defense-P'])
      })
    }
  }
  it('takes a drop anywhere below the top of the end target, inside its list, as the end', async function () {
    const engine = new RosterGesture(() => undefined)
    const drops: string[] = []
    const clip = async (): Promise<typeof box> => ({
      x: 100,
      y: 0,
      width: 200,
      height: 600
    })
    engine.targets.set('lineup-0', {
      measure: async () => ({ x: 100, y: 100, width: 200, height: 48 }),
      clip,
      insertion: 'row',
      drop: () => drops.push('row')
    })
    engine.targets.set('lineup-end', {
      measure: async () => ({ x: 100, y: 164, width: 200, height: 73 }),
      clip,
      insertion: 'end',
      drop: (_, edge) => drops.push(`end ${edge}`)
    })
    for (const y of [170, 236, 400, 599]) {
      engine.begin(1, 'One', { x: 0, y: 0 })
      await engine.move({ x: 150, y })
      expect(engine.preview?.target).equals('lineup-end')
      await engine.release({ x: 150, y })
    }
    // The gap between the last card and the end target is split between
    // them; below the list nothing takes the drop.
    for (const [y, target] of [
      [152, 'lineup-0'],
      [160, 'lineup-end'],
      [700, undefined]
    ] as const) {
      engine.begin(1, 'One', { x: 0, y: 0 })
      await engine.move({ x: 150, y })
      expect(engine.preview?.target).equals(target)
      await engine.release({ x: 150, y })
    }
    expect(drops).deep.equals([
      'end before',
      'end before',
      'end before',
      'end before',
      'row',
      'end before'
    ])
  })
  it('keeps an end target with no list to bound it to its own card and half gaps', async function () {
    const engine = new RosterGesture(() => undefined)
    const drops: number[] = []
    engine.targets.set('lineup-end', {
      measure: async () => ({ x: 100, y: 164, width: 200, height: 73 }),
      insertion: 'end',
      drop: id => drops.push(id)
    })
    for (const y of [237 + ROSTER_CARD_GAP / 2 - 1, 400]) {
      engine.begin(1, 'One', { x: 0, y: 0 })
      await engine.move({ x: 150, y })
      await engine.release({ x: 150, y })
    }
    expect(drops).deep.equals([1])
  })
  it('auto-scrolls only an active drag at a visible edge and remeasures', async function () {
    const deltas: number[] = []
    const engine = new RosterGesture(() => undefined)
    engine.scrolls.set('list', {
      measure: async () => box,
      scroll: delta => deltas.push(delta)
    })
    await engine.tick()
    engine.begin(1, 'One', { x: 0, y: 0 })
    await engine.tick()
    for (const point of [
      { x: 120, y: 110 },
      { x: 120, y: 290 },
      { x: 120, y: 200 },
      { x: 500, y: 290 }
    ]) {
      await engine.move(point)
      await engine.tick()
    }
    expect(deltas).deep.equals([-18, 18])
    engine.scrolls.set('list', {
      measure: async () => {
        engine.cancel()
        return box
      },
      scroll: delta => deltas.push(delta)
    })
    await engine.tick()
    expect(deltas).deep.equals([-18, 18])
  })
  it('keeps a stationary drop zone in the middle of short scroll regions', async function () {
    const deltas: number[] = []
    const engine = new RosterGesture(() => undefined)
    engine.scrolls.set('short field', {
      measure: async () => ({ x: 0, y: 0, width: 200, height: 52 }),
      scroll: delta => deltas.push(delta)
    })
    engine.begin(1, 'Player', { x: 100, y: 70 })
    await engine.move({ x: 100, y: 26 })
    await engine.tick()
    expect(deltas).deep.equals([])
    await engine.move({ x: 100, y: 2 })
    await engine.tick()
    await engine.move({ x: 100, y: 50 })
    await engine.tick()
    expect(deltas).deep.equals([-18, 18])
    engine.cancel()
  })
  it('freezes full-card geometry, keeps the grab offset and follows scroll without gap feedback', async function () {
    const engine = new RosterGesture(() => undefined)
    const observed: Array<RosterPreview | null> = []
    engine.listeners.add(p => observed.push(p))
    const clip = async (): Promise<typeof box> => ({
      x: 0,
      y: 0,
      width: 300,
      height: 500
    })
    let offset = 0
    let targetY = 100
    const drops: Array<[number, string | undefined]> = []
    engine.scrolls.set('lineup', {
      measure: clip,
      offset: () => offset,
      scroll: dy => {
        offset += dy
      }
    })
    engine.sources.set('source', {
      measure: async () => ({ x: 100, y: 40, width: 120, height: 48 }),
      clip,
      content: 'full card'
    })
    engine.targets.set('lineup-source', {
      measure: async () => ({ x: 100, y: 40, width: 120, height: 48 }),
      clip,
      insertion: 'row',
      drop: () => {
        throw new Error('source cannot receive itself')
      }
    })
    engine.targets.set('lineup-1', {
      measure: async () => ({ x: 100, y: targetY, width: 120, height: 48 }),
      clip,
      insertion: 'row',
      drop: (id, edge) => drops.push([id, edge])
    })
    engine.begin(7, 'Seven', { x: 111, y: 53 }, 'source')
    await engine.move({ x: 120, y: 55 })
    expect(engine.preview?.cardRect).deep.equals({
      x: 100,
      y: 40,
      width: 120,
      height: 48
    })
    expect(engine.preview?.grab).deep.equals({ x: 11, y: 13 })
    expect(engine.preview?.target).equals('lineup-1')
    expect(engine.preview?.edge).equals('before')
    targetY = 250 // opening the preview gap cannot move its logical target
    await engine.move({ x: 120, y: 80 })
    expect(engine.preview?.edge).equals('after')
    offset = 20
    await engine.move({ x: 120, y: 35 })
    expect(engine.preview?.target).equals('lineup-1')
    expect(engine.preview?.edge).equals('before')
    await engine.release({ x: 120, y: 35 })
    expect(drops).deep.equals([[7, 'before']])
    expect(observed.at(-1)).equals(null)
    engine.begin(7, 'Seven', { x: 111, y: 53 }, 'source')
    await engine.move({ x: 450, y: 35 })
    expect(engine.preview?.target).equals(undefined)
    engine.cancel()
    expect(engine.preview).equals(null)
  })
  it('closes the gap a dragged card leaves by its height plus the card gap', async function () {
    const engine = new RosterGesture(() => undefined)
    const clip = async (): Promise<typeof box> => ({
      x: 0,
      y: 0,
      width: 300,
      height: 500
    })
    engine.sources.set('source', {
      measure: async () => ({ x: 100, y: 40, width: 120, height: 48 }),
      clip,
      content: 'full card'
    })
    // The next card down, one card and one gap below the dragged one.
    const below = 40 + 48 + ROSTER_CARD_GAP
    engine.targets.set('lineup-1', {
      measure: async () => ({ x: 100, y: below, width: 120, height: 48 }),
      clip,
      insertion: 'row',
      drop: () => undefined
    })
    engine.begin(7, 'Seven', { x: 111, y: 53 }, 'source')
    // With the dragged card lifted out, the next card moves up into its place:
    // its top is exactly where the dragged card's top was, and it takes half
    // a gap above that.
    await engine.move({ x: 120, y: 40 - ROSTER_CARD_GAP / 2 })
    expect(engine.preview?.target).equals('lineup-1')
    await engine.move({ x: 120, y: 39 - ROSTER_CARD_GAP / 2 })
    expect(engine.preview?.target).equals(undefined)
    engine.cancel()
  })

  describe('division rows, which abut', function () {
    const HEIGHT = 72
    const TOP = 100
    /** Drags the row at `from` of three and answers where a release at `y` drops it. */
    const dropped = async (
      from: number,
      y: number
    ): Promise<{ hover?: string; drops: string[] }> => {
      const engine = new RosterGesture(() => undefined)
      const drops: string[] = []
      const rect = (index: number): typeof box => ({
        x: 0,
        y: TOP + index * HEIGHT,
        width: 300,
        height: HEIGHT
      })
      for (let index = 0; index < 3; index++) {
        engine.sources.set(String(index), {
          measure: async () => rect(index),
          content: null
        })
        engine.targets.set(`division-${index}`, {
          measure: async () => rect(index),
          insertion: 'row',
          drop: (_, edge) => drops.push(`${index} ${edge}`)
        })
      }
      const start = { x: 20, y: rect(from).y + HEIGHT / 2 }
      engine.begin(from + 1, 'Row', start, String(from))
      await engine.move({ x: 40, y: start.y })
      await engine.move({ x: 40, y })
      const hover =
        engine.preview?.target == null
          ? undefined
          : `${engine.preview.target.slice(9)} ${engine.preview.edge}`
      await engine.release({ x: 40, y })
      return { hover, drops }
    }
    for (const from of [0, 1, 2]) {
      const others = [0, 1, 2].filter(index => index !== from)
      it(`takes row ${from + 1} into the half of the row drawn under it`, async function () {
        for (const [place, index] of others.entries()) {
          // Drawn with the lifted row closed: the others stand on each other.
          const top = TOP + place * HEIGHT
          for (const [at, edge] of [
            [1, 'before'],
            [21, 'before'],
            [HEIGHT / 2 - 1, 'before'],
            [HEIGHT / 2 + 1, 'after'],
            [HEIGHT - 1, 'after']
          ] as const) {
            const wanted = `${index} ${edge}`
            const { hover, drops } = await dropped(from, top + at)
            expect(hover, `hover ${wanted} at ${at}`).equals(wanted)
            expect(drops, `drop ${wanted} at ${at}`).deep.equals([wanted])
          }
        }
      })
      it(`takes row ${from + 1} into the gap below the last as the end`, async function () {
        const end = TOP + 2 * HEIGHT
        for (const at of [1, HEIGHT / 2, HEIGHT - 1])
          expect((await dropped(from, end + at)).drops).deep.equals([
            `${others[1]} after`
          ])
        // Past the list nothing takes it.
        expect((await dropped(from, end + HEIGHT + 20)).drops).deep.equals([])
      })
    }
  })

  it('leaves a fixed target where it is when a card above it lifts', async function () {
    const engine = new RosterGesture(() => undefined)
    // The pitcher's card, and the catcher's spot below it on the field.
    engine.sources.set('P', {
      measure: async () => ({ x: 100, y: 40, width: 120, height: 36 }),
      content: 'pitcher'
    })
    const drops: number[] = []
    engine.targets.set('defense-C', {
      measure: async () => ({ x: 100, y: 120, width: 120, height: 36 }),
      fixed: true,
      drop: id => drops.push(id)
    })
    engine.begin(1, 'One', { x: 160, y: 58 }, 'P')
    await engine.move({ x: 160, y: 150 })
    expect(engine.preview?.target).equals('defense-C')
    expect(await engine.release({ x: 160, y: 150 })).equals(true)
    expect(drops).deep.equals([1])
  })

  it('ignores stale source measurements and cancels failed measurements', async function () {
    const engine = new RosterGesture(() => undefined)
    let finish!: (value: typeof box) => void
    engine.sources.set('source', {
      measure: async () =>
        await new Promise(resolve => {
          finish = resolve
        }),
      content: null
    })
    engine.begin(1, 'One', { x: 0, y: 0 }, 'source')
    engine.cancel()
    finish(box)
    await engine.move({ x: 10, y: 10 })
    expect(engine.preview).equals(null)
    engine.sources.set('source', {
      measure: async () => {
        throw new Error('unmounted')
      },
      content: null
    })
    engine.begin(1, 'One', { x: 0, y: 0 }, 'source')
    await engine.move({ x: 10, y: 10 })
    expect(engine.active).equals(null)
  })

  describe('a page that scrolls past its edges', function () {
    /** A page at `box`, registered as `past`, that keeps every speed set. */
    // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
    function page() {
      const speeds: number[] = []
      const deltas: number[] = []
      let offset = 0
      const engine = new RosterGesture(() => undefined)
      engine.scrolls.set('page', {
        edge: 'past',
        measure: async () => box,
        offset: () => offset,
        scroll: delta => deltas.push(delta),
        setVelocity: v => speeds.push(v)
      })
      return {
        engine,
        speeds,
        deltas,
        scrollTo: (y: number) => {
          offset = y
        }
      }
    }
    async function at(
      engine: RosterGesture,
      point: { x: number; y: number }
    ): Promise<void> {
      await engine.move(point)
      await engine.tick()
    }
    /** Lifts a row, past the lift's own reset of the page's speed. */
    function lift(p: ReturnType<typeof page>): void {
      p.engine.begin(1, 'One', { x: 150, y: 200 })
      p.speeds.length = 0
    }
    it('T1: leaves the page still more than 12 px inside both edges', async function () {
      const p = page()
      lift(p)
      for (const y of [150, 200, 287, 113]) await at(p.engine, { x: 150, y })
      expect(p.speeds).deep.equals([0, 0, 0, 0])
      expect(p.deltas).deep.equals([])
    })
    it('T2: scrolls slowly from 12 px inside an edge and faster past it, up to 150 px/s', async function () {
      const p = page()
      lift(p)
      for (const y of [288, 294, 300, 330, 360, 420]) {
        await at(p.engine, { x: 150, y })
      }
      const [band, inside, edge, thirty, sixty, beyond] = p.speeds
      expect([band, inside, edge]).deep.equals([38, 38, 38])
      expect(thirty).closeTo(94, 1)
      expect([sixty, beyond]).deep.equals([150, 150])
      p.speeds.length = 0
      for (const y of [112, 106, 100, 70, 40, -20]) {
        await at(p.engine, { x: 150, y })
      }
      expect(p.speeds.slice(0, 3)).deep.equals([-38, -38, -38])
      expect(p.speeds[3]).closeTo(-94, 1)
      expect(p.speeds.slice(4)).deep.equals([-150, -150])
      expect(p.deltas).deep.equals([])
    })
    it('T3: leaves the page still for a point past an edge but beside the page', async function () {
      const p = page()
      lift(p)
      await at(p.engine, { x: 99, y: 330 })
      await at(p.engine, { x: 201, y: 40 })
      expect(p.speeds).deep.equals([0, 0])
    })
    it('T4: steps a list with no edge as before, in its 36 px band, and sets it no speed', async function () {
      const deltas: number[] = []
      const speeds: number[] = []
      const engine = new RosterGesture(() => undefined)
      engine.scrolls.set('list', {
        measure: async () => box,
        scroll: delta => deltas.push(delta),
        setVelocity: v => speeds.push(v)
      })
      engine.begin(1, 'One', { x: 150, y: 200 })
      for (const y of [130, 140, 270, 260, 330]) await at(engine, { x: 150, y })
      expect(deltas).deep.equals([-18, 18])
      engine.cancel()
      expect(speeds).deep.equals([])
    })
    it('T5: sets no speed before the drag moves, and stops the page on drop and on cancel', async function () {
      const p = page()
      await p.engine.tick()
      p.engine.begin(1, 'One', { x: 150, y: 296 })
      await p.engine.move({ x: 151, y: 297 })
      await p.engine.tick()
      // Only the lift's own reset: no speed from a drag that has not moved.
      expect(p.speeds).deep.equals([0])
      p.speeds.length = 0
      await at(p.engine, { x: 150, y: 330 })
      expect(p.speeds.at(-1)).closeTo(94, 1)
      await p.engine.release({ x: 150, y: 330 })
      expect(p.speeds.at(-1)).equals(0)
      p.engine.begin(1, 'One', { x: 150, y: 200 })
      await at(p.engine, { x: 150, y: 330 })
      expect(p.speeds.at(-1)).closeTo(94, 1)
      p.engine.cancel()
      expect(p.speeds.at(-1)).equals(0)
    })
    it('moves targets in no list of their own with the page as it scrolls', async function () {
      const p = page()
      const drops: number[] = []
      const row = { x: 100, y: 240, width: 100, height: 40 }
      p.engine.sources.set('source', {
        measure: async () => ({ ...row, y: 120 }),
        content: null
      })
      p.engine.targets.set('row', {
        measure: async () => row,
        drop: id => drops.push(id)
      })
      p.engine.begin(1, 'One', { x: 150, y: 130 }, 'source')
      await at(p.engine, { x: 150, y: 200 })
      // The page has carried the row up 60 px since the lift: from 184 (its
      // place once the lifted card's slot closes) to 124.
      p.scrollTo(60)
      await p.engine.release({ x: 150, y: 140 })
      expect(drops).deep.equals([1])
    })
    it('reads the page’s offset once per move, however many rows it holds', async function () {
      let reads = 0
      const engine = new RosterGesture(() => undefined)
      engine.scrolls.set('page', {
        edge: 'past',
        measure: async () => box,
        offset: () => {
          reads++
          return 0
        },
        scroll: () => undefined,
        setVelocity: () => undefined
      })
      engine.sources.set('source', {
        measure: async () => ({ x: 100, y: 100, width: 100, height: 20 }),
        content: null
      })
      for (let i = 0; i < 12; i++)
        engine.targets.set('row-' + i, {
          measure: async () => ({
            x: 100,
            y: 100 + i * 24,
            width: 100,
            height: 20
          }),
          drop: () => undefined
        })
      engine.begin(1, 'One', { x: 150, y: 110 }, 'source')
      await engine.move({ x: 150, y: 150 })
      reads = 0
      await engine.move({ x: 150, y: 160 })
      expect(reads).equals(1)
      // Each row below the lifted one moves up into its closed slot: row 4,
      // at 160 once its 36 px are taken back, is under the point.
      expect(engine.preview?.target).equals('row-4')
      engine.cancel()
    })
  })

  it('tells of a card held by a drag or by the keyboard, once as it is and once as none is', async function () {
    const engine = new RosterGesture(() => undefined)
    const told: boolean[] = []
    engine.busyListeners.add(busy => told.push(busy))
    engine.cancel()
    expect(told).deep.equals([])
    engine.begin(1, 'One', { x: 0, y: 0 })
    expect(engine.busy).equals(true)
    await engine.move({ x: 120, y: 120 })
    expect(told).deep.equals([true])
    await engine.release({ x: 120, y: 120 })
    expect(engine.busy).equals(false)
    expect(told).deep.equals([true, false])
    engine.begin(2, 'Two', { x: 0, y: 0 })
    engine.cancel()
    expect(told).deep.equals([true, false, true, false])
    // Grabbed from the keyboard, with a drag begun and dropped meanwhile.
    const letGo = engine.grab('row')
    engine.begin(3, 'Three', { x: 0, y: 0 })
    engine.cancel()
    expect(engine.busy).equals(true)
    expect(told.slice(4)).deep.equals([true])
    letGo()
    expect(engine.busy).equals(false)
    expect(told.slice(4)).deep.equals([true, false])
  })
})

describe('a roster card let go with no drop', function () {
  const at = { x: 0, y: 100, width: 100, height: 40 }
  const next = { x: 0, y: 156, width: 100, height: 40 }
  const pause = async (ms: number): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
  /** A list of two rows, scrolled by `list.offset`, and its clip. */
  function rows(): {
    engine: RosterGesture
    list: { offset: number; measures: number; shift: number }
    drops: string[]
    told: () => number
  } {
    const engine = new RosterGesture(() => undefined)
    engine.carries = true
    const list = { offset: 0, measures: 0, shift: 0 }
    const drops: string[] = []
    let told = 0
    const clip = async (): Promise<typeof at> => ({
      x: 0,
      y: 80,
      width: 100,
      height: 400
    })
    engine.scrolls.set('list', {
      measure: clip,
      scroll: () => undefined,
      offset: () => list.offset
    })
    const measure = (rect: typeof at) => async () => {
      list.measures++
      return { ...rect, y: rect.y - list.offset + list.shift }
    }
    engine.sources.set('one', { measure: measure(at), clip, content: null })
    engine.sources.set('two', { measure: measure(next), clip, content: null })
    engine.targets.set('row-1', {
      measure: measure(next),
      clip,
      insertion: 'row',
      drop: (id, edge) => drops.push(`${id} ${String(edge)}`)
    })
    engine.returnListeners.add(() => {
      told++
    })
    return { engine, list, drops, told: () => told }
  }
  const letGo = async (
    engine: RosterGesture,
    point = { x: 900, y: 900 }
  ): Promise<void> => {
    engine.begin(1, 'One', { x: 10, y: 110 }, 'one')
    await engine.move(point)
    await engine.release(point)
  }

  it('is on its way back to its place until it lands', async function () {
    const { engine, told } = rows()
    await letGo(engine)
    expect(engine.active).equals(null)
    const back = engine.returning.get('one')!
    expect(back).includes({ source: 'one', offset: 0, inView: true })
    expect(back.home).deep.equals(at)
    // An end that belongs to another return lands nothing.
    engine.land('one', back.id + 1)
    engine.land('two', back.id)
    expect(engine.returning.size).equals(1)
    expect(told()).equals(0)
    engine.land('one', back.id)
    expect(engine.returning.size).equals(0)
    expect(told()).equals(1)
  })

  it('is held no more once it is back in its place, or its group has gone', async function () {
    const { engine } = rows()
    const told: boolean[] = []
    engine.busyListeners.add(busy => told.push(busy))
    await letGo(engine)
    expect(engine.busy).equals(true)
    expect(told.splice(0)).deep.equals([true])
    engine.land('one', engine.returning.get('one')!.id)
    expect(engine.busy).equals(false)
    expect(told.splice(0)).deep.equals([false])
    // Refused by the target it was let go on, it goes back too.
    engine.targets.get('row-1')!.drop = () => false
    await letGo(engine, { x: 50, y: 130 })
    expect(engine.returning.size).equals(1)
    expect(told.at(-1)).equals(true)
    engine.stopCarrying()
    expect(engine.returning.size).equals(0)
    expect(told.at(-1)).equals(false)
  })

  it('comes back from a cancelled drag, but not from a tap, nor where nothing draws it', async function () {
    const { engine } = rows()
    engine.begin(1, 'One', { x: 10, y: 110 }, 'one')
    await engine.move({ x: 300, y: 300 })
    engine.cancel()
    expect(engine.returning.has('one')).equals(true)
    engine.returning.clear()
    engine.begin(1, 'One', { x: 10, y: 110 }, 'one')
    await engine.move({ x: 11, y: 110 })
    engine.cancel()
    expect(engine.returning.size).equals(0)
    engine.carries = false
    await letGo(engine)
    expect(engine.returning.size).equals(0)
    // Cancelled before it was measured, it never left.
    engine.carries = true
    engine.begin(2, 'Two', { x: 10, y: 160 }, 'two')
    engine.cancel()
    expect(engine.returning.size).equals(0)
  })

  it('is where its place has scrolled to, in view or not', async function () {
    const { engine, list } = rows()
    engine.begin(1, 'One', { x: 10, y: 110 }, 'one')
    await engine.move({ x: 300, y: 300 })
    list.offset = 18
    engine.cancel()
    expect(engine.returning.get('one')).includes({ inView: true, offset: 18 })
    expect(engine.returning.get('one')!.home.y).equals(82)
    engine.begin(1, 'One', { x: 10, y: 92 }, 'one')
    await engine.move({ x: 300, y: 300 })
    list.offset = 90
    engine.cancel()
    expect(engine.returning.get('one')!.inView).equals(false)
    expect(engine.returning.get('one')!.home.y).equals(10)
  })

  it('lands at once on a target that takes it, and goes back from one that refuses it', async function () {
    const { engine, drops, told } = rows()
    await letGo(engine, { x: 50, y: 130 })
    expect(drops).deep.equals(['1 after'])
    expect(engine.returning.size).equals(0)
    expect(engine.restores).equals(false)
    // A place that takes it without making room for it.
    engine.targets.get('row-1')!.insertion = undefined
    await letGo(engine, { x: 50, y: 130 })
    expect(drops).has.length(2)
    expect(engine.returning.size).equals(0)
    expect(told()).equals(0)
    for (const insertion of [undefined, 'row' as const]) {
      const row = engine.targets.get('row-1')!
      row.insertion = insertion
      row.drop = () => false
      await letGo(engine, { x: 50, y: 130 })
      expect(engine.returning.get('one')!.home).deep.equals(at)
      expect(engine.restores).equals(true)
      engine.returning.clear()
    }
    expect(told()).equals(2)
  })

  it('is held at once when picked up on its way, with the places its list comes to rest at', async function () {
    const { engine, list, drops } = rows()
    await letGo(engine)
    const { measures } = list
    // Its list is still opening: a measure now would be of moving rows.
    list.shift = -30
    engine.begin(1, 'One', { x: 10, y: 170 }, 'one')
    expect(engine.returning.size).equals(0)
    expect(engine.preview?.cardRect).deep.equals(at)
    // Pressed below its place, it is held by its lower edge.
    expect(engine.preview?.grab).deep.equals({ x: 10, y: 40 })
    // The row below takes the drop where it stands at rest, the held card's
    // place closed: from 100 to 140.
    await engine.move({ x: 50, y: 105 })
    expect(engine.preview).includes({ target: 'row-1', edge: 'before' })
    await engine.move({ x: 50, y: 135 })
    expect(engine.preview).includes({ target: 'row-1', edge: 'after' })
    await engine.release({ x: 50, y: 135 })
    expect(drops).deep.equals(['1 after'])
    expect(list.measures).equals(measures)
  })

  it('keeps those places true where the list had scrolled before it was let go', async function () {
    const { engine, list } = rows()
    engine.begin(1, 'One', { x: 10, y: 110 }, 'one')
    await engine.move({ x: 300, y: 300 })
    list.offset = 18
    engine.cancel()
    engine.begin(1, 'One', { x: 10, y: 92 }, 'one')
    expect(engine.preview?.cardRect?.y).equals(82)
    await engine.move({ x: 50, y: 87 })
    expect(engine.preview).includes({ target: 'row-1', edge: 'before' })
    list.offset = 28
    await engine.move({ x: 50, y: 107 })
    expect(engine.preview).includes({ target: 'row-1', edge: 'after' })
  })

  it('is held where its place has scrolled to since it was let go', async function () {
    for (const [source, middle, y] of [
      ['one', 102, 82],
      ['two', 158, 138]
    ] as const) {
      const { engine, list, drops } = rows()
      engine.sources.get('two')!.target = 'row-1'
      await letGo(engine)
      const { measures } = list
      list.offset = 18
      engine.begin(3, 'Held', { x: 10, y: middle }, source)
      expect(engine.preview?.cardRect?.y, source).equals(y)
      expect(engine.preview?.grab, source).deep.equals({ x: 10, y: 20 })
      expect(list.measures, source).equals(measures)
      if (source === 'two') continue
      // The row below stands 18 higher too, the held card's place closed.
      await engine.move({ x: 50, y: 87 })
      await engine.release({ x: 50, y: 87 })
      expect(drops).deep.equals(['3 before'])
    }
  })

  it('is measured afresh once its list has settled, or where another change moves it', async function () {
    const { engine, list } = rows()
    await letGo(engine)
    let { measures } = list
    engine.listMoves(20)
    engine.begin(1, 'One', { x: 10, y: 110 }, 'one')
    expect(engine.preview).equals(null)
    await engine.move({ x: 300, y: 300 })
    expect(list.measures).greaterThan(measures)
    engine.cancel()
    await pause(230)
    measures = list.measures
    engine.begin(1, 'One', { x: 10, y: 110 }, 'one')
    await engine.move({ x: 300, y: 300 })
    expect(list.measures).greaterThan(measures)
  })

  it('has another card of the list held at once where its place is known, unless a target took the last one', async function () {
    const { engine, list, drops } = rows()
    engine.sources.get('two')!.target = 'row-1'
    await letGo(engine)
    list.shift = -30
    let { measures } = list
    engine.begin(2, 'Two', { x: 10, y: 160 }, 'two')
    expect(engine.preview?.cardRect).deep.equals(next)
    expect(list.measures).equals(measures)
    engine.cancel()
    list.shift = 0
    await pause(230)
    engine.targets.get('row-1')!.insertion = undefined
    await letGo(engine, { x: 50, y: 130 })
    expect(drops).has.length(1)
    // The card it took is in a place of its own that is as it was.
    engine.begin(1, 'One', { x: 10, y: 110 }, 'one')
    expect(engine.preview?.cardRect).deep.equals(at)
    await engine.move({ x: 50, y: 130 })
    await engine.release({ x: 50, y: 130 })
    measures = list.measures
    engine.begin(2, 'Two', { x: 10, y: 160 }, 'two')
    expect(engine.preview).equals(null)
    await engine.move({ x: 300, y: 300 })
    expect(list.measures).greaterThan(measures)
  })

  it('has another card wait for the list to settle before it is measured', async function () {
    const { engine, list } = rows()
    await letGo(engine)
    list.shift = -30
    const { measures } = list
    engine.begin(2, 'Two', { x: 10, y: 160 }, 'two')
    await pause(60)
    expect(list.measures).equals(measures)
    list.shift = 0
    await engine.move({ x: 300, y: 300 })
    expect(engine.preview?.cardRect).deep.equals(next)
    // The first is still on its way, or landed by its own drawing.
    expect(engine.returning.has('one')).equals(true)
  })
})
