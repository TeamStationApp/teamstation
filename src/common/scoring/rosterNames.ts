/** A player as `rosterPrompt` lists him: "Remy C. #20", or with no number. */
export interface ListedPlayer {
  /** First name and last initial, as the row writes them. */
  name: string
  /** His number, or '' for none. */
  jersey: string
}

/** Where words name a player, and everyone the name there may be. */
export interface PlayerMention {
  start: number
  end: number
  players: ListedPlayer[]
}

/**
 * The players `rosterPrompt` lists, read back from its text, alone or in the
 * context a dictation is sent with, after its ROSTERS line. The app and the
 * server both read them here, so both hold the same names. A context that
 * lists nobody gives none.
 */
export function rosterNames(text: string): ListedPlayer[] {
  const players: ListedPlayer[] = []
  const lines = text.split('\n')
  let listed = false
  for (const line of lines.slice(lines.indexOf('ROSTERS') + 1)) {
    if (/^(?:AWAY|HOME) — /.test(line)) {
      listed = true
      continue
    }
    const row = /^ {2}(.*?)(?: #([^#]+))? — [^—]*$/.exec(line)
    if (!listed || row == null) continue
    players.push({ name: row[1].trim(), jersey: row[2]?.trim() ?? '' })
  }
  return players
}

const ONES = [
  ...['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'],
  ...['nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen'],
  ...['sixteen', 'seventeen', 'eighteen', 'nineteen']
]
const TENS = [
  ...['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy'],
  ...['eighty', 'ninety']
]

/** A number below 100 in words, as a pattern: "twenty", never of "twenty-one". */
function numberInWords(number: number): string | undefined {
  if (number < 20) return ONES[number]
  if (number >= 100) return undefined
  const tens = TENS[Math.floor(number / 10)]
  return number % 10 === 0
    ? `${tens}(?![\\s-]+(?:${ONES.slice(1, 10).join('|')})\\b)`
    : `${tens}[\\s-]+${ONES[number % 10]}`
}

/** A letter or a digit, an accented letter too, which `\b` does not count. */
const LETTER = '[\\w\\u00C0-\\u024F]'

/**
 * The ways words may name a player, as regular expressions to test without
 * regard to case: by any of his first names, by "#20", or by "number 20" in
 * digits or words. None matches inside another word or a longer number.
 */
export function namePatterns(
  firsts: readonly string[],
  jersey: string
): string[] {
  const words = /^\d+$/.test(jersey) ? numberInWords(Number(jersey)) : undefined
  return [
    ...firsts
      .filter(first => first !== '')
      .map(first => `(?<!${LETTER})${escape(first)}(?!${LETTER})`),
    ...(/^\d+$/.test(jersey)
      ? [`(?:#|\\bnumber\\s+)${jersey}(?!${LETTER})`]
      : []),
    ...(words == null ? [] : [`\\bnumber\\s+${words}(?!${LETTER})`])
  ]
}

/**
 * The first names a listed player goes by: his name without its last
 * initial, and its first word. The listed text cannot say which is right:
 * "Mary Ann S." is Mary Ann, and "Leo De La C." is Leo. A single letter is
 * an initial, which the word "a" would match.
 */
function firstNames(name: string): string[] {
  const words = name.replace(/’/g, "'").split(/\s+/)
  const last = words.at(-1) ?? ''
  const given =
    words.length > 1 && /^\p{L}\.?$/u.test(last) ? words.slice(0, -1) : words
  return [...new Set([given.join(' '), words[0]])].filter(
    first => !/^\p{L}?\.?$/u.test(first)
  )
}

/** First names that are also ordinary words: names only when capitalised. */
const ORDINARY = new Set([
  ...['ace', 'art', 'chance', 'chase', 'drew', 'grant', 'mark', 'may', 'trip'],
  'will'
])

/**
 * Where the words name listed players, in order. Where several names fit at
 * one place the longest is the one said: "Mary Ann" is Mary Ann S. and not
 * Mary A. "Mary" alone may be either, and gives both.
 */
export function playersNamed(
  words: string,
  names: readonly ListedPlayer[]
): PlayerMention[] {
  const text = words.replace(/’/g, "'")
  const found = names
    .flatMap(player =>
      namePatterns(firstNames(player.name), player.jersey).flatMap(pattern =>
        [...text.matchAll(new RegExp(pattern, 'gi'))]
          .filter(match => !ORDINARY.has(match[0]))
          .map(match => ({
            start: match.index,
            end: match.index + match[0].length,
            player
          }))
      )
    )
    .sort((a, b) => (a.start === b.start ? b.end - a.end : a.start - b.start))
  const mentions: PlayerMention[] = []
  for (const { start, end, player } of found) {
    const last = mentions.at(-1)
    if (last == null || start >= last.end)
      mentions.push({ start, end, players: [player] })
    else if (
      start === last.start &&
      end === last.end &&
      !last.players.some(
        other => other.name === player.name && other.jersey === player.jersey
      )
    )
      last.players.push(player)
  }
  return mentions
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
