import { expect } from 'chai'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'mocha'

import { runLabeling } from './cli'
import { type Batch, normalizeRejections, parseLabels, validate } from './labels'
import {
  check,
  initLedger,
  type Ledger,
  loadLedger,
  nextBatches,
  renderPrompt,
  saveLedger,
  summary
} from './ledger'

const ROLES: Batch = {
  batch: 'roles-0001',
  kind: 'roles',
  items: [
    {
      id: 'r-a-1000',
      image: 'r-a-1000.jpg',
      boxes: [
        { n: 1, cls: 'person', xyxy: [1, 2, 3, 4] },
        { n: 2, cls: 'sports ball', xyxy: [5, 6, 7, 8] },
        { n: 3, cls: 'baseball glove', xyxy: [9, 9, 10, 10] }
      ]
    },
    { id: 'r-a-2000', image: 'r-a-2000.jpg', boxes: [] }
  ]
}

const MOMENTS: Batch = {
  batch: 'moments-0001',
  kind: 'moments',
  items: [
    {
      id: 'm-g-1',
      image: 'm-g-1.jpg',
      angles: [
        { letter: 'A', videoId: 'vid_1', slot: 'first' },
        { letter: 'B', videoId: 'vid_2', slot: 'home' }
      ]
    }
  ]
}

const SCENE = { phase: 'set', infield: 5, defenders: 8, runners: 0, note: 'Pitcher set.' }

function goodRoles(): Record<string, unknown> {
  return {
    batch: 'roles-0001',
    kind: 'roles',
    labels: [
      {
        id: 'r-a-1000',
        scene: SCENE,
        boxes: [
          { n: 1, label: 'pitcher', confidence: 0.95 },
          { n: 2, label: 'ball', gameBall: true, confidence: 0.6, why: 'Ball or base.' },
          { n: 3, label: 'glove', confidence: 0.9 }
        ],
        ballsUnboxed: []
      },
      {
        id: 'r-a-2000',
        scene: SCENE,
        boxes: [],
        ballsUnboxed: [{ point: [640, 300], gameBall: false }]
      }
    ]
  }
}

function goodMoments(): Record<string, unknown> {
  return {
    batch: 'moments-0001',
    kind: 'moments',
    labels: [
      {
        id: 'm-g-1',
        state: 'inPlay',
        ballZone: 'outfieldR',
        actionAngles: ['A', 'B'],
        pick: 'A',
        rule: 'ballZone',
        confidence: 0.8
      }
    ]
  }
}

