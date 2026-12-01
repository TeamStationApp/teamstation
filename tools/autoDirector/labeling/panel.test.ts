import { expect } from 'chai'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'mocha'

import { runLabeling, templateName } from './cli'
import { type Batch, validate } from './labels'
import {
  chooseBoxes,
  panelBatches,
  sceneReport,
  settle,
  vote,
  voteKey
} from './panel'
import { MAX_DEFENDERS, sceneCheck } from './sceneCheck'

const scene = (phase: string) => ({ phase, infield: 5, defenders: 8, runners: 0, note: 'x' })

describe('the scene check', function () {
  const box = (n: number, label: string, gameBall?: boolean) => ({ n, label, gameBall })

  it('passes a frame that keeps every rule', function () {
    const label = { scene: scene('set'), boxes: [box(1, 'pitcher'), box(2, 'catcher'), box(3, 'batter'), box(4, 'ball', true)] }
    expect(sceneCheck(label, { runnersOn: [] })).deep.equals([])
  })

  it('merges a box mostly inside a larger box of the same label before counting', function () {
    const nested = {
      scene: scene('set'),
      boxes: [
        { n: 1, label: 'pitcher', xyxy: [0, 0, 100, 200] },
        { n: 2, label: 'pitcher', xyxy: [10, 10, 60, 100] },
        { n: 3, label: 'catcher', xyxy: [10, 10, 60, 100] }
      ]
    }
    expect(sceneCheck(nested, null)).deep.equals([])
    // Apart, or without coordinates, they are two pitchers.
    const apart = { ...nested, boxes: [{ n: 1, label: 'pitcher', xyxy: [0, 0, 10, 10] }, { n: 2, label: 'pitcher', xyxy: [50, 50, 60, 60] }] }
    expect(sceneCheck(apart, null)[0].boxes).deep.equals([1, 2])
    expect(sceneCheck({ ...nested, boxes: [box(1, 'pitcher'), box(2, 'pitcher')] }, null)[0].rule).equals('two or more pitchers')
    expect(sceneCheck({ ...nested, boxes: [{ n: 1, label: 'pitcher', xyxy: [0, 0, 0, 10] }, { n: 2, label: 'pitcher', xyxy: [0, 0, 0, 10] }] }, null)).has.length(1)
  })

  it('names the boxes of each broken rule', function () {
    const twos = { scene: scene('set'), boxes: [box(1, 'pitcher'), box(2, 'pitcher'), box(3, 'runner'), box(4, 'ball', true), box(5, 'ball', true)] }
    expect(sceneCheck(twos, { runnersOn: [] })).deep.equals([
      { rule: 'two or more pitchers', boxes: [1, 2] },
      { rule: 'a runner in set with nobody on base', boxes: [3] },
      { rule: 'two game balls in set', boxes: [4, 5] }
    ])
    // With a runner on, or no scorebook, a runner in set is allowed.
    expect(sceneCheck(twos, { runnersOn: [1] }).map(one => one.rule)).not.include('a runner in set with nobody on base')
    expect(sceneCheck(twos, null).map(one => one.rule)).not.include('a runner in set with nobody on base')
    expect(sceneCheck({ scene: scene('inPlay'), boxes: [box(1, 'batter')] }, null)).deep.equals([
      { rule: 'a batter in inPlay', boxes: [1] }
    ])
    const crowd = Array.from({ length: MAX_DEFENDERS + 1 }, (_, i) => box(i + 1, 'fielder'))
    expect(sceneCheck({ scene: scene('dead'), boxes: crowd }, null)[0].rule).equals('11 defenders')
    expect(sceneCheck({ scene: scene('warmup'), boxes: [box(1, 'umpire'), box(2, 'ball', true), box(3, 'ball', false)] }, null)).deep.equals([
      { rule: 'a game ball in warmup', boxes: [2] },
      { rule: 'an umpire in warmup', boxes: [1] }
    ])
  })
})

