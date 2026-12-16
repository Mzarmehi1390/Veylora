import { useEffect, useMemo, useRef, useState } from 'react'
import type { ExtensionInfo } from '@shared/types'
import { useExtensionsStore } from '../stores/extensions'
import { useSettingsStore } from '../stores/settings'
import { Icon } from './Icon'

type Tab = 'installed' | 'marketplace' | 'builtin'

export function ExtensionsView() {
  const items = useExtensionsStore((state) => state.items)
  const marketplace = useExtensionsStore((state) => state.marketplace)
  const contributions = useExtensionsStore((state) => state.contributions)
  const loading = useExtensionsStore((state) => state.loading)
  const searching = useExtensionsStore((state) => state.searching)
  const busy = useExtensionsStore((state) => state.busy)
  const error = useExtensionsStore((state) => state.error)
  const search = useExtensionsStore((state) => state.search)
  const load = useExtensionsStore((state) => state.load)
  const install = useExtensionsStore((state) => state.install)
  const installVsix = useExtensionsStore((state) => state.installVsix)
  const uninstall = useExtensionsStore((state) => state.uninstall)
  const toggle = useExtensionsStore((state) => state.toggle)
  const applyTheme = useExtensionsStore((state) => state.applyTheme)
  const clearTheme = useExtensionsStore((state) => state.clearTheme)
  const extensionTheme = useSettingsStore((state) => state.settings.extensionTheme)

  const [tab, setTab] = useState<Tab>('installed')
  const [query, setQuery] = useState('')
  const [showThemes, setShowThemes] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!useExtensionsStore.getState().initialized) void load()
  }, [load])

  useEffect(() => {
    if (tab !== 'marketplace') return
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      void search(query)
    }, query.trim() ? 320 : 0)
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [tab, query, search])

  const installed = useMemo(() => items.filter((item) => !item.builtin), [items])
  const builtin = useMemo(() => items.filter((item) => item.builtin), [items])

  const filteredInstalled = useMemo(() => filterExtensions(installed, query), [installed, query])
  const filteredBuiltin = useMemo(() => filterExtensions(builtin, query), [builtin, query])
  const filteredMarketplace = useMemo(() => filterExtensions(marketplace, query), [marketplace, query])

  const themes = contributions?.themes ?? []
  const languages = contributions?.languages ?? []
  const snippets = contributions?.snippets.length ?? 0

  return (
    <div className="ext-view">
      <div className="ext-tabs">
        <button className={tab === 'installed' ? 'active' : ''} onClick={() => setTab('installed')}>
          Installed
          {installed.length > 0 ? <span className="ext-count">{installed.length}</span> : null}
        </button>
        <button className={tab === 'marketplace' ? 'active' : ''} onClick={() => setTab('marketplace')}>
          Marketplace
        </button>
        <button className={tab === 'builtin' ? 'active' : ''} onClick={() => setTab('builtin')}>
          Built-in
        </button>
      </div>

      <div className="ext-search">
        <Icon name="codicon-search" size={13} />
        <input
          value={query}
          placeholder={tab === 'marketplace' ? 'Search Open VSX marketplace' : 'Filter extensions'}
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && tab === 'marketplace') void search(query)
          }}
        />
        {searching ? <Icon name="codicon-loading" className="spin" size={13} /> : null}
      </div>

      {error ? <div className="ext-error">{error}</div> : null}

      {tab === 'installed' ? (
        <>
          <div className="ext-toolbar">
            <button className="btn small" onClick={() => void installVsix()} disabled={Boolean(busy.vsix)}>
              <Icon name="codicon-cloud-download" />
              {busy.vsix ?? 'Install from VSIX…'}
            </button>
            <button className="icon-btn" title="Refresh" onClick={() => void load()}>
              <Icon name="codicon-refresh" size={14} />
            </button>
            <button className="icon-btn" title="Open Extensions Folder" onClick={() => void window.veylora.extensions.openFolder()}>
              <Icon name="codicon-folder-opened" size={14} />
            </button>
          </div>

          {themes.length > 0 ? (
            <div className="ext-themes">
              <button className="ext-themes-head" onClick={() => setShowThemes((value) => !value)}>
                <Icon name={showThemes ? 'codicon-chevron-down' : 'codicon-chevron-right'} size={12} />
                Color Themes
                <span className="ext-count">{themes.length}</span>
              </button>
              {showThemes
                ? themes.map((theme) => (
                    <button
                      key={theme.id}
                      className={`ext-theme-row ${extensionTheme === theme.id ? 'active' : ''}`}
                      onDoubleClick={() => void applyTheme(theme.id)}
                      onClick={() => void applyTheme(theme.id)}
                    >
                      <Icon name={extensionTheme === theme.id ? 'codicon-check' : 'codicon-color-mode'} size={13} />
                      <span>{theme.label}</span>
                      <span className="faint">{theme.extensionId}</span>
                    </button>
                  ))
                : null}
              {extensionTheme ? (
                <button className="ext-theme-row" onClick={() => void clearTheme()}>
                  <Icon name="codicon-discard" size={13} />
                  <span>Reset to built-in theme</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {languages.length > 0 || snippets > 0 ? (
            <div className="ext-summary">
              {languages.length > 0 ? `${languages.length} languages` : ''}
              {languages.length > 0 && snippets > 0 ? ' · ' : ''}
              {snippets > 0 ? `${snippets} snippet sets` : ''}
            </div>
          ) : null}

          {loading && filteredInstalled.length === 0 ? <LoadingRow label="Loading extensions…" /> : null}
          {!loading && filteredInstalled.length === 0 ? (
            <div className="ext-empty">
              <Icon name="codicon-extensions" />
              <div>No installed extensions yet.</div>
              <button className="btn small" onClick={() => setTab('marketplace')}>
                Browse Marketplace
              </button>
            </div>
          ) : null}
          {filteredInstalled.map((extension) => (
            <ExtensionRow
              key={extension.id}
              extension={extension}
              busy={busy[extension.id]}
              onInstall={() => void install(extension.id)}
              onUninstall={() => void uninstall(extension.id)}
              onToggle={() => void toggle(extension.id, !extension.enabled)}
            />
          ))}
          <div className="ext-note">
            Extensions run in a sandboxed host process. Themes, snippets, languages, commands, diagnostics and language
            providers are supported. Extensions that depend on Microsoft-proprietary APIs or full debug adapters may only
            be partially compatible.
          </div>
        </>
      ) : null}

      {tab === 'marketplace' ? (
        <>
          {!query.trim() ? <div className="ext-section-title">Popular on Open VSX</div> : null}
          {searching && filteredMarketplace.length === 0 ? <LoadingRow label="Searching Open VSX…" /> : null}
          {!searching && filteredMarketplace.length === 0 ? (
            <div className="ext-empty">
              <Icon name="codicon-search" />
              <div>{query.trim() ? `No extensions match “${query}”.` : 'No results from Open VSX.'}</div>
            </div>
          ) : null}
          {filteredMarketplace.map((extension) => (
            <ExtensionRow
              key={extension.id}
              extension={extension}
              marketplace
              busy={busy[extension.id]}
              onInstall={() => void install(extension.id)}
              onUninstall={() => void uninstall(extension.id)}
            />
          ))}
          <div className="ext-note">
            Marketplace search uses the open <strong>Open VSX</strong> registry. Microsoft-only extensions (for example
            the closed-source C# or Remote packs) are not published there and cannot be installed.
          </div>
        </>
      ) : null}

      {tab === 'builtin' ? (
        <>
          {filteredBuiltin.map((extension) => (
            <ExtensionRow key={extension.id} extension={extension} />
          ))}
          <div className="ext-note">Built-in capabilities are always enabled and cannot be removed.</div>
        </>
      ) : null}
    </div>
  )
}

function LoadingRow({ label }: { label: string }) {
  return (
    <div className="ext-item">
      <span className="ext-icon">
        <Icon name="codicon-loading" className="spin" />
      </span>
      <div className="ext-body">
        <div className="ext-name">{label}</div>
      </div>
    </div>
  )
}

function ExtensionRow({
  extension,
  marketplace = false,
  busy,
  onInstall,
  onUninstall,
  onToggle,
}: {
  extension: ExtensionInfo
  marketplace?: boolean
  busy?: string
  onInstall?: () => void
  onUninstall?: () => void
  onToggle?: () => void
}) {
  const installed = extension.installed
  const disabled = extension.enabled === false

  return (
    <div className={`ext-item ${disabled ? 'disabled' : ''}`}>
      <span className="ext-icon">
        <Icon name={extension.icon ?? (marketplace ? 'codicon-cloud' : 'codicon-extensions')} />
      </span>
      <div className="ext-body">
        <div className="ext-name">
          <span className="ext-title">{extension.displayName ?? extension.name}</span>
          {extension.builtin ? <span className="badge">built-in</span> : null}
          {!extension.builtin && installed && !disabled ? <span className="badge green">enabled</span> : null}
          {!extension.builtin && installed && disabled ? <span className="badge muted">disabled</span> : null}
        </div>
        <div className="ext-desc">{extension.description}</div>
        <div className="ext-meta">
          {extension.publisher ? <span>{extension.publisher}</span> : null}
          <span>v{extension.installedVersion ?? extension.version}</span>
          {extension.installs ? <span>{formatCount(extension.installs)} installs</span> : null}
          {extension.rating ? <span>★ {extension.rating.toFixed(1)}</span> : null}
          {extension.categories?.length ? <span>{extension.categories.slice(0, 2).join(', ')}</span> : null}
        </div>
        {!extension.builtin ? (
          <div className="ext-actions">
            {installed && onToggle ? (
              <button className="btn tiny" onClick={onToggle} disabled={Boolean(busy)}>
                {disabled ? 'Enable' : 'Disable'}
              </button>
            ) : null}
            {installed && onUninstall ? (
              <button className="btn tiny danger" onClick={onUninstall} disabled={Boolean(busy)}>
                Uninstall
              </button>
            ) : null}
            {!installed && onInstall ? (
              <button className="btn tiny primary" onClick={onInstall} disabled={Boolean(busy)}>
                {busy ?? 'Install'}
              </button>
            ) : null}
            {busy ? <span className="faint">{busy}</span> : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function filterExtensions(items: ExtensionInfo[], query: string): ExtensionInfo[] {
  const value = query.trim().toLowerCase()
  if (!value) return items
  return items.filter((extension) =>
    `${extension.displayName ?? ''} ${extension.name} ${extension.description} ${extension.publisher ?? ''} ${extension.id}`
      .toLowerCase()
      .includes(value),
  )
}

function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return String(value)
}
