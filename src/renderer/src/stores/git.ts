import { create } from 'zustand'
import type { GitBranchListing, GitLogEntry, GitStashEntry, GitStatus } from '@shared/types'
import { useWorkspaceStore } from './workspace'
import { notify } from './notifications'

interface GitStore {
  status: GitStatus | null
  loading: boolean
  committing: boolean
  busy: string | null
  branches: GitBranchListing
  stashes: GitStashEntry[]
  log: GitLogEntry[]
  refresh(): Promise<void>
  refreshAll(): Promise<void>
  loadDetails(): Promise<void>
  loadBranches(): Promise<void>
  loadStashes(): Promise<void>
  loadLog(limit?: number): Promise<void>
  stage(paths: string[]): Promise<void>
  unstage(paths: string[]): Promise<void>
  discard(paths: string[]): Promise<void>
  commit(message: string): Promise<boolean>
  checkout(branch: string): Promise<void>
  checkoutRemote(branch: string): Promise<boolean>
  createBranch(name: string, checkout?: boolean): Promise<boolean>
  deleteBranch(name: string, force?: boolean): Promise<boolean>
  renameBranch(from: string, to: string): Promise<boolean>
  merge(branch: string): Promise<boolean>
  fetch(): Promise<boolean>
  pull(): Promise<boolean>
  push(setUpstream?: boolean): Promise<boolean>
  stash(message?: string): Promise<boolean>
  applyStash(index: number): Promise<boolean>
  popStash(index: number): Promise<boolean>
  dropStash(index: number): Promise<boolean>
  init(): Promise<void>
}

const EMPTY_BRANCHES: GitBranchListing = { current: null, local: [], remote: [] }

