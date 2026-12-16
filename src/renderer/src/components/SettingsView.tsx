import { useEffect, useRef, useState } from 'react'
import { DEFAULT_SETTINGS } from '@shared/defaults'
import type { Settings } from '@shared/types'
import { openSettingsJson } from '../lib/actions'
import { useSettingsStore } from '../stores/settings'
import { confirmDialog } from '../stores/ui'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'
import { KeyboardShortcuts } from './KeyboardShortcuts'
import type { ReactNode } from 'react'

type Group = 'Appearance' | 'Editor' | 'Files' | 'Terminal'
type Kind = 'toggle' | 'number' | 'text' | 'select'

interface Def {
  key: keyof Settings
  group: Group
  label: string
  desc: string
  kind: Kind
  options?: { value: string; label: string }[]
  min?: number
  max?: number
  step?: number
  width?: number
}

const DEFS: Def[] = [
  {
    key: 'theme',
    group: 'Appearance',
    label: 'Color Theme',
    desc: 'The workbench and editor color theme.',
    kind: 'select',
    options: [
      { value: 'veylora-dark', label: 'Veylora Dark' },
      { value: 'veylora-midnight', label: 'Veylora Midnight' },
      { value: 'veylora-light', label: 'Veylora Light' },
      { value: 'veylora-contrast', label: 'Veylora High Contrast' },
    ],
  },
  {
    key: 'fontFamily',
    group: 'Appearance',
    label: 'Editor Font Family',
    desc: 'Font used in the code editor.',
    kind: 'text',
    width: 300,
  },
  {
    key: 'fontSize',
    group: 'Appearance',
    label: 'Editor Font Size',
    desc: 'Font size in pixels.',
    kind: 'number',
    min: 8,
    max: 42,
    step: 1,
  },
  {
    key: 'fontLigatures',
    group: 'Appearance',
    label: 'Font Ligatures',
    desc: 'Render ligatures such as => and != using the font.',
    kind: 'toggle',
  },
  {
    key: 'lineHeight',
    group: 'Appearance',
    label: 'Line Height',
    desc: 'Multiplier applied to the editor font size.',
    kind: 'number',
    min: 1,
    max: 3,
    step: 0.05,
  },
  {
    key: 'tabSize',
    group: 'Editor',
    label: 'Tab Size',
    desc: 'Number of columns a tab represents.',
    kind: 'number',
    min: 1,
    max: 8,
    step: 1,
  },
  {
    key: 'insertSpaces',
    group: 'Editor',
    label: 'Insert Spaces',
    desc: 'Insert spaces when pressing Tab. Disable to use tabs.',
    kind: 'toggle',
  },
  {
    key: 'wordWrap',
    group: 'Editor',
    label: 'Word Wrap',
    desc: 'Wrap long lines at the editor viewport width.',
    kind: 'toggle',
  },
  {
    key: 'minimap',
    group: 'Editor',
    label: 'Minimap',
    desc: 'Show the code overview minimap on the right.',
    kind: 'toggle',
  },
  {
    key: 'smoothScrolling',
    group: 'Editor',
    label: 'Smooth Scrolling',
    desc: 'Animate scrolling in the editor.',
    kind: 'toggle',
  },
  {
    key: 'cursorBlinking',
    group: 'Editor',
    label: 'Cursor Blinking',
    desc: 'Animation style for the caret.',
    kind: 'select',
    options: [
      { value: 'blink', label: 'Blink' },
      { value: 'smooth', label: 'Smooth' },
      { value: 'phase', label: 'Phase' },
      { value: 'expand', label: 'Expand' },
      { value: 'solid', label: 'Solid' },
    ],
  },
  {
    key: 'bracketPairColorization',
    group: 'Editor',
    label: 'Bracket Pair Colorization',
    desc: 'Colorize matching brackets independently.',
    kind: 'toggle',
  },
  {
    key: 'renderWhitespace',
    group: 'Editor',
    label: 'Render Whitespace',
    desc: 'When to display whitespace characters.',
    kind: 'select',
    options: [
      { value: 'none', label: 'None' },
      { value: 'boundary', label: 'Boundary' },
      { value: 'selection', label: 'Selection' },
      { value: 'trailing', label: 'Trailing' },
      { value: 'all', label: 'All' },
    ],
  },
  {
    key: 'wordBasedSuggestions',
    group: 'Editor',
    label: 'Word-based Suggestions',
    desc: 'Suggest words from the open document.',
    kind: 'toggle',
  },
  {
    key: 'breadcrumbs',
    group: 'Editor',
    label: 'Breadcrumbs',
    desc: 'Show the file path bar above the editor.',
    kind: 'toggle',
  },
  {
    key: 'stickyScroll',
    group: 'Editor',
    label: 'Sticky Scroll',
    desc: 'Keep enclosing scopes visible while scrolling.',
    kind: 'toggle',
  },
  {
    key: 'autoSave',
    group: 'Files',
    label: 'Auto Save',
    desc: 'Automatically save dirty editors.',
    kind: 'select',
    options: [
      { value: 'off', label: 'Off' },
      { value: 'afterDelay', label: 'After Delay' },
      { value: 'onFocusChange', label: 'On Focus Change' },
    ],
  },
  {
    key: 'autoSaveDelay',
    group: 'Files',
    label: 'Auto Save Delay',
    desc: 'Delay in milliseconds before an auto save happens.',
    kind: 'number',
    min: 200,
    max: 10000,
    step: 100,
  },
  {
    key: 'formatOnSave',
    group: 'Files',
    label: 'Format On Save',
    desc: 'Run the document formatter when saving.',
    kind: 'toggle',
  },
  {
    key: 'trimTrailingWhitespace',
    group: 'Files',
    label: 'Trim Trailing Whitespace',
    desc: 'Remove trailing whitespace on save.',
    kind: 'toggle',
  },
  {
    key: 'insertFinalNewline',
    group: 'Files',
    label: 'Insert Final Newline',
    desc: 'Ensure saved files end with a newline.',
    kind: 'toggle',
  },
  {
    key: 'confirmDelete',
    group: 'Files',
    label: 'Confirm Delete',
    desc: 'Ask before deleting files and folders.',
    kind: 'toggle',
  },
  {
    key: 'autoReveal',
    group: 'Files',
    label: 'Auto Reveal in Explorer',
    desc: 'Select the active file in the explorer automatically.',
    kind: 'toggle',
  },
  {
    key: 'terminalFontFamily',
    group: 'Terminal',
    label: 'Terminal Font Family',
    desc: 'Font used by the integrated terminal.',
    kind: 'text',
    width: 300,
  },
  {
    key: 'terminalFontSize',
    group: 'Terminal',
    label: 'Terminal Font Size',
    desc: 'Font size for terminal text.',
    kind: 'number',
    min: 8,
    max: 32,
    step: 1,
  },
  {
    key: 'terminalCursorBlink',
    group: 'Terminal',
    label: 'Terminal Cursor Blink',
    desc: 'Blink the cursor in the terminal.',
    kind: 'toggle',
  },
  {
    key: 'terminalScrollback',
    group: 'Terminal',
    label: 'Terminal Scrollback',
    desc: 'Number of lines kept in terminal history.',
    kind: 'number',
    min: 500,
    max: 100000,
    step: 500,
  },
]

