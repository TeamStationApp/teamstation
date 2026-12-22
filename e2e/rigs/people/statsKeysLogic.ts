import { scriptLiteral } from '../pageScript'

/**
 * The page scripts that read the stats keys in a browser, as text for
 * maestro-d's `evalBrowserScript`: each returns 'PASS' or throws naming what
 * is wrong. Imports no driver.
 */

/** The box scores whose key is read: a game's, the coach's and the replay's. */
export type BoxKind = 'game-box' | 'coach-box' | 'replay-box'

/** Every definition a box score's key gives, in the full box score. */
export const BOX_DEFINITIONS = [
  'AB - At bats',
  'R - Runs scored',
  'H - Hits',
  'RBI - Runs batted in',
  'BB - Base on balls (walks)',
  'SO - Strikeouts',
  'HR - Home runs',
  'HBP - Hit by pitch',
  'AVG - Batting average',
  'IP - Innings pitched',
  'BF - Batters faced',
  'LBFP - Pitch count at the first pitch to the last batter faced',
  'ER - Earned runs',
  'E - Errors'
]

/**
 * The definitions `kind`'s key must give: the replay draws its compact
 * columns (replayBoxLabels), without HR, AVG or BF, and its key defines
 * what it draws.
 */
export function boxDefinitions(kind: BoxKind): string[] {
  return kind === 'replay-box'
    ? BOX_DEFINITIONS.filter(definition => !/^(HR|AVG|BF) /.test(definition))
    : BOX_DEFINITIONS
}

/**
 * A division's, team's or player's page: a batting and a pitching key, of
 * 13 + 13 and 15 + 14 definitions, the pitching one defining #P and S.
 * Scrolls the batting key into view for the checkpoint after.
 */
export function pageKeysScript(): string {
  return `
    const keys = ['batting', 'pitching'].map(kind => document.querySelector('[data-testid="'+kind+'-stats-key"]'));
    if (keys.some(key => !key)) throw Error('Missing stats key');
    for (const [index, key] of keys.entries()) {
      const counts = [...key.children].map(column => column.children.length);
      if (JSON.stringify(counts) !== JSON.stringify(index === 0 ? [13, 13] : [15, 14])) throw Error('Key column lengths ' + counts);
    }
    const pitching = keys[1].textContent;
    if (!pitching.includes('#P - Number of pitches') || !pitching.includes('S - Strikes')) throw Error('Missing count definitions');
    keys[0].scrollIntoView({ block: 'center' });
    return 'PASS';
  `
}

/**
 * A box score's one key at its foot, its definitions, its labels, and each
 * pitching table's #P and S totals the sum of its pitchers' rows beside a
 * dash for LBFP, which does not add up. A game's and the coach's box have at
 * least one such table; the replay's tables are not of that kind. The
 * replay's deck must let its last definition clear the playback controls
 * floating over it. Leaves every table scrolled to its last column.
 */
export function boxKeyScript(kind: BoxKind): string {
  const name = JSON.stringify(kind)
  return `
    const kind = ${name};
    const scope = kind === 'coach-box'
      ? document.querySelector('[data-testid="Coach box score"]')
      : kind === 'replay-box'
        ? document.querySelector('[data-testid="replay-box-score"]')
        : document.body;
    if (!scope) throw Error('Missing active box-score container');
    const key = scope.querySelector('[data-testid="box-stats-key"]');
    if (!key || !key.textContent.includes('#P - Number of pitches') || !key.textContent.includes('S - Strikes')) throw Error('Missing bottom key');
    if (scope.querySelectorAll('[data-testid="box-stats-key"]').length !== 1) throw Error('Repeated box key');
    for (const definition of ${scriptLiteral(boxDefinitions(kind))}) {
      if (!key.textContent.includes(definition)) throw Error(kind + ': missing box definition ' + definition);
    }
    const text = scope.textContent;
    if (!text.includes('HBP') || !text.includes('#P') || !text.includes('SO')) throw Error('Missing box labels');
    const tables = [...scope.querySelectorAll('[data-testid="frozen-figures"]')];
    const pitching = tables.flatMap(table => [...table.querySelectorAll('div')].filter(row =>
      [...row.children].map(cell => cell.textContent).join('|').endsWith('#P|LBFP|S')
    ));
    if (kind !== 'replay-box' && pitching.length === 0) throw Error('Missing pitching table');
    for (const header of pitching) {
      const labels = [...header.children].map(cell => cell.textContent);
      const rows = [...header.parentElement.children].slice(1).map(row => [...row.children].map(cell => cell.textContent));
      const total = rows.pop();
      for (const label of ['#P', 'S']) {
        const index = labels.indexOf(label);
        const counts = rows.map(row => row[index]);
        const expected = counts.some(value => value === '—') ? '—' : String(counts.reduce((sum, value) => sum + Number(value), 0));
        if (total[index] !== expected) throw Error(label + ' total does not equal pitcher rows');
      }
      if (total[labels.indexOf('LBFP')] !== '—') throw Error('LBFP total is not a dash');
    }
    key.scrollIntoView({ block: 'center', behavior: 'instant' });
    if (kind === 'replay-box') {
      // A phone's replay deck scrolls behind its playback controls. Its
      // bottom padding must let the final definitions clear them: the rewind
      // and pause buttons floating at the bottom, not a 96-point bar.
      scope.scrollTop = scope.scrollHeight;
      const last = key.children[0].lastElementChild.getBoundingClientRect();
      const deck = scope.getBoundingClientRect();
      const controls = [...document.querySelectorAll('[data-testid="replay-pause"],[data-testid="replay-rewind"]')].map(n => n.getBoundingClientRect()).filter(r => r.height > 0);
      if (controls.length === 0) throw Error('No playback controls');
      const clear = Math.min(...controls.map(r => r.top));
      if (last.top < deck.top || last.bottom > clear) throw Error('Last definition hidden by playback controls: its bottom ' + Math.round(last.bottom) + ', the top of the controls ' + Math.round(clear) + ', the deck ' + Math.round(deck.top) + ' to ' + Math.round(deck.bottom));
      const figures = scope.querySelector('[data-testid="replay-box-score-tables"]');
      if (figures) figures.scrollLeft = figures.scrollWidth;
    }
    for (const figures of scope.querySelectorAll('[data-testid="frozen-figures"]')) {
      for (let node = figures; node; node = node.parentElement) {
        if (node.scrollWidth > node.clientWidth && ['auto', 'scroll'].includes(getComputedStyle(node).overflowX)) {
          node.scrollLeft = node.scrollWidth;
          break;
        }
      }
    }
    return 'PASS';
  `
}