export const useGitStore = create<GitStore>((set, get) => ({
  status: null,
  loading: false,
  committing: false,
  busy: null,
  branches: EMPTY_BRANCHES,
  stashes: [],
  log: [],

  async refresh() {
    const workspace = useWorkspaceStore.getState()
    if (!(workspace.activeRoot ?? workspace.root)) {
      set({ status: null, loading: false, branches: EMPTY_BRANCHES, stashes: [], log: [] })
      return
    }
    set({ loading: true })
    try {
      const status = await window.veylora.git.status()
      set({ status })
      if (status.isRepo) {
        const [branches, stashes, log] = await Promise.all([
          window.veylora.git.branchListing().catch(() => EMPTY_BRANCHES),
          window.veylora.git.stashList().catch(() => []),
          window.veylora.git.log(20).catch(() => []),
        ])
        set({ branches, stashes, log })
      } else {
        set({ branches: EMPTY_BRANCHES, stashes: [], log: [] })
      }
    } catch {
      set({ status: null })
    } finally {
      set({ loading: false })
    }
  },

  async refreshAll() {
    await get().refresh()
  },

  async loadDetails() {
    if (!get().status?.isRepo) return
    const [branches, stashes, log] = await Promise.all([
      window.veylora.git.branchListing().catch(() => EMPTY_BRANCHES),
      window.veylora.git.stashList().catch(() => []),
      window.veylora.git.log(20).catch(() => []),
    ])
    set({ branches, stashes, log })
  },

  async loadBranches() {
    if (!get().status?.isRepo) return
    const branches = await window.veylora.git.branchListing().catch(() => EMPTY_BRANCHES)
    set({ branches })
  },

  async loadStashes() {
    if (!get().status?.isRepo) return
    const stashes = await window.veylora.git.stashList().catch(() => [])
    set({ stashes })
  },

  async loadLog(limit = 20) {
    if (!get().status?.isRepo) return
    const log = await window.veylora.git.log(limit).catch(() => [])
    set({ log })
  },

  async stage(paths) {
    await window.veylora.git.stage(paths)
    await get().refresh()
  },

  async unstage(paths) {
    await window.veylora.git.unstage(paths)
    await get().refresh()
  },

  async discard(paths) {
    await window.veylora.git.discard(paths)
    await get().refresh()
    notify.success(`${paths.length} change${paths.length === 1 ? '' : 's'} discarded.`)
  },

  async commit(message) {
    set({ committing: true })
    try {
      const result = await window.veylora.git.commit(message)
      if (result.ok) {
        notify.success('Commit created successfully.', 'Source Control')
        await get().refresh()
        return true
      }
      notify.error(result.output || 'Commit failed.', 'Source Control')
      return false
    } catch (error) {
      notify.error(error instanceof Error ? error.message : String(error), 'Source Control')
      return false
    } finally {
      set({ committing: false })
    }
  },

  async checkout(branch) {
    await window.veylora.git.checkout(branch)
    await get().refresh()
    notify.info(`Switched to branch ${branch}.`, 'Source Control')
  },

  async checkoutRemote(branch) {
    return runOperation(set, get, `Checking out ${branch}…`, async () => {
      const result = await window.veylora.git.checkoutRemote(branch)
      return { result, success: `Checked out ${branch}.` }
    })
  },

  async createBranch(name, checkout = true) {
    return runOperation(set, get, `Creating branch ${name}…`, async () => {
      const result = await window.veylora.git.createBranch(name, checkout)
      return {
        result,
        success: checkout ? `Created and switched to branch ${name}.` : `Created branch ${name}.`,
      }
    })
  },

  async deleteBranch(name, force = false) {
    const result = await runOperation(set, get, `Deleting branch ${name}…`, async () => {
      const response = await window.veylora.git.deleteBranch(name, force)
      return { result: response, success: `Deleted branch ${name}.` }
    })
    return result
  },

  async renameBranch(from, to) {
    return runOperation(set, get, `Renaming branch ${from}…`, async () => {
      const result = await window.veylora.git.renameBranch(from, to)
      return { result, success: `Renamed branch ${from} to ${to}.` }
    })
  },

  async merge(branch) {
    return runOperation(set, get, `Merging ${branch}…`, async () => {
      const result = await window.veylora.git.merge(branch)
      return { result, success: `Merged ${branch} into ${get().status?.branch ?? 'the current branch'}.` }
    })
  },

  async fetch() {
    return runOperation(set, get, 'Fetching from remotes…', async () => {
      const result = await window.veylora.git.fetch()
      return { result, success: 'Fetched from all remotes.' }
    })
  },

  async pull() {
    return runOperation(set, get, 'Pulling changes…', async () => {
      const result = await window.veylora.git.pull()
      return { result, success: 'Pulled changes from the remote.' }
    })
  },

  async push(setUpstream = false) {
    return runOperation(set, get, 'Pushing commits…', async () => {
      const result = await window.veylora.git.push(setUpstream)
      return { result, success: 'Pushed commits to the remote.' }
    })
  },

  async stash(message) {
    return runOperation(set, get, 'Stashing changes…', async () => {
      const result = await window.veylora.git.stash(message)
      return { result, success: 'Stashed working changes.' }
    })
  },

  async applyStash(index) {
    return runOperation(set, get, 'Applying stash…', async () => {
      const result = await window.veylora.git.stashApply(index)
      return { result, success: 'Applied stashed changes.' }
    })
  },

  async popStash(index) {
    return runOperation(set, get, 'Popping stash…', async () => {
      const result = await window.veylora.git.stashPop(index)
      return { result, success: 'Applied and removed the stash entry.' }
    })
  },

  async dropStash(index) {
    return runOperation(set, get, 'Dropping stash…', async () => {
      const result = await window.veylora.git.stashDrop(index)
      return { result, success: 'Dropped stashed changes.' }
    })
  },

  async init() {
    await window.veylora.git.init()
    await get().refresh()
    notify.success('Initialized an empty Git repository.', 'Source Control')
  },
}))

type SetState = (partial: Partial<GitStore>) => void

async function runOperation(
  set: SetState,
  get: () => GitStore,
  busyLabel: string,
  operation: () => Promise<{ result: { ok: boolean; output: string }; success: string }>,
): Promise<boolean> {
  set({ busy: busyLabel })
  try {
    const { result, success } = await operation()
    if (!result.ok) {
      notify.error(firstLine(result.output) || 'The Git operation failed.', 'Source Control')
      return false
    }
    notify.success(success, 'Source Control')
    await get().refresh()
    return true
  } catch (error) {
    notify.error(error instanceof Error ? error.message : String(error), 'Source Control')
    return false
  } finally {
    set({ busy: null })
  }
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim())?.trim() ?? ''
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null
window.veylora.git.onChanged(() => {
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => void useGitStore.getState().refresh(), 250)
})

useWorkspaceStore.subscribe((state, previous) => {
  if (state.activeRoot !== previous.activeRoot || state.root !== previous.root) {
    if (state.activeRoot ?? state.root) void useGitStore.getState().refresh()
    else
      useGitStore.setState({
        status: null,
        branches: EMPTY_BRANCHES,
        stashes: [],
        log: [],
        busy: null,
      })
  }
})
