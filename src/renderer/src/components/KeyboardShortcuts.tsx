import { useEffect, useMemo, useState } from 'react'
import { getCommands, type Command } from '../lib/commands'
import { comboOf, normalizeKeybinding } from '../lib/keybindings'
import { useKeybindingsStore } from '../stores/keybindings'
import { Icon } from './Icon'

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS'])

function isBindable(combo: string): boolean {
  const parts = combo.split(' ')
  const last = parts[parts.length - 1]
  const tokens = last.split('+')
  if (tokens.some((token) => token === 'Ctrl' || token === 'Alt' || token === 'Meta')) return true
  return tokens.some((token) => /^F\d{1,2}$/.test(token))
}

function prettyCombo(combo: string): string {
  if (!combo) return 'Unbound'
  return combo.replace(/Meta/g, window.veylora.platform === 'darwin' ? 'Cmd' : 'Win')
}

function isModifierOnly(key: string): boolean {
  return MODIFIER_KEYS.has(key)
}

/**
 * Visual editor for command keybindings. Click a binding, press the new
 * combination, and the override is persisted immediately. Backspace removes
 * a binding and Escape cancels recording.
 */
export function KeyboardShortcuts({ onError }: { onError?: (message: string | null) => void }) {
  const overrides = useKeybindingsStore((state) => state.overrides)
  const [commands, setCommands] = useState<Command[]>(() => getCommands())
  const [query, setQuery] = useState('')
  const [recording, setRecording] = useState<string | null>(null)
  const [pendingChord, setPendingChord] = useState('')
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    const refresh = (): void => setCommands(getCommands())
    window.addEventListener('veylora:commands-changed', refresh)
    return () => window.removeEventListener('veylora:commands-changed', refresh)
  }, [])

  useEffect(() => {
    if (!recording) {
      useKeybindingsStore.getState().endRecording()
      setPendingChord('')
      return
    }
    useKeybindingsStore.getState().beginRecording()
    setPendingChord('')
    setMessage(null)
    onError?.(null)

    const finish = (combo: string): void => {
      const duplicate = effectiveCommands(commands, overrides).get(combo)
      if (duplicate && duplicate !== recording) {
        const entry = commands.find((command) => command.id === duplicate)
        setMessage(`Note: ${combo} is also assigned to ${entry?.title ?? duplicate}.`)
      } else {
        setMessage(null)
        onError?.(null)
      }
      useKeybindingsStore.getState().setOverride(recording, combo)
      setRecording(null)
      setPendingChord('')
    }

    const handler = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setRecording(null)
        setPendingChord('')
        setMessage(null)
        return
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        useKeybindingsStore.getState().setOverride(recording, '')
        setRecording(null)
        setPendingChord('')
        setMessage('Binding removed. The shortcut no longer does anything.')
        return
      }
      if (isModifierOnly(event.key)) return
      const combo = comboOf(event)
      if (pendingChord) {
        finish(`${pendingChord} ${combo}`)
        return
      }
      if (combo === 'Ctrl+K') {
        setPendingChord('Ctrl+K')
        setMessage('Chord started: press the second key, or Escape to cancel.')
        return
      }
      if (!isBindable(combo)) {
        setMessage('Add Ctrl, Alt or Win/Meta to the shortcut (function keys may be used alone).')
        return
      }
      finish(combo)
    }

    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [recording, pendingChord, commands, overrides, onError])

  useEffect(() => {
    if (!recording) return
    const cancel = (): void => {
      setRecording(null)
      setPendingChord('')
    }
    window.addEventListener('blur', cancel)
    return () => window.removeEventListener('blur', cancel)
  }, [recording])

  const effective = useMemo(() => {
    const map = new Map<string, string>()
    for (const command of commands) {
      const binding = overrides[command.id] ?? (command.keybinding ? normalizeKeybinding(command.keybinding) : '')
      if (binding) map.set(binding, command.id)
    }
    return map
  }, [commands, overrides])

  const q = query.trim().toLowerCase()
  const groups = useMemo(() => {
    const visible = commands
      .slice()
      .sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title))
      .filter((command) => {
        const binding = overrides[command.id] ?? command.keybinding ?? ''
        if (!q) return true
        return `${command.title} ${command.category} ${binding} ${command.id}`.toLowerCase().includes(q)
      })
    const grouped = new Map<string, Command[]>()
    for (const command of visible) {
      const list = grouped.get(command.category) ?? []
      list.push(command)
      grouped.set(command.category, list)
    }
    return [...grouped.entries()]
  }, [commands, overrides, q])

  const overriddenCount = Object.keys(overrides).length

  return (
    <section className="settings-group keybindings-section">
      <div className="keybindings-head">
        <h2>
          Keyboard Shortcuts <span className="faint">({overriddenCount} customized)</span>
        </h2>
        {overriddenCount > 0 ? (
          <button
            className="btn small"
            onClick={() => {
              useKeybindingsStore.getState().clearOverrides()
              setMessage('All keybindings restored to defaults.')
            }}
          >
            <Icon name="codicon-discard" /> Restore Defaults
          </button>
        ) : null}
      </div>
      <div className="settings-search">
        <Icon name="codicon-search" />
        <input
          value={query}
          placeholder="Search keybindings"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
        />
        {query ? (
          <button className="icon-btn" title="Clear" onClick={() => setQuery('')}>
            <Icon name="codicon-close" size={13} />
          </button>
        ) : null}
      </div>
      {message ? <div className="keybindings-message">{message}</div> : null}
      <div className="keybindings-list">
        {groups.map(([category, items]) => (
          <div key={category} className="keybindings-category">
            <div className="keybindings-category-title">{category}</div>
            {items.map((command) => {
              const override = overrides[command.id]
              const isOverridden = override !== undefined
              const binding = isOverridden
                ? override
                : command.keybinding
                  ? normalizeKeybinding(command.keybinding)
                  : ''
              const isRecording = recording === command.id
              return (
                <div key={command.id} className={`keybindings-row ${isRecording ? 'recording' : ''}`}>
                  <span className="keybindings-title">{command.title}</span>
                  {isOverridden ? <span className="keybindings-badge">customized</span> : null}
                  <span className="grow" />
                  <button
                    className={`keybindings-chip ${isRecording ? 'active' : ''} ${binding ? '' : 'empty'}`}
                    title={isRecording ? 'Press a shortcut, Backspace to unbind, Escape to cancel' : 'Change keybinding'}
                    onClick={() => setRecording(isRecording ? null : command.id)}
                  >
                    {isRecording ? (
                      pendingChord ? (
                        `${prettyCombo(pendingChord)} …`
                      ) : (
                        'Press keys…'
                      )
                    ) : binding ? (
                      prettyCombo(binding)
                    ) : (
                      'Unbound'
                    )}
                  </button>
                  {isOverridden ? (
                    <button
                      className="icon-btn"
                      title="Reset to default"
                      onClick={() => useKeybindingsStore.getState().removeOverride(command.id)}
                    >
                      <Icon name="codicon-discard" size={13} />
                    </button>
                  ) : null}
                </div>
              )
            })}
          </div>
        ))}
        {groups.length === 0 ? <div className="faint" style={{ padding: 12 }}>No matching commands.</div> : null}
      </div>
      <div className="faint keybindings-hint">
        Click a shortcut, then press the new keys. Chords such as Ctrl+K Ctrl+S are supported. Bindings are stored
        with your user preferences.
      </div>
    </section>
  )
}

function effectiveCommands(commands: Command[], overrides: Record<string, string>): Map<string, string> {
  const map = new Map<string, string>()
  for (const command of commands) {
    const binding = overrides[command.id] ?? (command.keybinding ? normalizeKeybinding(command.keybinding) : '')
    if (binding) map.set(binding, command.id)
  }
  return map
}