describe('checking labels against their batch', function () {
  it('accepts labels that answer every item and box', function () {
    expect(validate(ROLES, goodRoles())).deep.equals([])
    expect(validate(MOMENTS, goodMoments())).deep.equals([])
  })

  it('rejects a box that is not in the batch, a label its class cannot have, and a box left out', function () {
    const labels = goodRoles()
    const [first] = labels.labels as Array<{ boxes: unknown[] }>
    first.boxes = [
      { n: 1, label: 'ball', gameBall: false, confidence: 0.9 },
      { n: 9, label: 'pitcher', confidence: 0.9 },
      { n: 1, label: 'catcher', confidence: 0.9 },
      'x'
    ]
    expect(validate(ROLES, labels)).deep.equals([
      'item 1 (r-a-1000) box 1: "ball" is not one of pitcher, catcher, batter, fielder, runner, umpire, coach, otherPerson, notAPerson',
      'item 1 (r-a-1000) box 2: box 9 is not in the batch',
      'item 1 (r-a-1000) box 3: box 1 labeled twice',
      'item 1 (r-a-1000) box 4: not an object',
      'item 1 (r-a-1000): boxes 2, 3 have no label'
    ])
  })

  it('needs a scene, a confidence per box and gameBall on balls only; why is optional on the first pass', function () {
    const labels = goodRoles()
    const [first, second] = labels.labels as Array<Record<string, unknown>>
    first.scene = { ...SCENE, phase: 'nap', infield: -1, note: 3 }
    first.boxes = [
      { n: 1, label: 'pitcher', confidence: 0.5 },
      { n: 2, label: 'ball', confidence: 2 },
      { n: 3, label: 'glove', gameBall: false, confidence: 0.9, why: 7 }
    ]
    second.scene = 'set'
    second.ballsUnboxed = [{ point: [1], gameBall: 'yes' }, 'x']
    expect(validate(ROLES, labels)).deep.equals([
      'item 1 (r-a-1000): scene.phase "nap" is not one of set, pitch, inPlay, playAtBase, dead, warmup, notInGame',
      'item 1 (r-a-1000): scene.infield must be a whole number',
      'item 1 (r-a-1000): scene.note must be a sentence',
      'item 1 (r-a-1000) box 2: missing gameBall',
      'item 1 (r-a-1000) box 2: confidence must be a number from 0 to 1',
      'item 1 (r-a-1000) box 2: gameBall must be true or false',
      'item 1 (r-a-1000) box 3: unexpected gameBall',
      'item 1 (r-a-1000) box 3: why must be a sentence',
      'item 2 (r-a-2000): scene must be an object',
      'item 2 (r-a-2000) ballsUnboxed 1: point must be [x, y]',
      'item 2 (r-a-2000) ballsUnboxed 1: gameBall must be true or false',
      'item 2 (r-a-2000) ballsUnboxed 2: not an object'
    ])
    second.ballsUnboxed = null
    second.boxes = 'none'
    expect(validate(ROLES, labels)).to.include.members([
      'item 2 (r-a-2000): boxes is not a list',
      'item 2 (r-a-2000): ballsUnboxed must be a list, [] when there are none'
    ])
  })

  it('turns a rejection word from another class into the word of the box class', function () {
    const labels = goodRoles()
    const [first] = labels.labels as Array<{ boxes: Array<Record<string, unknown>> }>
    first.boxes[0] = { n: 1, label: 'wrong', confidence: 0.9 }
    first.boxes[1] = { n: 2, label: 'notAPerson', gameBall: true, confidence: 0.9 }
    first.boxes[2] = { n: 3, label: 'notBall', confidence: 0.9 }
    expect(normalizeRejections(ROLES, labels)).equals(3)
    expect(first.boxes.map(box => box.label)).deep.equals(['notAPerson', 'notBall', 'wrong'])
    expect(first.boxes[1]).not.have.property('gameBall')
    expect(validate(ROLES, labels)).deep.equals([])
    expect(normalizeRejections(ROLES, labels)).equals(0)
    expect(normalizeRejections(MOMENTS, labels)).equals(0)
    expect(normalizeRejections(ROLES, null)).equals(0)
    expect(normalizeRejections(ROLES, { labels: ['x', { id: 'nope', boxes: [] }, { id: 'r-a-1000', boxes: ['x', { n: 9, label: 'wrong' }] }] })).equals(0)
  })

  it('checks a panel answer against its method and needs a why on every flagged box', function () {
    const panel: Batch = {
      ...ROLES,
      batch: 'panel-story-0001',
      kind: 'rolesPanel',
      method: 'story',
      items: [{ ...(ROLES.items[0] as object), flagged: [1] } as Batch['items'][number]]
    }
    const [first] = goodRoles().labels as unknown[]
    const answer = { batch: 'panel-story-0001', kind: 'rolesPanel', method: 'census', labels: [first] }
    expect(validate(panel, answer)).deep.equals([
      'file: method must be story',
      'item 1 (r-a-1000) box 1: missing why'
    ])
    const fixed = JSON.parse(JSON.stringify(answer))
    fixed.method = 'story'
    fixed.labels[0].boxes[0].why = 'The one on the rubber.'
    expect(validate(panel, fixed)).deep.equals([])
  })

  it('rejects angle letters the moment did not have, unknown values and a bad confidence', function () {
    const labels = goodMoments()
    const [label] = labels.labels as Array<Record<string, unknown>>
    Object.assign(label, {
      state: 'running',
      ballZone: 'parking',
      actionAngles: ['A', 'C'],
      pick: 'C',
      rule: 'vibes',
      confidence: 2
    })
    expect(validate(MOMENTS, labels)).deep.equals([
      'item 1 (m-g-1): state "running" is not one of between, set, pitch, inPlay, playAtBase, dead',
      'item 1 (m-g-1): ballZone "parking" is not one of infieldL, infieldC, infieldR, outfieldL, outfieldC, outfieldR, foulL, foulR, home, unknown',
      'item 1 (m-g-1): rule "vibes" is not one of pitcherCatcher, ballZone, runnerAtBase, hold',
      'item 1 (m-g-1): pick "C" is not one of A, B',
      'item 1 (m-g-1): actionAngles must list only A, B',
      'item 1 (m-g-1): confidence must be a number from 0 to 1'
    ])
    label.actionAngles = ['A', 'A']
    label.extra = true
    expect(validate(MOMENTS, labels)).to.include.members([
      'item 1 (m-g-1): unexpected extra',
      'item 1 (m-g-1): actionAngles repeats a letter'
    ])
  })

  it('accepts a play label naming a path per angle, and rejects paths that are not there', function () {
    const plays: Batch = {
      batch: 'plays-0001',
      kind: 'plays',
      items: [
        {
          id: 'm-g-1',
          image: 'm-g-1.jpg',
          angles: [
            { letter: 'A', videoId: 'vid_1', slot: 'first', paths: 3 },
            { letter: 'B', videoId: 'vid_2', slot: 'home', paths: 0 }
          ]
        }
      ]
    }
    const label: Record<string, unknown> = {
      id: 'm-g-1',
      state: 'inPlay',
      ballZone: 'outfieldL',
      ballPath: { A: 2, B: null },
      pick: 'A',
      rule: 'ballZone',
      confidence: 0.8
    }
    const file = { batch: 'plays-0001', kind: 'plays', labels: [label] }
    expect(validate(plays, file)).deep.equals([])
    label.ballPath = { A: 4, B: 1, C: null }
    label.confidence = 2
    label.pick = 'C'
    expect(validate(plays, file)).deep.equals([
      'item 1 (m-g-1): pick "C" is not one of A, B',
      'item 1 (m-g-1) ballPath: unexpected C',
      'item 1 (m-g-1): ballPath A must be null or a path from 1 to 3',
      'item 1 (m-g-1): ballPath B must be null or a path from 1 to 0',
      'item 1 (m-g-1): confidence must be a number from 0 to 1'
    ])
    label.ballPath = 'A'
    expect(validate(plays, file)).to.include(
      'item 1 (m-g-1): ballPath must give each letter a path number or null'
    )
  })

  it('rejects the wrong batch, kind, count, order and shape of file', function () {
    expect(validate(ROLES, null)).deep.equals(['the file is not a JSON object'])
    expect(validate(ROLES, parseLabels('{oops'))).to.include(
      'file: unexpected notJson'
    )
    const labels = goodRoles()
    labels.batch = 'roles-0002'
    labels.kind = 'moments'
    labels.labels = [{ id: 'r-a-2000' }]
    expect(validate(ROLES, labels)).deep.equals([
      'file: batch must be roles-0001',
      'file: kind must be roles',
      'file: 1 labels for 2 items',
      'item 1 (r-a-1000): id is "r-a-2000"',
      'item 2 (r-a-2000): missing'
    ])
    expect(
      validate(MOMENTS, { batch: 'moments-0001', kind: 'moments', labels: 'x' })
    ).to.include('file: labels is not a list')
  })
})

