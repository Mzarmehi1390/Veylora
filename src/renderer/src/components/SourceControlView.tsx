import { useEffect, useState } from 'react'
import type { GitChange, GitChangeStatus, GitLogEntry, GitStashEntry } from '@shared/types'
import { openPath } from '../lib/actions'
import { pickBranch, showGitHistory, manageStashes, stashChanges, deleteBranch, mergeBranch, createBranch, openCommit } from '../lib/commands'
import { fileVisual } from '../lib/file-icons'
import { basename, dirname, relativePath } from '../lib/path'
import { useFilesStore } from '../stores/files'
import { useGitStore } from '../stores/git'
import { useSettingsStore } from '../stores/settings'
import { notify } from '../stores/notifications'
import { useUiStore, confirmDialog, type ContextItem } from '../stores/ui'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

const STATUS_LETTER: Record<GitChangeStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflicted: '!',
}

export function SourceControlView() {
  const status = useGitStore((state) => state.status)
  const loading = useGitStore((state) => state.loading)
  const committing = useGitStore((state) => state.committing)
  const busy = useGitStore((state) => state.busy)
  const stashes = useGitStore((state) => state.stashes)
  const log = useGitStore((state) => state.log)
  const root = useWorkspaceStore((state) => state.activeRoot ?? state.root)
  const [message, setMessage] = useState('')
  const [generatingMessage, setGeneratingMessage] = useState(false)
  const [stagedOpen, setStagedOpen] = useState(true)
  const [changesOpen, setChangesOpen] = useState(true)
  const [stashesOpen, setStashesOpen] = useState(true)
  const [historyOpen, setHistoryOpen] = useState(true)

  useEffect(() => {
    void useGitStore.getState().refresh()
  }, [root])

  const staged = (status?.changes ?? []).filter((change) => change.staged)
  const unstaged = (status?.changes ?? []).filter((change) => change.unstaged)

  const commit = async (): Promise<void> => {
    if (!message.trim()) return
    const ok = await useGitStore.getState().commit(message.trim())
    if (ok) setMessage('')
  }

  const generateCommitMessage = async (): Promise<void> => {
    const settings = useSettingsStore.getState().settings
    if (settings.ai.provider === 'none') {
      notify.warning('Configure an AI provider in Settings first.', 'Veylora AI')
      return
    }
    const stagedChanges = (status?.changes ?? []).filter((change) => change.staged)
    if (stagedChanges.length === 0) {
      notify.info('Stage changes before generating a commit message.', 'Veylora AI')
      return
    }
    setGeneratingMessage(true)
    const diff = await window.veylora.git.stagedDiff().catch(() => '')
    if (!diff.trim()) {
      notify.info('No staged diff to summarize.', 'Veylora AI')
      setGeneratingMessage(false)
      return
    }
    const id = `commitmsg_${Date.now()}`
    let buffer = ''
    const cleanup = (): void => {
      unsubChunk()
      unsubDone()
      unsubError()
    }
    const unsubChunk = window.veylora.ai.onChunk((rid, chunk) => {
      if (rid !== id) return
      buffer += chunk
      setMessage(buffer.trim())
    })
    const unsubDone = window.veylora.ai.onDone((rid) => {
      if (rid !== id) return
      cleanup()
      setGeneratingMessage(false)
      setMessage(buffer.trim())
    })
    const unsubError = window.veylora.ai.onError((rid, errorMessage) => {
      if (rid !== id) return
      cleanup()
      setGeneratingMessage(false)
      notify.error(errorMessage, 'Veylora AI')
    })
    window.veylora.ai.start({
      id,
      messages: [
        {
          role: 'system',
          content:
            'You write concise Git commit messages. Reply with only the commit message, no explanation, no quotes. Use conventional commits format (type: subject). Keep the subject under 72 characters.',
        },
        { role: 'user', content: `Write a commit message for this staged diff:\n\n${diff}` },
      ],
    })
  }

  const discard = async (change: GitChange): Promise<void> => {
    const confirmed = await confirmDialog({
      title: 'Discard Changes',
      message: `Discard all changes to ${basename(change.path)}? This cannot be undone.`,
      confirmLabel: 'Discard',
      danger: true,
    })
    if (confirmed) await useGitStore.getState().discard([change.path])
  }

  const changeMenu = (event: React.MouseEvent, change: GitChange, isStaged: boolean): void => {
    event.preventDefault()
    event.stopPropagation()
    const items: ContextItem[] = [
      isStaged
        ? {
            label: 'Unstage Changes',
            icon: 'codicon-minus',
            action: () => useGitStore.getState().unstage([change.path]),
          }
        : {
            label: 'Stage Changes',
            icon: 'codicon-add',
            action: () => useGitStore.getState().stage([change.path]),
          },
      {
        label: 'Open Changes',
        icon: 'codicon-diff',
        action: () => useFilesStore.getState().openDiff(change.path, isStaged),
      },
      { separator: true },
      { label: 'Open File', icon: 'codicon-go-to-file', action: () => openPath(change.path) },
      {
        label: 'Reveal in File Explorer',
        icon: 'codicon-folder-opened',
        action: () => void window.veylora.fs.reveal(change.path),
      },
      ...(!isStaged
        ? [
            { separator: true },
            {
              label: 'Discard Changes',
              icon: 'codicon-discard',
              danger: true,
              action: () => discard(change),
            },
          ]
        : []),
    ]
    useUiStore.getState().openContextMenu(event.clientX, event.clientY, items)
  }

  const openScmMenu = (event: React.MouseEvent): void => {
    const items: ContextItem[] = [
      { label: 'Fetch from Remote', icon: 'codicon-cloud', action: () => void useGitStore.getState().fetch() },
      { label: 'Pull from Remote', icon: 'codicon-cloud-download', action: () => void useGitStore.getState().pull() },
      { label: 'Push to Remote', icon: 'codicon-cloud-upload', action: () => void useGitStore.getState().push() },
      { separator: true },
      { label: 'Create Branch…', icon: 'codicon-add', action: () => void createBranch() },
      { label: 'Delete Branch…', icon: 'codicon-trash', action: () => void deleteBranch() },
      { label: 'Merge Branch…', icon: 'codicon-git-merge', action: () => void mergeBranch() },
      { separator: true },
      { label: 'Stash Changes…', icon: 'codicon-archive', action: () => void stashChanges() },
      { label: 'Apply or Pop Stash…', icon: 'codicon-cloud-download', action: () => void manageStashes() },
      { separator: true },
      { label: 'View Commit History…', icon: 'codicon-history', action: () => void showGitHistory() },
      { label: 'Refresh', icon: 'codicon-refresh', action: () => void useGitStore.getState().refresh() },
    ]
    useUiStore.getState().openContextMenu(event.clientX, event.clientY, items)
  }

  const stashMenu = (event: React.MouseEvent, stash: GitStashEntry): void => {
    event.preventDefault()
    event.stopPropagation()
    const items: ContextItem[] = [
      {
        label: 'Apply Stash',
        icon: 'codicon-cloud-download',
        action: () => void useGitStore.getState().applyStash(stash.index),
      },
      {
        label: 'Pop Stash',
        icon: 'codicon-arrow-up',
        action: () => void useGitStore.getState().popStash(stash.index),
      },
      {
        label: 'Drop Stash',
        icon: 'codicon-trash',
        danger: true,
        action: () =>
          void confirmDialog({
            title: 'Drop Stash',
            message: `Drop "${stash.message || `stash@{${stash.index}}`}"? This cannot be undone.`,
            confirmLabel: 'Drop Stash',
            danger: true,
          }).then((confirmed) => {
            if (confirmed) void useGitStore.getState().dropStash(stash.index)
          }),
      },
    ]
    useUiStore.getState().openContextMenu(event.clientX, event.clientY, items)
  }

  if (!root) {
    return (
      <div className="scm-empty">
        <Icon name="codicon-source-control" />
        Open a folder to use source control.
      </div>
    )
  }

  if (loading && !status) {
    return (
      <div className="scm-empty">
        <Icon name="codicon-loading" className="spin" />
        Checking repository status…
      </div>
    )
  }

  if (!status?.isRepo) {
    return (
      <div className="scm-empty">
        <Icon name="codicon-repo" />
        <div>The folder is not a Git repository.</div>
        <div style={{ height: 10 }} />
        <button className="btn primary" onClick={() => void useGitStore.getState().init()}>
          <Icon name="codicon-git-commit" /> Initialize Repository
        </button>
      </div>
    )
  }

  return (
    <div className="scm-view">
      {busy ? (
        <div className="scm-busy">
          <Icon name="codicon-loading" className="spin" size={12} />
          <span className="truncate">{busy}</span>
        </div>
      ) : null}

      <div className="scm-branch-row">
        <div className="scm-branch" title="Checkout branch" onClick={() => void pickBranch()}>
          <Icon name="codicon-git-branch" />
          <span className="truncate">{status.branch ?? 'HEAD'}</span>
          {status.ahead > 0 ? <span className="scm-ahead" title={`${status.ahead} ahead`}>↑{status.ahead}</span> : null}
          {status.behind > 0 ? <span className="scm-behind" title={`${status.behind} behind`}>↓{status.behind}</span> : null}
          <Icon name="codicon-chevron-down" size={12} className="scm-branch-chevron" />
        </div>
        <div className="scm-sync">
          <button
            className="icon-btn"
            title="Pull"
            disabled={Boolean(busy)}
            onClick={() => void useGitStore.getState().pull()}
          >
            <Icon name="codicon-cloud-download" size={14} />
          </button>
          <button
            className="icon-btn"
            title="Push"
            disabled={Boolean(busy)}
            onClick={() => void useGitStore.getState().push()}
          >
            <Icon name="codicon-cloud-upload" size={14} />
          </button>
          <button
            className="icon-btn"
            title="Refresh"
            disabled={Boolean(busy)}
            onClick={() => void useGitStore.getState().refresh()}
          >
            <Icon name="codicon-refresh" size={14} />
          </button>
          <button className="icon-btn" title="More Actions…" onClick={openScmMenu}>
            <Icon name="codicon-ellipsis" size={14} />
          </button>
        </div>
      </div>

      <div className="scm-scroll">
        {status.changes.length === 0 ? (
          <div className="scm-empty compact">
            <Icon name="codicon-pass" />
            <div>No changes. Your working tree is clean.</div>
          </div>
        ) : (
          <>
            {staged.length > 0 ? (
              <div className="scm-group">
                <div className="scm-group-header" onClick={() => setStagedOpen((value) => !value)}>
                  <Icon name={stagedOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'} size={12} />
                  Staged Changes
                  <span className="count">{staged.length}</span>
                  <div className="scm-group-actions">
                    <button
                      className="icon-btn"
                      title="Unstage All"
                      onClick={(event) => {
                        event.stopPropagation()
                        void useGitStore.getState().unstage(staged.map((change) => change.path))
                      }}
                    >
                      <Icon name="codicon-minus" size={13} />
                    </button>
                  </div>
                </div>
                {stagedOpen
                  ? staged.map((change) => (
                      <ChangeRow
                        key={`staged-${change.path}`}
                        change={change}
                        root={root}
                        staged
                        onOpen={() => useFilesStore.getState().openDiff(change.path, true)}
                        onContextMenu={(event) => changeMenu(event, change, true)}
                      />
                    ))
                  : null}
              </div>
            ) : null}

            <div className="scm-group">
              <div className="scm-group-header" onClick={() => setChangesOpen((value) => !value)}>
                <Icon name={changesOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'} size={12} />
                Changes
                <span className="count">{unstaged.length}</span>
                <div className="scm-group-actions">
                  <button
                    className="icon-btn"
                    title="Stash All Changes"
                    onClick={(event) => {
                      event.stopPropagation()
                      void stashChanges()
                    }}
                  >
                    <Icon name="codicon-archive" size={13} />
                  </button>
                  <button
                    className="icon-btn"
                    title="Stage All Changes"
                    onClick={(event) => {
                      event.stopPropagation()
                      void useGitStore.getState().stage(unstaged.map((change) => change.path))
                    }}
                  >
                    <Icon name="codicon-add" size={13} />
                  </button>
                </div>
              </div>
              {changesOpen
                ? unstaged.map((change) => (
                    <ChangeRow
                      key={`change-${change.path}`}
                      change={change}
                      root={root}
                      onOpen={() => useFilesStore.getState().openDiff(change.path, false)}
                      onContextMenu={(event) => changeMenu(event, change, false)}
                    />
                  ))
                : null}
            </div>
          </>
        )}

        {stashes.length > 0 ? (
          <div className="scm-group">
            <div className="scm-group-header" onClick={() => setStashesOpen((value) => !value)}>
              <Icon name={stashesOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'} size={12} />
              Stashes
              <span className="count">{stashes.length}</span>
              <div className="scm-group-actions">
                <button
                  className="icon-btn"
                  title="Manage Stashes"
                  onClick={(event) => {
                    event.stopPropagation()
                    void manageStashes()
                  }}
                >
                  <Icon name="codicon-ellipsis" size={13} />
                </button>
              </div>
            </div>
            {stashesOpen
              ? stashes.map((stash) => (
                  <StashRow key={stash.index} stash={stash} onContextMenu={(event) => stashMenu(event, stash)} />
                ))
              : null}
          </div>
        ) : null}

        {log.length > 0 ? (
          <div className="scm-group">
            <div className="scm-group-header" onClick={() => setHistoryOpen((value) => !value)}>
              <Icon name={historyOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'} size={12} />
              History
              <span className="count">{log.length}</span>
              <div className="scm-group-actions">
                <button
                  className="icon-btn"
                  title="View All Commits"
                  onClick={(event) => {
                    event.stopPropagation()
                    void showGitHistory()
                  }}
                >
                  <Icon name="codicon-history" size={13} />
                </button>
              </div>
            </div>
            {historyOpen
              ? log.slice(0, 12).map((entry) => (
                  <CommitRow
                    key={entry.hash}
                    entry={entry}
                    onOpen={() => void openCommit(entry.hash, entry.shortHash, entry.message)}
                  />
                ))
              : null}
          </div>
        ) : null}
      </div>

      <div className="scm-commit-row">
        <textarea
          className="scm-commit-input"
          placeholder={`Message (${status.branch ?? 'HEAD'})`}
          value={message}
          spellCheck={false}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              void commit()
            }
          }}
        />
        <div style={{ display: 'flex', gap: 6, alignItems: 'stretch' }}>
          <button
            className="icon-btn"
            title="Generate commit message with AI"
            disabled={generatingMessage || committing || staged.length === 0 || useSettingsStore.getState().settings.ai.provider === 'none'}
            onClick={() => void generateCommitMessage()}
            style={{ flex: 'none', width: 32, height: 'auto', borderRadius: 6, border: '1px solid var(--border-strong)' }}
          >
            <Icon name={generatingMessage ? 'codicon-loading' : 'codicon-sparkle'} className={generatingMessage ? 'spin' : ''} size={14} />
          </button>
          <button
            className="btn primary"
            style={{ flex: 1 }}
            disabled={committing || !message.trim() || staged.length === 0}
          title={staged.length === 0 ? 'Stage changes before committing' : 'Commit staged changes (Ctrl+Enter)'}
          onClick={() => void commit()}
        >
          <Icon name={committing ? 'codicon-loading' : 'codicon-check'} className={committing ? 'spin' : ''} />
          Commit
        </button>
      </div>
      </div>
    </div>
  )
}

function StashRow({ stash, onContextMenu }: { stash: GitStashEntry; onContextMenu(event: React.MouseEvent): void }) {
  return (
    <div
      className="scm-stash"
      title={`${stash.message}${stash.branch ? ` (on ${stash.branch})` : ''}\n${stash.date}`}
      onContextMenu={onContextMenu}
    >
      <Icon name="codicon-archive" size={13} />
      <span className="file-name truncate">{stash.message || `stash@{${stash.index}}`}</span>
      {stash.branch ? <span className="scm-stash-branch">{stash.branch}</span> : null}
      <div className="actions">
        <button
          className="icon-btn"
          title="Apply Stash"
          onClick={(event) => {
            event.stopPropagation()
            void useGitStore.getState().applyStash(stash.index)
          }}
        >
          <Icon name="codicon-cloud-download" size={12} />
        </button>
        <button
          className="icon-btn"
          title="Pop Stash"
          onClick={(event) => {
            event.stopPropagation()
            void useGitStore.getState().popStash(stash.index)
          }}
        >
          <Icon name="codicon-arrow-up" size={12} />
        </button>
      </div>
    </div>
  )
}

function CommitRow({ entry, onOpen }: { entry: GitLogEntry; onOpen(): void }) {
  return (
    <div
      className="scm-commit"
      title={`${entry.message}\n${entry.author} · ${entry.date}`}
      onClick={onOpen}
    >
      <Icon name="codicon-git-commit" size={13} />
      <span className="file-name truncate">{entry.message || entry.shortHash}</span>
      {entry.refs ? <span className="scm-ref truncate">{entry.refs}</span> : null}
      <span className="scm-commit-hash">{entry.shortHash}</span>
    </div>
  )
}

function ChangeRow({
  change,
  root,
  staged = false,
  onOpen,
  onContextMenu,
}: {
  change: GitChange
  root: string
  staged?: boolean
  onOpen(): void
  onContextMenu(event: React.MouseEvent): void
}) {
  const rel = relativePath(root, change.path)
  const visual = fileVisual(basename(change.path), false, false)
  return (
    <div
      className="scm-change"
      title={`${rel}${change.oldPath ? ` (from ${relativePath(root, change.oldPath)})` : ''}`}
      onClick={onOpen}
      onDoubleClick={() => void openPath(change.path)}
      onContextMenu={onContextMenu}
    >
      <span className={`scm-status ${change.status}`}>{STATUS_LETTER[change.status]}</span>
      <Icon name={visual.icon} size={13} style={{ color: visual.color }} />
      <span className="file-name">{basename(change.path)}</span>
      <span className="file-dir">{dirname(rel) === '.' ? '' : dirname(rel)}</span>
      <div className="actions">
        <button
          className="icon-btn"
          title={staged ? 'Unstage' : 'Stage'}
          onClick={(event) => {
            event.stopPropagation()
            if (staged) void useGitStore.getState().unstage([change.path])
            else void useGitStore.getState().stage([change.path])
          }}
        >
          <Icon name={staged ? 'codicon-minus' : 'codicon-add'} size={12} />
        </button>
        {!staged ? (
          <button
            className="icon-btn"
            title="Discard Changes"
            onClick={(event) => {
              event.stopPropagation()
              void (async () => {
                const confirmed = await confirmDialog({
                  title: 'Discard Changes',
                  message: `Discard all changes to ${basename(change.path)}? This cannot be undone.`,
                  confirmLabel: 'Discard',
                  danger: true,
                })
                if (confirmed) await useGitStore.getState().discard([change.path])
              })()
            }}
          >
            <Icon name="codicon-discard" size={12} />
          </button>
        ) : null}
      </div>
    </div>
  )
}
