/**
 * Drops every template database that test processes on this host left when
 * they exited, and waits until they are gone:
 *
 *     node -r sucrase/register src/migrate/sweepTestTemplates.ts
 *
 * The integration tier's runner does this while no test runs, and
 * `coverage.server` before its tests, so that no test waits for the drops or
 * shares the cluster with them. A drop that fails is logged, and the next run
 * finds that template again.
 */
import { sweepOrphans, TEMPLATE_PREFIX } from './testDatabase'

if (require.main === module) sweepOrphans(TEMPLATE_PREFIX).catch(console.error)