function workspace(): { batches: string; labels: string } {
  const root = mkdtempSync(join(tmpdir(), 'autodirector-labeling-'))
  const batches = join(root, 'batches')
  for (const batch of [ROLES, MOMENTS, { ...ROLES, batch: 'roles-0002' }]) {
    mkdirSync(join(batches, batch.batch), { recursive: true })
    writeFileSync(
      join(batches, batch.batch, 'batch.json'),
      JSON.stringify(batch)
    )
  }
  mkdirSync(join(batches, 'stray'), { recursive: true })
  return { batches, labels: join(root, 'labels') }
}

describe('the labeling ledger', function () {
  it('adds batch folders once, hands out retries first, and resumes from disk', function () {
    const { batches, labels } = workspace()
    mkdirSync(labels)
    const ledger: Ledger = { batches: {} }
    expect(initLedger(ledger, batches)).equals(3)
    expect(initLedger(ledger, batches)).equals(0)
    expect(nextBatches(ledger, 2)).deep.equals(['moments-0001', 'roles-0001'])
    ledger.batches['roles-0002'].status = 'invalid'
    expect(nextBatches(ledger, 5)).deep.equals(['roles-0002'])
    expect(nextBatches(ledger, 5)).deep.equals([])
    expect(nextBatches(ledger, 1, true)).deep.equals(['moments-0001'])
    saveLedger(labels, ledger)
    expect(loadLedger(labels)).deep.equals(ledger)
    expect(summary(ledger)).deep.equals({
      moments: { pending: 0, out: 1, done: 0, invalid: 0, aside: 0 },
      roles: { pending: 0, out: 2, done: 0, invalid: 0, aside: 0 }
    })
  })

  it('marks a valid file done, gives a failure one retry, then sets it aside', function () {
    const { batches, labels } = workspace()
    mkdirSync(labels)
    const ledger: Ledger = { batches: {} }
    initLedger(ledger, batches)
    writeFileSync(join(labels, 'roles-0001.json'), JSON.stringify(goodRoles()))
    expect(check(ledger, 'roles-0001', batches, labels).status).equals('done')
    expect(check(ledger, 'moments-0001', batches, labels)).deep.equals({
      kind: 'moments',
      status: 'invalid',
      attempts: 1,
      errors: ['no labels file was written']
    })
    writeFileSync(join(labels, 'moments-0001.json'), '{}')
    expect(check(ledger, 'moments-0001', batches, labels).status).equals(
      'aside'
    )
    expect(() => check(ledger, 'nope', batches, labels)).throws(
      'nope is not in the ledger'
    )
  })

  it('renders a prompt with the paths and, on a retry, every reason', function () {
    const entry = {
      kind: 'roles' as const,
      status: 'invalid' as const,
      attempts: 1,
      errors: ['item 1: bad']
    }
    const text = renderPrompt(
      'A {{batchDir}} B {{labelsFile}} C {{batch}}{{retry}}',
      'roles-0001',
      '/b',
      '/l',
      entry
    )
    expect(text).equals(
      'A /b/roles-0001 B /l/roles-0001.json C roles-0001\n## Your earlier answer for this batch was rejected\n\nWrite the whole file again, fixing every one of these:\n\n- item 1: bad'
    )
    expect(
      renderPrompt('{{retry}}', 'x', '/b', '/l', { ...entry, errors: [] })
    ).equals('')
  })
})