describe('the panel vote', function () {
  const answer = (method: 'census' | 'story' | 'skeptic', label: string, confidence: number, gameBall?: boolean) => ({
    method, label, confidence, gameBall
  })

  it('counts coach as otherPerson and notBall as wrong', function () {
    expect(voteKey('coach')).equals('otherPerson')
    expect(voteKey('notBall')).equals('wrong')
    expect(voteKey('runner')).equals('runner')
  })

  it('takes two of three, keeping the raw label with most confidence behind it', function () {
    const won = settle([answer('census', 'coach', 0.9), answer('story', 'otherPerson', 0.6), answer('skeptic', 'umpire', 0.95)])
    expect(won).deep.equals({
      label: 'coach', confidence: 0.75, agree: 2,
      answers: { census: 'coach', story: 'otherPerson', skeptic: 'umpire' }
    })
    expect(settle([answer('census', 'runner', 0.8), answer('story', 'runner', 0.7), answer('skeptic', 'runner', 0.9)]).agree).equals(3)
  })

  it('settles a three-way split on the most confident answer', function () {
    const split = settle([answer('census', 'runner', 0.6), answer('story', 'fielder', 0.8), answer('skeptic', 'coach', 0.7)])
    expect(split).deep.include({ label: 'fielder', confidence: 0.8, agree: 1 })
  })

  it('decides gameBall by majority among the ball answers', function () {
    expect(settle([answer('census', 'ball', 0.9, true), answer('story', 'ball', 0.8, false), answer('skeptic', 'ball', 0.7, true)]).gameBall).equals(true)
    expect(settle([answer('census', 'ball', 0.9, true), answer('story', 'ball', 0.8, false), answer('skeptic', 'notBall', 0.7)]).gameBall).equals(true)
    expect(settle([answer('census', 'ball', 0.7, true), answer('story', 'ball', 0.8, false), answer('skeptic', 'notBall', 0.7)]).gameBall).equals(false)
    expect(settle([answer('census', 'ball', 0.9, true), answer('story', 'notBall', 0.8), answer('skeptic', 'wrong', 0.7)]).label).equals('notBall')
  })
})

const BOXES = [
  { n: 1, cls: 'person', xyxy: [0, 0, 10, 10] },
  { n: 2, cls: 'person', xyxy: [0, 0, 10, 10] },
  { n: 3, cls: 'sports ball', xyxy: [0, 0, 2, 2] }
]

function item(id: string, split: string) {
  return { id, image: `${id}.jpg`, gameId: 'gam_a', split, boxes: BOXES, game: { runnersOn: [] }, clean: `../frames/${id}.jpg` }
}

function firstPass(id: string, low: boolean, phase = 'set') {
  return {
    id,
    scene: scene(phase),
    boxes: [
      { n: 1, label: 'pitcher', confidence: 0.95 },
      low ? { n: 2, label: 'runner', confidence: 0.5, why: 'x' } : { n: 2, label: 'catcher', confidence: 0.9 },
      { n: 3, label: 'ball', gameBall: true, confidence: 0.9 }
    ],
    ballsUnboxed: []
  }
}

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'autodirector-panel-'))
  const batches = join(root, 'batches')
  const labels = join(root, 'labels')
  mkdirSync(labels, { recursive: true })
  const items = [item('r-a-1', 'train'), item('r-a-2', 'train'), item('r-a-3', 'test'), item('r-a-4', 'train'), item('r-a-5', 'train')]
  mkdirSync(join(batches, 'roles-0001'), { recursive: true })
  writeFileSync(join(batches, 'roles-0001', 'batch.json'), JSON.stringify({ batch: 'roles-0001', kind: 'roles', items }))
  mkdirSync(join(batches, 'roles-0002'), { recursive: true })
  writeFileSync(join(batches, 'roles-0002', 'batch.json'), JSON.stringify({ batch: 'roles-0002', kind: 'roles', items: [item('r-b-1', 'train')] }))
  writeFileSync(
    join(labels, 'roles-0001.json'),
    JSON.stringify({
      batch: 'roles-0001', kind: 'roles',
      labels: [firstPass('r-a-1', true), firstPass('r-a-2', false), firstPass('r-a-3', false), firstPass('r-a-4', false, 'warmup'), firstPass('r-a-5', false)]
    })
  )
  writeFileSync(join(labels, 'flags.json'), JSON.stringify({ 'r-a-5': { 1: 'set by the agent' } }))
  return { batches, labels }
}

