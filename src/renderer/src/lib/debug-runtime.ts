/**
 * Registers the renderer side of the debugger event stream. Kept in its own
 * module so the debug store stays free of side effects during tests.
 */
export { initDebugRuntime } from '../stores/debug'
