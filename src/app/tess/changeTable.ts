import { lstrings, sprintf } from '../locales/strings'
import type { ChatWords } from './tessChats'
import type { TessChange, TessChangeStatus, TessMessage } from './tessTypes'

/**
 * How a reply's changes are laid out, apart from how they are drawn: the
 * chat's table (`ChangeBatch`) and the page that expands it over the pane
 * (`changeTableHtml`) both read them from here.
 *
 * The changes of one turn of the person's (every reply from their message to
 * the next) are one batch, held once. A batch is shown as tables, one per run
 * of changes that give the same details, label for label in the same order:
 * those labels are its columns and each change a row. Tess is asked to give
 * the changes of one kind the same labels, so a reply scheduling three games
 * is one table of three rows. A change without details is a row of its
 * summary, under a "Change" column. Once any change of the batch has ended,
 * every table gains a Status column.
 *
 * A change to a chat has columns of the app's own for each action, filled in
 * on this device (`ChatWords`): the server can neither name a direct
 * message nor read the message a change is about.
 */

/** What the app can show of a chat change's conversation and message. */
export type ChatWordsOf = (change: TessChange) => ChatWords

/** One cell of plain words. */
export interface ChangeCell {
  text: string
  /** A chat message, shown whole: every line of it, however long. */
  whole?: boolean
  /** Its words are on their way. */
  waiting?: boolean
}

/** One table of a batch: its columns, and a row for each change. */
export interface ChangeTable {
  /** The labels each change's details give, or none: a column of summaries. */
  labels: string[]
  changes: TessChange[]
}

/** The labels a change's details give, in order, or a chat change's own. */
function labelsOf({ chat, details = [] }: TessChange): string[] {
  switch (chat?.action) {
    case undefined:
      return details.map(detail => detail.label)
    case 'send':
      return [lstrings.tess_change_chat, lstrings.tess_change_send]
    case 'edit':
      return [
        lstrings.tess_change_chat,
        lstrings.tess_change_now,
        lstrings.tess_change_to
      ]
    case 'delete':
      return [lstrings.tess_change_chat, lstrings.tess_change_delete]
    case 'react':
      return [
        lstrings.tess_change_chat,
        lstrings.tess_change_message,
        lstrings.tess_change_reaction
      ]
  }
}

/** Whether two changes are rows of one table: of a kind, with one's labels. */
function sameTable(a: TessChange, b: TessChange): boolean {
  const labels = labelsOf(b)
  return (
    a.chat?.action === b.chat?.action &&
    labelsOf(a).length === labels.length &&
    labelsOf(a).every((label, at) => label === labels[at])
  )
}

/** A batch's tables: a run of changes with the same labels shares one. */
export function changeTables(changes: readonly TessChange[]): ChangeTable[] {
  const tables: ChangeTable[] = []
  for (const change of changes) {
    const last = tables.at(-1)
    if (last != null && sameTable(last.changes[0], change))
      last.changes.push(change)
    else tables.push({ labels: labelsOf(change), changes: [change] })
  }
  return tables
}

/** The headings of a table's columns, Status last once it is shown. */
export function columnsOf(table: ChangeTable, withStatus: boolean): string[] {
  return [
    ...(table.labels.length === 0
      ? [lstrings.tess_change_column]
      : table.labels),
    ...(withStatus ? [lstrings.tess_change_status] : [])
  ]
}

/** A change's cells under `columnsOf`'s headings, before its status. */
export function cellsOf(change: TessChange, words?: ChatWordsOf): ChangeCell[] {
  if (change.chat != null)
    return chatCells(change.chat, words?.(change) ?? { state: 'ended' })
  return change.details == null || change.details.length === 0
    ? [{ text: change.summary }]
    : change.details.map(detail => ({ text: detail.value }))
}

/**
 * A chat change's cells: its chat's title, the message it is about, after
 * its sender's name when it reacts to it, and what it sends. One on its way
 * is empty and waits; one gone with a change that ended says so.
 */
function chatCells(
  { action, text }: NonNullable<TessChange['chat']>,
  words: ChatWords
): ChangeCell[] {
  const waiting = words.state === 'waiting'
  const ended = words.state === 'ended'
  const cell = (known: string | undefined, gone: string): ChangeCell =>
    known != null
      ? { text: known }
      : waiting
        ? { text: '', waiting }
        : { text: ended ? gone : '' }
  const notKept = lstrings.tess_change_not_kept
  const chat = cell(words.title, lstrings.tess_change_a_chat)
  const message = {
    ...cell(
      action === 'react' && words.message != null
        ? sprintf(
            lstrings.tess_change_said,
            words.from ?? lstrings.chat_former_member,
            words.message
          )
        : words.message,
      notKept
    ),
    whole: true
  }
  // Its own words are the change's: they are never waited for.
  const own = { text: text ?? (ended ? notKept : '') }
  switch (action) {
    case 'send':
      return [chat, { ...own, whole: true }]
    case 'edit':
      return [chat, message, { ...own, whole: true }]
    case 'delete':
      return [chat, message]
    case 'react':
      return [chat, message, own]
  }
}

