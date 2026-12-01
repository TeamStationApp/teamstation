import {
  DEFAULT_PRIVACY_LABEL,
  PLAYER_NAME_PRIVACY_LABELS,
  PLAYER_NAME_PRIVACY_STOPS
} from '../../../src/common/playerNamePrivacy'

/**
 * The pure part of the player name privacy specs (`people/name-privacy/*`):
 * what they read off a phone's screen tree, the server's journal and the
 * API's answers. Nothing here drives a device or a page.
 */

/** A node of a phone's screen tree, as maestro-d reports it. */
export interface UiNode {
  type?: string
  text?: string
  accessibilityText?: string
  enabled?: boolean
  bounds?: { x: number; y: number; width: number; height: number }
  children?: UiNode[]
}

/** The node and everything under it, top first. */
export function flatten(node: UiNode): UiNode[] {
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

/** Every non-empty text on the screen. */
/**
 * A pattern for a person's row by their whole name: the name alone, or the
 * name first in a row an iPhone reads as one label ("Alex Lee, Guardians:
 * Lou G"). "Alex L" never matches "Alex Lee".
 */
export function rowName(name: string): string {
  return `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(, .*)?$`
}

/** Each text as the name it leads with: "Alex Lee, Guardians: Lou G" reads "Alex Lee". */
export function rowNames(texts: string[]): string[] {
  return texts.map(text => text.split(', ')[0])
}

export function screenTexts(root: UiNode): string[] {
  return flatten(root).flatMap(node =>
    node.text == null || node.text === '' ? [] : [node.text]
  )
}

/**
 * The centre of the scoring deck's enabled button named `label` exactly
 * ("Ball"), as a tap point, or undefined while it is not drawn or disabled.
 * Undo's button repeats the last play's word ("Undo Ball", with a "Ball"
 * label in it) and stands earlier in the tree, so a text match can land on
 * it and take a pitch back instead of scoring one: a cloud phone's driver
 * matches "BALL" against the buttons' descriptions without case, and the
 * first it finds is Undo's.
 */
export function buttonPoint(root: UiNode, label: string): string | undefined {
  const button = flatten(root).find(
    node =>
      /button/i.test(node.type ?? '') &&
      (node.text === label || node.accessibilityText === label) &&
      node.enabled !== false &&
      node.bounds != null
  )
  if (button == null) return undefined
  const { x, y, width, height } = button.bounds!
  return `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
}

/** Where the scoring screen's mic button is used when the tree has no Dictation node. */
export const MIC_FALLBACK = { x: 89, y: 79 }

/** The centre of the mic button (`Dictation`), in percent of the screen. */
export function micPoint(root: UiNode): { x: number; y: number } {
  const all = flatten(root)
  const mic = all.find(node => node.accessibilityText === 'Dictation')
  // The screen is the largest box: a tree can start unbounded (AppiumAUT, Root).
  const size = all
    .filter(node => node.bounds != null)
    .sort(
      (a, b) =>
        b.bounds!.width * b.bounds!.height - a.bounds!.width * a.bounds!.height
    )[0]?.bounds
  if (mic?.bounds == null || size == null || size.width <= 0)
    return MIC_FALLBACK
  return {
    x: Math.round(((mic.bounds.x + mic.bounds.width / 2) / size.width) * 100),
    y: Math.round(((mic.bounds.y + mic.bounds.height / 2) / size.height) * 100)
  }
}

/** The wheel's rows, top first, as the settings page writes them. */
export function wheelLabels(): string[] {
  return PLAYER_NAME_PRIVACY_STOPS.map(value =>
    value == null ? DEFAULT_PRIVACY_LABEL : PLAYER_NAME_PRIVACY_LABELS[value]
  )
}

/** One read in a spec's log: the request as a `$` line, then the answer. */
export function logEntry(line: string, status: number, body: string): string {
  return `$ ${line}\n${status} ${body}\n\n`
}

/** `text` as a regex maestro-d matches anywhere in an element's text. */
export function anywhere(text: string): string {
  return `.*${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*`
}

/** The digest an `ETag` header carries, without its quotes or weak mark. */
export function etagDigest(etag: string | null): string | undefined {
  if (etag == null) return undefined
  const digest = etag.replace(/^W\//, '').replace(/^"|"$/g, '')
  return digest === '' ? undefined : digest
}

/**
 * The replay step keys a short game can have (`replayTimeline.ts` keys a
 * step `<at-bat>-<action>`): every action of its first `atBats` at-bats, up
 * to `actions` each.
 */
export function stepKeys(atBats: number, actions: number): string[] {
  const keys: string[] = []
  for (let atBat = 0; atBat < atBats; atBat++)
    for (let action = 0; action < actions; action++)
      keys.push(`${atBat}-${action}`)
  return keys
}

/** One message of a dictation prompt, and the utterance it was for. */
export interface PromptLine {
  id: string
  content: string
}

/**
 * What the dictation model was given, from the API's journal: each
 * `dictation-prompt` line (`dictationExchangeLines`) is one message of a
 * prompt, the game's context among them. A line may carry the journal's own
 * prefix before its JSON.
 */
export function dictationPrompts(
  lines: ReadonlyArray<{ text: string }>
): PromptLine[] {
  const prompts: PromptLine[] = []
  for (const { text } of lines) {
    const start = text.indexOf('{')
    if (start < 0 || !text.includes('dictation-prompt')) continue
    let record: { tag?: unknown; id?: unknown; content?: unknown }
    try {
      record = JSON.parse(text.slice(start)) as typeof record
    } catch {
      continue
    }
    if (record.tag === 'dictation-prompt' && typeof record.content === 'string')
      prompts.push({ id: String(record.id), content: record.content })
  }
  return prompts
}

/**
 * Every message of the utterances whose prompt mentions `word`: one
 * scenario's dictation among others' on the same stack.
 */
export function exchangesMentioning(
  prompts: readonly PromptLine[],
  word: string
): string[] {
  const ids = new Set(
    prompts.filter(line => line.content.includes(word)).map(line => line.id)
  )
  return prompts.filter(line => ids.has(line.id)).map(line => line.content)
}
