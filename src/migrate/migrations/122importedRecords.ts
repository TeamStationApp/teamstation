import type { Migration } from '../runner'

/**
 * Once gave every stored game an outside scorer posted the TeamStation
 * records its plays came without, through the server's converter. The
 * conversion has moved to the importer, which sends plays as TeamStation
 * scoring actions through import API v1 (`/api/import/v1`), and the server
 * keeps no converter. Every database that held outside games ran this
 * already; a fresh one has none to convert. So it now only says so, and
 * writes nothing.
 */
export const migration122ImportedRecords: Migration = {
  name: '122importedRecords',
  up: 'select 1;',
  down: 'select 1;',
  steps: async client => {
    await client.query(
      `do $notice$ begin raise notice '%', '122importedRecords: the conversion of imported games moved to the importer (import API v1); nothing to do'; end $notice$`
    )
  }
}
