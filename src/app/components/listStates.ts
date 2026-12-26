import type { PagedRows } from '../hooks/usePagedList'

/** What a list shows, as the key of the cross-fade that holds it. */
export type ListState = 'loading' | 'failed' | 'empty' | 'filled'

/** Which of the four a paged list shows (`PagedListEmpty` draws the first three). */
export function listState(
  list: Pick<PagedRows<unknown>, 'rows' | 'loading' | 'error'>
): ListState {
  if (list.rows.length > 0) return 'filled'
  if (list.loading) return 'loading'
  return list.error != null ? 'failed' : 'empty'
}