function panelAnswer(batches: string, method: 'census' | 'story' | 'skeptic', labelFor: (id: string, n: number) => [string, number, boolean?]) {
  const name = `panel-${method}-0001`
  const batch = JSON.parse(readFileSync(join(batches, name, 'batch.json'), 'utf8')) as Batch
  return {
    batch: name, kind: 'rolesPanel', method,
    labels: batch.items.map(one => ({
      id: one.id,
      scene: scene('set'),
      boxes: BOXES.map(box => {
        const [label, confidence, gameBall] = labelFor(one.id, box.n)
        return {
          n: box.n, label, confidence, why: 'x',
          ...(label === 'ball' ? { gameBall: gameBall ?? true } : {})
        }
      }),
      ballsUnboxed: method === 'skeptic' ? [] : [{ point: [1, 1], gameBall: false }]
    }))
  }
}

describe('the panel batches', function () {
  it('picks low, scene-broken, agent-flagged and every test box', function () {
    const { batches, labels } = workspace()
    const flags = { 'r-a-5': { 1: 'x' } }
    expect([...chooseBoxes(item('r-a-1', 'train'), firstPass('r-a-1', true), {}).entries()]).deep.equals([[2, 'lowConfidence']])
    expect([...chooseBoxes(item('r-a-3', 'test'), firstPass('r-a-3', false), {}).keys()]).deep.equals([1, 2, 3])
    expect([...chooseBoxes(item('r-a-4', 'train'), firstPass('r-a-4', false, 'warmup'), {}).entries()]).deep.equals([[3, 'sceneCheck']])
    expect([...chooseBoxes(item('r-a-5', 'train'), firstPass('r-a-5', false), flags).entries()]).deep.equals([[1, 'agentFlag']])
    expect([...chooseBoxes(item('r-a-2', 'train'), firstPass('r-a-2', false), {}).keys()]).deep.equals([])
    // A lower cutoff sends only the boxes below it (r-a-1's runner still goes, for the scene check);
    // test boxes all go.
    expect([...chooseBoxes(item('r-a-1', 'train'), firstPass('r-a-1', true), {}, 0.5).entries()]).deep.equals([[2, 'sceneCheck']])
    expect([...chooseBoxes(item('r-a-1', 'train'), firstPass('r-a-1', true), {}, 0.55).entries()]).deep.equals([[2, 'lowConfidence']])
    expect([...chooseBoxes(item('r-a-3', 'test'), firstPass('r-a-3', false), {}, 0.5).keys()]).deep.equals([1, 2, 3])

    const made = panelBatches(batches, labels)
    expect(made).deep.equals({ frames: 4, boxes: { lowConfidence: 1, testGold: 3, sceneCheck: 1, agentFlag: 1 }, batches: 1 })
    for (const method of ['census', 'story', 'skeptic']) {
      const batch = JSON.parse(readFileSync(join(batches, `panel-${method}-0001`, 'batch.json'), 'utf8')) as Batch
      expect(batch).deep.include({ kind: 'rolesPanel', method })
      expect(readFileSync(join(batches, `panel-${method}-0001`, 'batch.json'), 'utf8').split('\n')).has.length(4 + 2 + 1)
      expect(batch.items.map(one => [one.id, (one as { flagged: number[] }).flagged])).deep.equals([
        ['r-a-1', [2]], ['r-a-3', [1, 2, 3]], ['r-a-4', [3]], ['r-a-5', [1]]
      ])
      expect(readlinkSync(join(batches, `panel-${method}-0001`, 'r-a-1.jpg'))).equals(join('..', 'roles-0001', 'r-a-1.jpg'))
    }
    expect(() => panelBatches(batches, labels)).throws('already exist')
  })

  it('votes every flagged box, flags splits, and reports the scene after the vote', function () {
    const { batches, labels } = workspace()
    panelBatches(batches, labels)
    const write = (method: 'census' | 'story' | 'skeptic', labelFor: Parameters<typeof panelAnswer>[2]) =>
      writeFileSync(join(labels, `panel-${method}-0001.json`), JSON.stringify(panelAnswer(batches, method, labelFor)))
    // r-a-1 box 2: catcher twice; r-a-3 box 1: a three-way split; r-a-4 box 3: notBall twice.
    write('census', (id, n) => (id === 'r-a-1' && n === 2 ? ['catcher', 0.8] : id === 'r-a-3' && n === 1 ? ['pitcher', 0.7] : id === 'r-a-4' && n === 3 ? ['notBall', 0.9] : n === 3 ? ['ball', 0.9] : ['fielder', 0.9]))
    write('story', (id, n) => (id === 'r-a-1' && n === 2 ? ['catcher', 0.6] : id === 'r-a-3' && n === 1 ? ['coach', 0.9] : id === 'r-a-4' && n === 3 ? ['notBall', 0.7] : n === 3 ? ['ball', 0.9] : ['fielder', 0.9]))
    // skeptic's file leaves r-a-5 out, so its box has two answers.
    const skeptic = panelAnswer(batches, 'skeptic', (id, n) => (id === 'r-a-3' && n === 1 ? ['umpire', 0.6] : n === 3 ? ['ball', 0.5, false] : ['runner', 0.4]))
    skeptic.labels = skeptic.labels.filter(one => one.id !== 'r-a-5')
    writeFileSync(join(labels, 'panel-skeptic-0001.json'), JSON.stringify(skeptic))

    const panel = JSON.parse(readFileSync(join(batches, 'panel-census-0001', 'batch.json'), 'utf8')) as Batch
    expect(validate(panel, panelAnswer(batches, 'census', () => ['fielder', 0.9]))).to.have.length.greaterThan(0)

    expect(vote(batches, labels)).deep.equals({ boxes: 6, unanimous: 1, majority: 4, split: 1, missingAnswers: 1 })
    const votes = JSON.parse(readFileSync(join(labels, 'votes.json'), 'utf8'))
    expect(votes['r-a-1'].boxes['2']).deep.include({ label: 'catcher', agree: 2, confidence: 0.7 })
    expect(votes['r-a-1'].ballsUnboxed).equals(true)
    expect(votes['r-a-3'].boxes['1']).deep.include({ label: 'coach', agree: 1 })
    expect(votes['r-a-3'].boxes['3']).deep.include({ label: 'ball', gameBall: true, agree: 3 })
    expect(votes['r-a-4'].boxes['3'].label).equals('notBall')
    const flags = JSON.parse(readFileSync(join(labels, 'flags.json'), 'utf8'))
    expect(flags['r-a-5']).deep.equals({ 1: 'set by the agent' })
    expect(flags['r-a-3']['1']).equals('panel split (census pitcher 0.7, story coach 0.9, skeptic umpire 0.6); set coach, the most confident answer')

    // r-a-1's runner became a catcher and r-a-4's warmup ball notBall, so no frame breaks a rule.
    expect(sceneReport(batches, labels)).deep.equals({ frames: 5, flagged: 0, rules: {} })
  })

  it('counts a box nobody answered, and reports frames that still break a rule', function () {
    const { batches, labels } = workspace()
    panelBatches(batches, labels)
    expect(vote(batches, labels)).deep.equals({ boxes: 6, unanimous: 0, majority: 0, split: 0, missingAnswers: 6 })
    expect(sceneReport(batches, labels)).deep.equals({ frames: 5, flagged: 2, rules: { 'a runner in set with nobody on base': 1, 'a game ball in warmup': 1 } })
  })
})