/** The share of a column of whole messages: that of a text this long. */
const MESSAGE_CHARS = 40

/** As wide as a text's longest word, or half of it, whichever is more. */
function weightOf(text: string): number {
  return Math.max(
    ...text.split(/\s+/).map(word => word.length),
    Math.ceil(text.length / 2)
  )
}

/**
 * How wide each column of plain words is, relative to the others, so every
 * row lays its cells out alike and the columns line up: as wide as the
 * longest word in it, or half its longest text, whichever is more, since a
 * cell wraps onto two lines. In characters. A column of whole messages has
 * one share whatever is in it, so no column moves as a message arrives.
 */
export function columnWeights(
  table: ChangeTable,
  words?: ChatWordsOf
): number[] {
  const rows = table.changes.map(change => cellsOf(change, words))
  const heads = columnsOf(table, false)
  return heads.map((head, at) =>
    rows.some(row => row[at]?.whole === true)
      ? Math.ceil(MESSAGE_CHARS / 2)
      : Math.max(
          1,
          ...[head, ...rows.map(row => row[at]?.text ?? '')].map(weightOf)
        )
  )
}

/** What became of a change, or nothing while it waits or runs. */
export function outcomeOf(
  status: TessChangeStatus,
  waitSeconds = 0
): string | undefined {
  if (status === 'pending' && waitSeconds > 0)
    return sprintf(lstrings.tess_change_retry_in, String(waitSeconds))
  if (status === 'done') return lstrings.tess_change_done
  if (status === 'failed') return lstrings.tess_change_failed
  if (status === 'expired') return lstrings.tess_change_expired
  if (status === 'unknown') return lstrings.tess_change_check
}

/** Whether a batch shows its Status column: once any change has ended. */
export function showsStatus(changes: readonly TessChange[]): boolean {
  return changes.some(change => outcomeOf(change.status) != null)
}

/**
 * The batches of a conversation, each under the last reply of its turn, by
 * that reply's id: the changes of every reply from one message of the
 * person's to the next, in order. A turn that proposed nothing has none.
 * The note of a confirmed change is never one of the messages shown, so the
 * report on a batch is in the batch's turn, and the batch moves under it.
 */
export function changeBatches(
  messages: readonly TessMessage[]
): Map<string, TessChange[]> {
  const batches = new Map<string, TessChange[]>()
  let changes: TessChange[] = []
  let last: string | undefined
  const close = (): void => {
    if (last != null && changes.length > 0) batches.set(last, changes)
    changes = []
    last = undefined
  }
  for (const message of messages) {
    if (message.role === 'user') {
      close()
      continue
    }
    last = message.id
    changes.push(...message.changes)
  }
  close()
  return batches
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

/** Text as HTML that says it and nothing more. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => ESCAPES[char])
}

/**
 * A batch's tables as HTML, to expand over the pane (`RichViewer`). Every
 * word is escaped: the labels, values and summaries are Tess's, and a chat
 * message anyone's. A message keeps its line breaks, and one on its way says
 * that it is. The frame
 * styles the cells in the app's colours, so the page needs no colour of its
 * own and reads in either theme.
 */
export function changeTableHtml(
  changes: readonly TessChange[],
  waitSeconds?: (id: string) => number,
  words?: ChatWordsOf
): string {
  const statusOf = (change: TessChange): string | undefined =>
    outcomeOf(change.status, waitSeconds?.(change.id))
  const withStatus = changes.some(change => statusOf(change) != null)
  return changeTables(changes)
    .map(table => {
      const head = columnsOf(table, withStatus)
        .map(column => `<th>${escapeHtml(column)}</th>`)
        .join('')
      const rows = table.changes
        .map(change => {
          const cells = [
            ...cellsOf(change, words).map(cell =>
              cell.waiting === true ? lstrings.common_loading : cell.text
            ),
            ...(withStatus ? [statusOf(change) ?? ''] : [])
          ]
          return `<tr>${cells.map(cell => `<td>${escapeHtml(cell).replaceAll('\n', '<br>')}</td>`).join('')}</tr>`
        })
        .join('')
      return `<table style="margin:0 0 16px"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`
    })
    .join('')
}
