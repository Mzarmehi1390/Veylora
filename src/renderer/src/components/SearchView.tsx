import { useEffect, useMemo, useRef, useState } from 'react'
import type { SearchResponse } from '@shared/types'
import { fileVisual } from '../lib/file-icons'
import { dirname, relativePath } from '../lib/path'
import { workspaceDisplayPath } from '../lib/workspace-roots'
import { openPath } from '../lib/actions'
import { recordPerformanceMetrics } from '../lib/performance'
import { notify } from '../stores/notifications'
import { confirmDialog } from '../stores/ui'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

export function SearchView() {
  const root = useWorkspaceStore((state) => state.root)
  const roots = useWorkspaceStore((state) => state.roots)
  const rootsKey = roots.map((item) => item.path).join('\u0000')
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [showReplace, setShowReplace] = useState(false)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [isRegex, setIsRegex] = useState(false)
  const [include, setInclude] = useState('')
  const [exclude, setExclude] = useState('')
  const [results, setResults] = useState<SearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const token = useRef(0)

  const run = async (): Promise<void> => {
    if (roots.length === 0 || !query.trim()) {
      setResults(null)
      return
    }
    const current = ++token.current
    setLoading(true)
    setError(null)
    try {
      const response = await window.veylora.search.search({
        query,
        caseSensitive,
        wholeWord,
        isRegex,
        include,
        exclude,
        maxResults: 1500,
      })
      if (token.current === current) {
        setResults(response)
        recordPerformanceMetrics({
          workspaceSearchMs: response.tookMs,
          workspaceSearchFiles: response.totalFiles,
          workspaceSearchMatches: response.totalMatches,
        })
      }
    } catch (caught) {
      if (token.current === current) {
        setError(caught instanceof Error ? caught.message : String(caught))
        setResults(null)
      }
    } finally {
      if (token.current === current) setLoading(false)
    }
  }

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!query.trim()) {
      setResults(null)
      setError(null)
      return
    }
    const timer = setTimeout(() => void run(), 420)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, caseSensitive, wholeWord, isRegex, include, exclude, rootsKey])

  const relative = useMemo(
    () => (path: string) =>
      roots.length > 1 ? workspaceDisplayPath(roots, path) : root ? relativePath(root, path) : path,
    [root, roots],
  )

  const replaceAll = async (): Promise<void> => {
    if (roots.length === 0 || !query || !results) return
    const confirmed = await confirmDialog({
      title: 'Replace All',
      message: `Replace ${results.totalMatches} occurrence${results.totalMatches === 1 ? '' : 's'} across ${results.totalFiles} file${results.totalFiles === 1 ? '' : 's'}?`,
      confirmLabel: 'Replace All',
      danger: true,
    })
    if (!confirmed) return
    try {
      const response = await window.veylora.search.replaceAll({
        query,
        replace: replacement,
        caseSensitive,
        wholeWord,
        isRegex,
        include,
        exclude,
      })
      notify.success(
        `Replaced ${response.replacements} occurrence${response.replacements === 1 ? '' : 's'} in ${response.filesChanged} file${response.filesChanged === 1 ? '' : 's'}.`,
        'Search',
      )
      await run()
      const { useFilesStore } = await import('../stores/files')
      for (const tab of useFilesStore.getState().tabs) {
        const match = response.filesChanged > 0
        if (match && !tab.dirty) {
          const file = await window.veylora.fs.readFile(tab.path).catch(() => null)
          if (file && !file.binary) {
            const { setModelContent, markSaved } = await import('../monaco/model-registry')
            setModelContent(tab.path, file.content, true)
            markSaved(tab.path)
          }
        }
      }
    } catch (caught) {
      notify.error(caught instanceof Error ? caught.message : String(caught), 'Search')
    }
  }

  if (roots.length === 0) {
    return <div className="search-empty">Open a folder to search across files.</div>
  }

  return (
    <div className="search-view">
      <div className="search-box">
        <input
          ref={inputRef}
          value={query}
          placeholder="Search"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void run()
            }
          }}
        />
        <button className="icon-btn" title="Toggle Replace" onClick={() => setShowReplace((value) => !value)}>
          <Icon name={showReplace ? 'codicon-chevron-down' : 'codicon-chevron-right'} />
        </button>
        <button className="icon-btn" title="Search" onClick={() => void run()}>
          <Icon name="codicon-search" />
        </button>
      </div>

      {showReplace ? (
        <div className="replace-row">
          <input
            value={replacement}
            placeholder="Replace"
            spellCheck={false}
            onChange={(event) => setReplacement(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void replaceAll()
              }
            }}
          />
          <button className="icon-btn" title="Replace All" onClick={() => void replaceAll()} disabled={!results}>
            <Icon name="codicon-replace-all" />
          </button>
        </div>
      ) : null}

      <div className="search-options">
        <button
          className={`search-option ${caseSensitive ? 'active' : ''}`}
          title="Match Case"
          onClick={() => setCaseSensitive((value) => !value)}
        >
          Aa
        </button>
        <button
          className={`search-option ${wholeWord ? 'active' : ''}`}
          title="Match Whole Word"
          onClick={() => setWholeWord((value) => !value)}
        >
          ab
        </button>
        <button
          className={`search-option ${isRegex ? 'active' : ''}`}
          title="Use Regular Expression"
          onClick={() => setIsRegex((value) => !value)}
        >
          .*
        </button>
        <span className="grow" />
        {loading ? <Icon name="codicon-loading" className="spin" size={14} style={{ alignSelf: 'center', marginRight: 6 }} /> : null}
      </div>

      <div className="search-field">
        <span>files to include</span>
        <input value={include} placeholder="e.g. src/**/*.ts" onChange={(event) => setInclude(event.target.value)} />
      </div>
      <div className="search-field" style={{ marginTop: 4 }}>
        <span>files to exclude</span>
        <input value={exclude} placeholder="e.g. **/*.min.js" onChange={(event) => setExclude(event.target.value)} />
      </div>

      {error ? <div className="search-empty" style={{ color: 'var(--danger)' }}>{error}</div> : null}

      {results ? (
        <div className="search-results">
          <div className="search-summary">
            <span>
              {results.totalMatches} result{results.totalMatches === 1 ? '' : 's'} in {results.totalFiles} file
              {results.totalFiles === 1 ? '' : 's'}
            </span>
            <span className="faint">{results.tookMs} ms</span>
            {results.truncated ? <span className="badge" style={{ marginLeft: 'auto' }}>truncated</span> : null}
          </div>
          {results.files.map((file) => {
            const rel = relative(file.path)
            const name = rel.split(/[\\/]/).pop() ?? rel
            const dir = dirname(rel)
            const visual = fileVisual(name)
            return (
              <div className="search-file" key={file.path}>
                <div className="search-file-header" onClick={() => void openPath(file.path, file.matches[0]?.line)}>
                  <Icon name={visual.icon} style={{ color: visual.color }} />
                  <span className="search-file-name">{name}</span>
                  <span className="search-file-dir">{dir === '.' ? '' : dir}</span>
                  <span className="search-file-count">{file.matches.length}</span>
                </div>
                {file.matches.slice(0, 60).map((match, index) => (
                  <div
                    className="search-match"
                    key={`${file.path}-${match.line}-${match.column}-${index}`}
                    onClick={() => void openPath(file.path, match.line, match.column)}
                    title={`${rel}:${match.line}:${match.column}`}
                  >
                    <span className="line-no">{match.line}</span>
                    <span className="match-text">
                      {match.preview.slice(0, match.matchStart)}
                      <mark>{match.preview.slice(match.matchStart, match.matchEnd)}</mark>
                      {match.preview.slice(match.matchEnd)}
                    </span>
                  </div>
                ))}
              </div>
            )
          })}
          {results.files.length === 0 ? <div className="search-empty">No results found.</div> : null}
        </div>
      ) : query && !loading && !error ? (
        <div className="search-empty">Type to search across the workspace.</div>
      ) : null}
    </div>
  )
}