describe('the labeling commands', function () {
  it('initialises, hands out prompts, checks and reports', function () {
    const { batches, labels } = workspace()
    const printed: unknown[] = []
    const print = (line: unknown): void => {
      printed.push(line)
    }
    const flags = ['--batches', batches, '--labels', labels]
    expect(runLabeling('init', flags, print)).equals(0)
    expect(runLabeling('next', [...flags, '--count', '2'], print)).equals(0)
    const prompt = readFileSync(
      join(labels, 'prompts', 'roles-0001.md'),
      'utf8'
    )
    expect(prompt).contains(join(batches, 'roles-0001'))
    expect(prompt).contains('Label who is who')
    expect(prompt).contains('Read the whole scene before any box')
    expect(prompt).contains('## Save as you go')
    expect(prompt).not.contains('{{')
    writeFileSync(join(labels, 'roles-0001.json'), JSON.stringify(goodRoles()))
    expect(runLabeling('check', ['roles-0001', ...flags], print)).equals(0)
    expect(runLabeling('check', ['--all', ...flags], print)).equals(0)
    expect(runLabeling('next', [...flags, '--count', '9'], print)).equals(0)
    // roles-0002 failed once and went out again; its second failure sets it aside.
    runLabeling('check', ['--all', ...flags], print)
    runLabeling('next', [...flags, '--count', '9'], print)
    runLabeling('check', ['--all', ...flags], print)
    runLabeling('next', [...flags, '--count', '9'], print)
    runLabeling('status', flags, print)
    expect(printed).to.deep.include({ added: 3 })
    expect(printed).to.deep.include({
      batch: 'roles-0001',
      status: 'done',
      errors: [],
      errorCount: 0
    })
    expect(printed).to.deep.include({ next: 'nothing left to hand out' })
    expect(printed.at(-1)).deep.equals({
      status: {
        moments: { pending: 0, out: 0, done: 0, invalid: 0, aside: 1 },
        roles: { pending: 0, out: 0, done: 1, invalid: 0, aside: 1 }
      }
    })
    const retry = readFileSync(
      join(labels, 'prompts', 'moments-0001.md'),
      'utf8'
    )
    expect(retry).contains('Pick the camera')
    expect(retry).contains('no labels file was written')
  })

  it('refuses missing directories and unknown commands', function () {
    const { batches, labels } = workspace()
    expect(() => runLabeling('init', ['--labels', labels], () => {})).throws(
      '--batches is required'
    )
    expect(
      runLabeling('nope', ['--batches', batches, '--labels', labels], () => {})
    ).equals(2)
  })
})