describe('the panel commands', function () {
  it('writes panel batches into the ledger with their method prompt, votes and reports', function () {
    const { batches, labels } = workspace()
    const printed: unknown[] = []
    const print = (line: unknown): void => {
      printed.push(line)
    }
    const flags = ['--batches', batches, '--labels', labels]
    expect(() => runLabeling('panel', [...flags, '--below', '2'], print)).throws('--below must be')
    expect(runLabeling('panel', flags, print)).equals(0)
    expect(printed[1]).deep.equals({ added: 5 })
    expect(templateName(join(batches, 'panel-story-0001'), 'rolesPanel')).equals('roles-panel-story.md')
    expect(templateName(join(batches, 'roles-0001'), 'roles')).equals('roles-scene.md')
    expect(templateName(join(batches, 'plays-0001'), 'plays')).equals('plays.md')
    runLabeling('next', [...flags, '--count', '9'], print)
    const prompt = readFileSync(join(labels, 'prompts', 'panel-skeptic-0001.md'), 'utf8')
    expect(prompt).contains('panel: skeptic')
    expect(prompt).contains('## Save as you go')
    expect(prompt).contains('Read the whole scene before any box')
    expect(prompt).not.contains('{{')
    expect(existsSync(join(labels, 'prompts', 'roles-0002.md'))).equals(true)
    expect(runLabeling('vote', flags, print)).equals(0)
    expect(runLabeling('scenecheck', flags, print)).equals(0)
    expect(printed.at(-1)).deep.include({ sceneCheck: { frames: 5, flagged: 2, rules: { 'a runner in set with nobody on base': 1, 'a game ball in warmup': 1 } } })
  })
})
