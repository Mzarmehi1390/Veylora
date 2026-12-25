import { useEffect, useRef, useState } from 'react'
import type { AgentCommand, AgentEntry, AgentFileEdit, AgentHunk } from '../stores/agent'
import { useAgentStore } from '../stores/agent'
import { useLayoutStore } from '../stores/layout'
import { useSettingsStore } from '../stores/settings'
import { useWorkspaceStore } from '../stores/workspace'
import { openFolderDialog } from '../lib/actions'
import { Icon } from './Icon'

type ProposalEntry = Extract<AgentEntry, { kind: 'proposal' }>

export function AgentView() {
  const entries = useAgentStore((state) => state.entries)
  const running = useAgentStore((state) => state.running)
  const send = useAgentStore((state) => state.send)
  const stop = useAgentStore((state) => state.stop)
  const clear = useAgentStore((state) => state.clear)
  const settings = useSettingsStore((state) => state.settings)
  const root = useWorkspaceStore((state) => state.root)
  const [input, setInput] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const configured = settings.ai.provider !== 'none'
  const ready = configured && Boolean(root)

  useEffect(() => {
    const element = listRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
  }, [entries, running])

  useEffect(() => {
    const element = inputRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(140, element.scrollHeight)}px`
  }, [input])

  const submit = (): void => {
    const text = input.trim()
    if (!text || running || !ready) return
    setInput('')
    void send(text)
  }

  const openAiSettings = (): void => {
    useLayoutStore.getState().setSidebarView('settings')
  }

  return (
    <div className="ai-view agent-view">
      <div className="ai-header">
        <Icon name="codicon-hubot" style={{ color: 'var(--accent-strong)' }} />
        <span>AI Agent</span>
        <button
          className="model"
          title="AI settings"
          onClick={openAiSettings}
          style={{ background: 'none' }}
        >
          {configured ? `${settings.ai.provider} · ${settings.ai.model}` : 'Not configured'}
        </button>
      </div>

      <div className="ai-messages" ref={listRef}>
        {entries.length === 0 ? (
          <div className="ai-empty">
            <Icon name="codicon-hubot" />
            {!configured ? (
              <>
                Connect a local Ollama model or any OpenAI-compatible endpoint so the agent can plan
                workspace changes.
                <div style={{ height: 12 }} />
                <button className="btn small primary" onClick={openAiSettings}>
                  <Icon name="codicon-settings-gear" /> Configure AI
                </button>
              </>
            ) : !root ? (
              <>
                Open a workspace folder so the agent can read project context and propose edits.
                <div style={{ height: 12 }} />
                <button className="btn small primary" onClick={() => void openFolderDialog()}>
                  <Icon name="codicon-folder-opened" /> Open Folder
                </button>
              </>
            ) : (
              <>
                Ask the agent to change or explain your workspace. It reads files, proposes
                multi-file edits as reviewable diffs and suggests follow-up commands. Nothing is
                written until you accept a hunk.
                <div style={{ height: 12 }} />
                <div className="ai-quick" style={{ justifyContent: 'center' }}>
                  <button
                    className="ai-chip"
                    onClick={() => void send('Explain the structure of this workspace and suggest improvements.')}
                  >
                    Explain workspace
                  </button>
                  <button
                    className="ai-chip"
                    onClick={() => void send('Add tests for the code in the active file.')}
                  >
                    Add tests
                  </button>
                  <button
                    className="ai-chip"
                    onClick={() => void send('Find bugs or issues in the active file and fix them.')}
                  >
                    Fix active file
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          entries.map((entry) => <AgentEntryView key={entry.id} entry={entry} />)
        )}
        {running ? (
          <div className="agent-running">
            <Icon name="codicon-loading" className="spin" size={12} /> Agent working…
          </div>
        ) : null}
      </div>

      <div className="ai-input-wrap">
        <div className="ai-quick">
          <button className="ai-chip" onClick={clear} disabled={entries.length === 0 && !running}>
            Clear
          </button>
          <span className="agent-hint">Files change only when you accept a hunk.</span>
        </div>
        <div className="ai-input-row">
          <textarea
            ref={inputRef}
            className="ai-input"
            placeholder={
              !configured
                ? 'Configure an AI provider in Settings first'
                : !root
                  ? 'Open a folder to give the agent workspace context'
                  : 'Ask the agent to build, refactor or fix something in this workspace…'
            }
            value={input}
            spellCheck={false}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                submit()
              }
            }}
          />
          {running ? (
            <button
              className="ai-send"
              title="Stop"
              onClick={stop}
              style={{ background: 'var(--danger)' }}
            >
              <Icon name="codicon-debug-stop" />
            </button>
          ) : (
            <button
              className="ai-send"
              title="Send (Enter)"
              disabled={!ready || !input.trim()}
              onClick={submit}
            >
              <Icon name="codicon-send" />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function AgentEntryView({ entry }: { entry: AgentEntry }) {
  if (entry.kind === 'user') {
    return (
      <div className="ai-msg user" style={{ whiteSpace: 'pre-wrap' }}>
        {entry.content}
      </div>
    )
  }
  if (entry.kind === 'assistant') {
    return (
      <div
        className="ai-msg assistant"
        style={{
          whiteSpace: 'pre-wrap',
          ...(entry.error ? { borderColor: 'var(--danger)' } : {}),
        }}
      >
        {entry.streaming ? entry.phase || 'Thinking…' : entry.content}
      </div>
    )
  }
  return <ProposalCard proposal={entry} />
}

function ProposalCard({ proposal }: { proposal: ProposalEntry }) {
  const acceptAll = useAgentStore((state) => state.acceptAll)
  const rejectAll = useAgentStore((state) => state.rejectAll)
  const runAllCommands = useAgentStore((state) => state.runAllCommands)

  const hunks = proposal.files.flatMap((file) => file.hunks)
  const pending = hunks.filter((hunk) => hunk.status === 'pending').length
  const accepted = hunks.filter((hunk) => hunk.status === 'accepted').length
  const rejected = hunks.filter((hunk) => hunk.status === 'rejected').length
  const failed = hunks.filter((hunk) => hunk.status === 'failed').length
  const pendingCommands = proposal.commands.filter((command) => command.status !== 'running').length

  return (
    <div className="agent-proposal">
      <div className="agent-proposal-head">
        <Icon name="codicon-diff" size={13} />
        <span>Proposed changes</span>
        <span className="grow" />
        {pending > 0 ? (
          <>
            <button
              className="btn small primary"
              title="Accept every pending hunk"
              onClick={() => void acceptAll(proposal.id)}
            >
              Accept all
            </button>
            <button
              className="btn small ghost"
              title="Reject every pending hunk"
              onClick={() => rejectAll(proposal.id)}
            >
              Reject all
            </button>
          </>
        ) : null}
      </div>
      {hunks.length > 0 ? (
        <div className="agent-note">
          {pending} pending · {accepted} accepted · {rejected} rejected
          {failed > 0 ? ` · ${failed} failed` : ''} — each hunk is written only on accept.
        </div>
      ) : null}

      {proposal.files.map((file) => (
        <AgentFileCard key={file.path} proposalId={proposal.id} file={file} />
      ))}

      {proposal.commands.length > 0 ? (
        <div className="agent-commands">
          <div className="agent-proposal-head" style={{ marginTop: 2 }}>
            <Icon name="codicon-terminal" size={12} />
            <span>Follow-up commands</span>
            <span className="grow" />
            {proposal.commands.length > 1 ? (
              <button
                className="btn small ghost"
                disabled={pendingCommands === 0}
                onClick={() => void runAllCommands(proposal.id)}
              >
                Run all
              </button>
            ) : null}
          </div>
          {proposal.commands.map((command) => (
            <AgentCommandRow key={command.id} proposalId={proposal.id} command={command} />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function AgentFileCard({ proposalId, file }: { proposalId: string; file: AgentFileEdit }) {
  const acceptFile = useAgentStore((state) => state.acceptFile)
  const rejectFile = useAgentStore((state) => state.rejectFile)
  const pending = file.hunks.filter((hunk) => hunk.status === 'pending').length
  const added = file.hunks.reduce((sum, hunk) => sum + hunk.added, 0)
  const removed = file.hunks.reduce((sum, hunk) => sum + hunk.removed, 0)

  return (
    <div className="agent-file">
      <div className="agent-file-head">
        <Icon name="codicon-file" size={12} />
        <span className="agent-file-path" title={file.path}>
          {file.path}
        </span>
        {!file.exists ? <span className="agent-status">new</span> : null}
        <span className="agent-counts">
          +{added} −{removed}
        </span>
        <span className="grow" />
        {pending > 0 ? (
          <>
            <button
              className="btn small primary"
              title="Accept all hunks in this file"
              onClick={() => void acceptFile(proposalId, file.path)}
            >
              Accept file
            </button>
            <button
              className="btn small ghost"
              title="Reject all hunks in this file"
              onClick={() => rejectFile(proposalId, file.path)}
            >
              Reject
            </button>
          </>
        ) : null}
      </div>
      {file.hunks.map((hunk) => (
        <AgentHunkCard key={hunk.id} proposalId={proposalId} path={file.path} hunk={hunk} />
      ))}
    </div>
  )
}

const HUNK_LABELS: Record<AgentHunk['status'], string> = {
  pending: 'pending',
  accepted: 'accepted',
  rejected: 'rejected',
  failed: 'failed',
}

function AgentHunkCard({
  proposalId,
  path,
  hunk,
}: {
  proposalId: string
  path: string
  hunk: AgentHunk
}) {
  const acceptHunk = useAgentStore((state) => state.acceptHunk)
  const rejectHunk = useAgentStore((state) => state.rejectHunk)
  return (
    <div className="agent-hunk">
      <div className="agent-hunk-head">
        <span className="agent-counts">
          +{hunk.added} −{hunk.removed}
        </span>
        <span className={`agent-status ${hunk.status}`}>{HUNK_LABELS[hunk.status]}</span>
        <span className="grow" />
        {hunk.status === 'pending' ? (
          <>
            <button
              className="btn small primary"
              onClick={() => void acceptHunk(proposalId, path, hunk.id)}
            >
              Accept
            </button>
            <button
              className="btn small ghost"
              onClick={() => rejectHunk(proposalId, path, hunk.id)}
            >
              Reject
            </button>
          </>
        ) : null}
      </div>
      <pre className="agent-diff">
        {hunk.diff.map((line, index) => (
          <div key={index} className={`agent-diff-line ${line.kind}`}>
            {line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  '}
            {line.text}
          </div>
        ))}
      </pre>
      {hunk.error ? <div className="agent-hunk-error">{hunk.error}</div> : null}
    </div>
  )
}

function AgentCommandRow({
  proposalId,
  command,
}: {
  proposalId: string
  command: AgentCommand
}) {
  const runCommand = useAgentStore((state) => state.runCommand)
  return (
    <div className="agent-command">
      <div className="agent-command-head">
        <span className="agent-file-path" title={command.label}>
          {command.label}
        </span>
        {command.cwd ? <span className="agent-counts">cwd: {command.cwd}</span> : null}
        <span className="grow" />
        <button
          className="btn small ghost"
          disabled={command.status === 'running'}
          onClick={() => void runCommand(proposalId, command.id)}
        >
          <Icon name="codicon-play" size={11} />{' '}
          {command.status === 'running' ? 'Running…' : command.status === 'idle' ? 'Run' : 'Run again'}
        </button>
      </div>
      <code>{command.command}</code>
      {command.status !== 'idle' && command.status !== 'running' ? (
        <div
          className={`agent-status ${command.status}`}
          style={{ alignSelf: 'flex-start' }}
        >
          {command.status === 'ok'
            ? `passed${command.exitCode !== undefined ? ` (exit ${command.exitCode})` : ''}`
            : `failed${command.exitCode !== undefined ? ` (exit ${command.exitCode})` : ''}`}
        </div>
      ) : null}
      {command.error ? <div className="agent-hunk-error">{command.error}</div> : null}
      {command.output ? <pre className="agent-command-output">{command.output}</pre> : null}
    </div>
  )
}