/** Where a pitching table is read: a game's box, a player's page, or any other. */
export type PitchingPage = 'box' | 'player' | 'group'

const PITCHING_SCOPES: Record<PitchingPage, string> = {
  box: '[data-testid="box-tables"]',
  player: '[data-testid="pitching-stats-table"]',
  group: 'body'
}

/**
 * Whether the pitching tables on `page` draw LBFP, straight after #P, with
 * `figure` in a row whose name holds `name`, a dash in the last row, their
 * totals, and its meaning in their key; or, with no `row` given, that
 * neither a table nor a key has it. Scrolls each table to its last column,
 * where LBFP is.
 */
export function lbfpScript(
  page: PitchingPage,
  row?: { name: string; figure: string }
): string {
  const key = page === 'box' ? 'box-stats-key' : 'pitching-stats-key'
  return `
    const row = ${row == null ? 'null' : scriptLiteral(row)};
    const shown = node => !node.closest('[aria-hidden="true"],[inert]');
    const scopes = [...document.querySelectorAll(${scriptLiteral(PITCHING_SCOPES[page])})].filter(shown);
    const cellsOf = line => [...line.children].map(cell => cell.textContent);
    const tables = scopes.flatMap(scope => [...scope.querySelectorAll('[data-testid="frozen-figures"]')]).filter(shown).map(figures => {
      const lines = [...figures.firstElementChild.firstElementChild.children].map(cellsOf);
      const names = [...figures.parentElement.querySelector('[data-testid="frozen-names"]').children].map(name => name.textContent);
      return { figures, head: lines[0], names, lines };
    }).filter(table => table.head.includes('#P'));
    if (tables.length === 0) throw Error('Missing pitching table');
    const keys = [...document.querySelectorAll('[data-testid="${key}"]')].filter(shown);
    if (keys.length !== 1) throw Error(keys.length + ' pitching keys');
    const meaning = keys[0].textContent.includes('LBFP - Pitch count at the first pitch to the last batter faced');
    if (row === null) {
      if (tables.some(table => table.head.includes('LBFP'))) throw Error('An LBFP column');
      if (meaning || keys[0].textContent.includes('LBFP')) throw Error('An LBFP key entry');
      keys[0].scrollIntoView({ block: 'center', behavior: 'instant' });
      return 'PASS';
    }
    if (!meaning) throw Error('No LBFP key entry');
    let found = false;
    for (const table of tables) {
      const at = table.head.indexOf('LBFP');
      if (at < 1 || table.head[at - 1] !== '#P') throw Error('LBFP does not follow #P: ' + table.head);
      if (table.lines.at(-1)[at] !== '—') throw Error('LBFP total is not a dash');
      const his = table.lines.filter((line, index) => index > 0 && index < table.lines.length - 1 && table.names[index].includes(row.name)).map(line => line[at]);
      if (his.length > 0) {
        found = true;
        if (!his.includes(row.figure)) throw Error(row.name + ' has LBFP ' + his);
        table.figures.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
      table.figures.scrollLeft = table.figures.scrollWidth;
    }
    if (!found) throw Error('No row for ' + row.name);
    return 'PASS';
  `
}

/** Whether maestro-d's answer to one of these scripts is its PASS. */
export function passed(result: unknown): boolean {
  return (JSON.stringify(result) ?? '').includes('PASS')
}