const GROUPS: Group[] = ['Appearance', 'Editor', 'Files', 'Terminal']

export function SettingsView() {
  const settings = useSettingsStore((state) => state.settings)
  const update = useSettingsStore((state) => state.update)
  const root = useWorkspaceStore((state) => state.root)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<'user' | 'workspace'>('user')

  useEffect(() => {
    if (!root) setScope('user')
  }, [root])

  const q = query.trim().toLowerCase()
  const matches = (...texts: string[]): boolean =>
    !q || texts.join(' ').toLowerCase().includes(q)

  const persist = (patch: Partial<Settings>): void => {
    void update(patch, scope)
  }

  const setValue = (key: keyof Settings, value: string | number | boolean): void => {
    persist({ [key]: value } as unknown as Partial<Settings>)
  }

  const reset = async (): Promise<void> => {
    const confirmed = await confirmDialog({
      title: scope === 'workspace' ? 'Reset Workspace Settings' : 'Reset Settings',
      message:
        scope === 'workspace'
          ? 'Overwrite the workspace settings with the default values?'
          : 'Reset every setting to its default value?',
      confirmLabel: 'Reset',
      danger: true,
    })
    if (confirmed) await update(DEFAULT_SETTINGS, scope)
  }

  const aiVisible = matches('ai assistant provider ollama openai endpoint model api key temperature')
  const excludeVisible = matches('exclude explorer search ignore patterns')

  return (
    <div className="settings-view">
      <div className="settings-inner">
        <h1 className="settings-title">Settings</h1>
        <div className="settings-sub">
          {scope === 'workspace'
            ? 'Workspace preferences are stored in .vscode/settings.json and override user settings.'
            : 'User preferences are stored in settings.json and applied immediately.'}
        </div>

        <div className="settings-scope" role="tablist" aria-label="Settings scope">
          <button className={scope === 'user' ? 'active' : ''} onClick={() => setScope('user')}>
            <Icon name="codicon-account" size={13} /> User
          </button>
          <button
            className={scope === 'workspace' ? 'active' : ''}
            disabled={!root}
            title={root ? root : 'Open a folder to edit workspace settings'}
            onClick={() => setScope('workspace')}
          >
            <Icon name="codicon-root-folder" size={13} /> Workspace
          </button>
          <span className="grow" />
          <span className="faint">{scope === 'workspace' ? '.vscode/settings.json' : 'settings.json'}</span>
        </div>

        <div className="settings-search">
          <Icon name="codicon-search" />
          <input
            value={query}
            placeholder="Search settings"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button className="icon-btn" title="Clear" onClick={() => setQuery('')}>
              <Icon name="codicon-close" size={13} />
            </button>
          ) : null}
        </div>

        {GROUPS.map((group) => {
          const defs = DEFS.filter((def) => def.group === group && matches(def.group, def.label, def.desc))
          if (defs.length === 0) return null
          return (
            <section className="settings-group" key={group}>
              <h2>{group}</h2>
              {defs.map((def) => (
                <Row key={def.key} label={def.label} desc={def.desc}>
                  <Control def={def} value={settings[def.key]} onChange={(value) => setValue(def.key, value)} />
                </Row>
              ))}
            </section>
          )
        })}

        {aiVisible ? (
          <section className="settings-group">
            <h2>Veylora AI</h2>
            <Row label="Provider" desc="Choose a local Ollama server or any OpenAI-compatible endpoint.">
              <select
                className="select-input"
                value={settings.ai.provider}
                onChange={(event) =>
                  persist({ ai: { ...settings.ai, provider: event.target.value as Settings['ai']['provider'] } })
                }
              >
                <option value="none">Off</option>
                <option value="ollama">Ollama</option>
                <option value="openai">OpenAI compatible</option>
              </select>
            </Row>
            <Row label="Endpoint" desc="Base URL of the API, for example http://127.0.0.1:11434.">
              <TextControl
                value={settings.ai.endpoint}
                width={320}
                placeholder="http://127.0.0.1:11434"
                onCommit={(value) => persist({ ai: { ...settings.ai, endpoint: value } })}
              />
            </Row>
            <Row label="Model" desc="Model identifier, for example qwen2.5-coder:7b or gpt-4o-mini.">
              <TextControl
                value={settings.ai.model}
                width={240}
                placeholder="qwen2.5-coder:7b"
                onCommit={(value) => persist({ ai: { ...settings.ai, model: value } })}
              />
            </Row>
            <Row label="API Key" desc="Optional bearer token for OpenAI-compatible endpoints.">
              <TextControl
                value={settings.ai.apiKey}
                width={240}
                password
                placeholder="sk-…"
                onCommit={(value) => persist({ ai: { ...settings.ai, apiKey: value } })}
              />
            </Row>
            <Row label="Temperature" desc="Higher values give more varied answers. 0–2.">
              <input
                className="number-input"
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={settings.ai.temperature}
                onChange={(event) => {
                  const value = event.target.valueAsNumber
                  if (!Number.isFinite(value)) return
                  persist({ ai: { ...settings.ai, temperature: value } })
                }}
              />
            </Row>
          </section>
        ) : null}

        {excludeVisible ? (
          <section className="settings-group">
            <h2>Exclude Patterns</h2>
            <Row label="Explorer Exclude" desc="Comma-separated folder names hidden from the explorer tree.">
              <ListControl
                value={settings.explorerExclude}
                onCommit={(value) => persist({ explorerExclude: value })}
              />
            </Row>
            <Row label="Search Exclude" desc="Comma-separated glob patterns skipped by workspace search.">
              <ListControl
                value={settings.searchExclude}
                onCommit={(value) => persist({ searchExclude: value })}
              />
            </Row>
          </section>
        ) : null}

        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <button className="btn" onClick={() => void openSettingsJson(scope)}>
            <Icon name="codicon-json" /> Open {scope === 'workspace' ? 'Workspace' : 'User'} settings.json
          </button>
          <button className="btn ghost" onClick={() => void reset()}>
            <Icon name="codicon-discard" /> Reset to Defaults
          </button>
        </div>

        <KeyboardShortcuts />
      </div>
    </div>
  )
}

