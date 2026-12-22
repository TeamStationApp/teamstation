import { MODULES } from '../core/modules'
import { EXCUSED, FAULTS } from './catalogue'

/**
 * The fault catalogue's checks that `faultProblems` leaves out, for
 * `validate`: an excuse for a category that is not a module or a fault that
 * is not in `FAULTS`, one that gives no reason, or one for a fault the
 * category's specs name after all; a spec id whose category is not a module;
 * and, once `pendingCategories` is known, a converted category none of whose
 * specs loaded to name a fault, which `faultProblems` never sees. A spec id
 * whose category is not a module is reported here alone, once.
 *
 * `validate` (through `catalogueProblems`) always passes `pending` as an
 * array, `[]` when `legacy.json` has no `pendingCategories`. `undefined`
 * comes only from a caller with no `legacy.json` at all, and leaves the
 * converted-category check out, as `moduleProblems` does.
 */
export function excuseProblems(
  named: Record<string, string[]>,
  pending: string[] | undefined,
  excused: Record<string, Record<string, string>> = EXCUSED,
  categories: readonly string[] = MODULES
): string[] {
  const problems: string[] = []
  for (const [category, faults] of Object.entries(excused)) {
    if (!categories.includes(category)) {
      problems.push(`EXCUSED names an unknown category "${category}"`)
    }
    for (const [fault, reason] of Object.entries(faults)) {
      if (FAULTS[fault] == null) {
        problems.push(`${category}: EXCUSED names an unknown fault "${fault}"`)
      }
      if (reason.trim() === '') {
        problems.push(`${category}: EXCUSED gives no reason for "${fault}"`)
      }
      if (named[category]?.includes(fault)) {
        problems.push(
          `${category}: EXCUSED excuses "${fault}", which a spec names`
        )
      }
    }
  }
  for (const category of Object.keys(named)) {
    if (!categories.includes(category)) {
      problems.push(`a spec id names an unknown category "${category}"`)
    }
  }
  if (pending == null) return problems
  for (const category of categories) {
    if (pending.includes(category) || named[category] != null) continue
    for (const fault of Object.keys(FAULTS)) {
      if (excused[category]?.[fault] == null) {
        problems.push(
          `${category}: no spec names "${fault}", and the catalogue excuses it nowhere`
        )
      }
    }
  }
  return problems
}
