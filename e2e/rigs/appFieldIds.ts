import { writeFileSync } from 'node:fs'

import { type FieldRef, readTextField } from '../core/typeInto'

/**
 * The app's form fields that carry a testID, as a test finds them: by that
 * id, and by the label every surface still reads them by. A testID becomes
 * the field's id on each surface (iOS's accessibilityIdentifier, which
 * XCUITest also names the element by; Android's resource id; the web's
 * `data-testid`), so a field is never found by its label used as an id
 * where the app gives it one. Safari's tree still names a web field by its
 * label, which `typeIntoField` taps where no node has the id.
 */

/** The scoring Create Player sheet's name fields (`PlayerEntrySheet`). */
export const PLAYER_ENTRY = {
  firstName: { id: 'playerEntryFirstName', name: 'First Name' },
  lastName: { id: 'playerEntryLastName', name: 'Last Name' },
  jersey: { id: 'playerEntryJersey', name: 'Jersey Number' }
} as const satisfies Record<string, FieldRef>

/** Player Settings' and team settings' player form (`PlayerForm`). */
export const PLAYER_FORM = {
  firstName: { id: 'playerFormFirstName', name: 'First name' },
  lastName: { id: 'playerFormLastName', name: 'Last name' },
  jersey: { id: 'playerFormJersey', name: 'Jersey number' }
} as const satisfies Record<string, FieldRef>

/** The walk-up song picker's Search field (`WalkUpSongScreen`). */
export const WALK_UP_SEARCH = {
  id: 'walkUpSongSearch',
  name: 'Search'
} as const satisfies FieldRef

/** Every field above, each with a label of its own. */
const LISTED: readonly FieldRef[] = [
  ...Object.values(PLAYER_ENTRY),
  ...Object.values(PLAYER_FORM),
  WALK_UP_SEARCH
]

/**
 * The field a label names: a listed field's id and label, or for any other
 * label that label as its id too, as callers found every field before.
 */
export function fieldRef(label: string): FieldRef {
  const listed = LISTED.find(field => field.name === label)
  return listed == null ? { id: label, name: label } : { ...listed }
}

/** A node as the normalized tree gives it, as far as a field goes. */
interface TreeNode {
  id?: string
  type?: string
  text?: string
  accessibilityText?: string
  children?: TreeNode[]
}

/** One node a field matched, as `recordFieldNodes` writes it. */
export interface FieldNodeRecord {
  id?: string
  type?: string
  accessibilityText?: string
  text?: string
}

/** One field's nodes and what it reads back, as `recordFieldNodes` writes it. */
export interface FieldRecord {
  field: FieldRef
  /** What the raw tree says the field holds, by its id and else its label; absent where it says nothing. */
  value?: string
  nodes: FieldNodeRecord[]
}

const flatten = (node: TreeNode | undefined): TreeNode[] =>
  node == null ? [] : [node, ...(node.children ?? []).flatMap(flatten)]

/**
 * Writes to `path`, as JSON, each field's tree nodes: every node whose id
 * is the field's id or its label, or whose `accessibilityText` or `text` is
 * its label, with what it reads back by id, else by label. It records which
 * id each surface's tree reports for the field, and that a read-back by id
 * is not blind. Answers what it wrote.
 */
export async function recordFieldNodes(
  device: any,
  fields: readonly FieldRef[],
  path: string
): Promise<FieldRecord[]> {
  const all = flatten((await device.hierarchy()) as TreeNode)
  const records: FieldRecord[] = []
  for (const field of fields) {
    const nodes = all
      .filter(
        node =>
          node.id === field.id ||
          node.id === field.name ||
          node.accessibilityText === field.name ||
          node.text === field.name
      )
      .map(({ id, type, accessibilityText, text }) => ({
        ...(id == null ? {} : { id }),
        ...(type == null ? {} : { type }),
        ...(accessibilityText == null ? {} : { accessibilityText }),
        ...(text == null ? {} : { text })
      }))
    const value =
      (await readTextField(device, field.id)) ??
      (await readTextField(device, field.name))
    records.push({
      field: { id: field.id, name: field.name },
      ...(value == null ? {} : { value }),
      nodes
    })
  }
  writeFileSync(path, `${JSON.stringify(records, null, 2)}\n`)
  return records
}