function Row({ label, desc, children }: { label: string; desc: string; children: ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-info">
        <div className="setting-label">{label}</div>
        <div className="setting-desc">{desc}</div>
      </div>
      <div className="setting-control">{children}</div>
    </div>
  )
}

function Control({
  def,
  value,
  onChange,
}: {
  def: Def
  value: unknown
  onChange(value: string | number | boolean): void
}) {
  if (def.kind === 'toggle') {
    const on = Boolean(value)
    return (
      <button
        role="switch"
        aria-checked={on}
        className={`switch ${on ? 'on' : ''}`}
        onClick={() => onChange(!on)}
      />
    )
  }

  if (def.kind === 'select') {
    return (
      <select className="select-input" value={String(value)} onChange={(event) => onChange(event.target.value)}>
        {(def.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    )
  }

  if (def.kind === 'number') {
    return (
      <input
        className="number-input"
        type="number"
        min={def.min}
        max={def.max}
        step={def.step}
        value={Number(value)}
        onChange={(event) => {
          const next = event.target.valueAsNumber
          if (!Number.isFinite(next)) return
          onChange(Math.min(def.max ?? next, Math.max(def.min ?? next, next)))
        }}
      />
    )
  }

  return (
    <TextControl
      value={String(value)}
      width={def.width}
      onCommit={(next) => onChange(next)}
    />
  )
}

function TextControl({
  value,
  onCommit,
  width = 220,
  placeholder,
  password = false,
}: {
  value: string
  onCommit(value: string): void
  width?: number
  placeholder?: string
  password?: boolean
}) {
  const [draft, setDraft] = useState(value)
  const focused = useRef(false)

  useEffect(() => {
    if (!focused.current) setDraft(value)
  }, [value])

  const commit = (): void => {
    focused.current = false
    if (draft !== value) onCommit(draft)
  }

  return (
    <input
      className="text-input"
      type={password ? 'password' : 'text'}
      style={{ width }}
      value={draft}
      placeholder={placeholder}
      spellCheck={false}
      onFocus={() => {
        focused.current = true
      }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          setDraft(value)
          focused.current = false
          event.currentTarget.blur()
        }
      }}
    />
  )
}

function ListControl({ value, onCommit }: { value: string[]; onCommit(value: string[]): void }) {
  const joined = value.join(', ')
  const [draft, setDraft] = useState(joined)
  const focused = useRef(false)

  useEffect(() => {
    if (!focused.current) setDraft(joined)
  }, [joined])

  const commit = (): void => {
    focused.current = false
    const next = draft
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    if (next.join('\u0000') !== value.join('\u0000')) onCommit(next)
  }

  return (
    <input
      className="text-input"
      style={{ width: 340 }}
      value={draft}
      placeholder="node_modules, dist, .git"
      spellCheck={false}
      onFocus={() => {
        focused.current = true
      }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
      }}
    />
  )
}
