import { useEffect, useState } from 'react'
import type { RemoteProfile, RemoteProfileInput } from '@shared/types'
import { useRemoteStore } from '../stores/remote'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

interface FormState {
  id: string | null
  name: string
  host: string
  user: string
  port: string
  identityFile: string
  defaultPath: string
  password: string
}

const EMPTY_FORM: FormState = {
  id: null,
  name: '',
  host: '',
  user: '',
  port: '22',
  identityFile: '',
  defaultPath: '',
  password: '',
}

function formFromProfile(profile: RemoteProfile): FormState {
  return {
    id: profile.id,
    name: profile.name ?? '',
    host: profile.host,
    user: profile.user ?? '',
    port: String(profile.port || 22),
    identityFile: profile.identityFile ?? '',
    defaultPath: profile.defaultPath ?? '',
    password: profile.password ?? '',
  }
}

function remoteRootLabel(root: string): string {
  const rest = root.startsWith('ssh://') ? root.slice('ssh://'.length) : root
  const slash = rest.indexOf('/')
  return slash >= 0 ? rest.slice(slash) : '/'
}

export function RemoteView() {
  const profiles = useRemoteStore((state) => state.profiles)
  const status = useRemoteStore((state) => state.status)
  const busy = useRemoteStore((state) => state.busy)
  const loading = useRemoteStore((state) => state.loading)
  const error = useRemoteStore((state) => state.error)
  const root = useWorkspaceStore((state) => state.root)
  const [form, setForm] = useState<FormState | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    void useRemoteStore.getState().load()
  }, [])

  const openNew = (): void => {
    setFormError(null)
    setForm({ ...EMPTY_FORM })
  }

  const openEdit = (profile: RemoteProfile): void => {
    setFormError(null)
    setForm(formFromProfile(profile))
  }

  const save = async (connectAfter: boolean): Promise<void> => {
    if (!form) return
    const host = form.host.trim()
    if (!host) {
      setFormError('Host is required.')
      return
    }
    const port = Number.parseInt(form.port.trim() || '22', 10)
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      setFormError('Port must be between 1 and 65535.')
      return
    }
    const input: RemoteProfileInput = {
      id: form.id,
      name: form.name.trim() || host,
      host,
      user: form.user.trim(),
      port,
      identityFile: form.identityFile.trim() || null,
      defaultPath: form.defaultPath.trim() || '/',
      password: form.password || null,
    }
    const saved = await useRemoteStore.getState().saveProfile(input)
    if (!saved) return
    setFormError(null)
    if (connectAfter) {
      setForm(null)
      await useRemoteStore.getState().connect(saved.id, saved.defaultPath || '/')
    } else {
      setForm(formFromProfile(saved))
    }
  }

  const handleDisconnect = async (): Promise<void> => {
    const workspace = useWorkspaceStore.getState()
    if (workspace.roots.length > 0 && workspace.roots.every((item) => item.path.startsWith('ssh://'))) {
      await workspace.close()
    }
    await useRemoteStore.getState().disconnect()
  }

  const handleDelete = async (profile: RemoteProfile): Promise<void> => {
    const answer = await window.veylora.dialog.message({
      type: 'warning',
      title: 'Delete SSH Connection',
      message: `Remove "${profile.name || profile.host}"?`,
      detail: 'Saved connection settings will be deleted from this device.',
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    })
    if (answer !== 0) return
    if (status.profileId === profile.id) await handleDisconnect()
    await useRemoteStore.getState().deleteProfile(profile.id)
  }

  const active = status.state !== 'disconnected'
  const remoteWorkspace = root?.startsWith('ssh://') ?? false

  return (
    <div className="remote-view">
      <div className="remote-toolbar">
        <span className="remote-toolbar-title">SSH Connections</span>
        <button className="btn small primary" disabled={busy} onClick={openNew}>
          <Icon name="codicon-add" /> Add
        </button>
      </div>

      {active || status.error ? (
        <div className={`remote-status ${status.state}`}>
          <div className="remote-status-head">
            <Icon
              name={status.state === 'reconnecting' ? 'codicon-sync' : 'codicon-remote'}
              className={status.state === 'reconnecting' ? 'spin' : ''}
            />
            <div className="remote-status-text">
              <div className="remote-status-title">
                {status.state === 'connected'
                  ? `Connected to ${status.profileName ?? status.host ?? 'remote host'}`
                  : status.state === 'reconnecting'
                    ? 'Reconnecting…'
                    : 'Connection lost'}
              </div>
              {status.host ? (
                <div className="remote-status-detail">
                  {status.host}
                  {status.root ? ` · ${remoteRootLabel(status.root)}` : ''}
                </div>
              ) : null}
              {status.error ? <div className="remote-status-error">{status.error}</div> : null}
            </div>
          </div>
          <div className="remote-status-actions">
            {status.state === 'connected' ? (
              <>
                <button
                  className="btn small ghost"
                  disabled={busy}
                  onClick={() => void useRemoteStore.getState().reconnect()}
                >
                  <Icon name="codicon-sync" /> Reconnect
                </button>
                <button
                  className="btn small ghost"
                  disabled={busy}
                  onClick={() => void handleDisconnect()}
                >
                  <Icon name="codicon-plug" /> Disconnect
                </button>
              </>
            ) : (
              <>
                {status.state === 'reconnecting' ? null : (
                  <button
                    className="btn small primary"
                    disabled={busy}
                    onClick={() => void useRemoteStore.getState().reconnect()}
                  >
                    <Icon name="codicon-sync" /> Reconnect
                  </button>
                )}
                <button
                  className="btn small ghost"
                  disabled={busy}
                  onClick={() => void handleDisconnect()}
                >
                  Close
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}

      {form ? (
        <form
          className="remote-form"
          onSubmit={(event) => {
            event.preventDefault()
            void save(false)
          }}
        >
          <div className="remote-form-title">
            {form.id ? 'Edit SSH Connection' : 'New SSH Connection'}
          </div>
          <label className="remote-field">
            <span>Name</span>
            <input
              className="remote-input"
              value={form.name}
              placeholder="My server"
              autoFocus
              onChange={(event) => setForm({ ...form, name: event.target.value })}
            />
          </label>
          <label className="remote-field">
            <span>Host</span>
            <input
              className="remote-input"
              value={form.host}
              placeholder="example.com or 192.168.1.10"
              onChange={(event) => setForm({ ...form, host: event.target.value })}
            />
          </label>
          <div className="remote-field-row">
            <label className="remote-field grow">
              <span>User</span>
              <input
                className="remote-input"
                value={form.user}
                placeholder="root"
                onChange={(event) => setForm({ ...form, user: event.target.value })}
              />
            </label>
            <label className="remote-field port">
              <span>Port</span>
              <input
                className="remote-input"
                value={form.port}
                inputMode="numeric"
                onChange={(event) => setForm({ ...form, port: event.target.value })}
              />
            </label>
          </div>
          <label className="remote-field">
            <span>Private key (optional)</span>
            <input
              className="remote-input"
              value={form.identityFile}
              placeholder="~/.ssh/id_ed25519"
              onChange={(event) => setForm({ ...form, identityFile: event.target.value })}
            />
          </label>
          <label className="remote-field">
            <span>Default folder</span>
            <input
              className="remote-input"
              value={form.defaultPath}
              placeholder="/home/user/project"
              onChange={(event) => setForm({ ...form, defaultPath: event.target.value })}
            />
          </label>
          <label className="remote-field">
            <span>Password (optional)</span>
            <input
              className="remote-input"
              type="password"
              value={form.password}
              placeholder="Leave empty for keys or ssh-agent"
              onChange={(event) => setForm({ ...form, password: event.target.value })}
            />
          </label>
          {formError ? <div className="remote-form-error">{formError}</div> : null}
          <div className="remote-form-actions">
            <button type="submit" className="btn small" disabled={busy}>
              Save
            </button>
            <button
              type="button"
              className="btn small primary"
              disabled={busy}
              onClick={() => void save(true)}
            >
              <Icon name="codicon-plug" /> Save &amp; Connect
            </button>
            <button
              type="button"
              className="btn small ghost"
              onClick={() => {
                setForm(null)
                setFormError(null)
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {loading && profiles.length === 0 ? (
        <div className="remote-empty">Loading connections…</div>
      ) : profiles.length === 0 && !form ? (
        <div className="remote-empty">
          <Icon name="codicon-remote" size={26} />
          <div className="remote-empty-title">No SSH connections</div>
          <div className="remote-empty-desc">
            Add a host to open remote folders, search and edit files, run terminals, use language
            servers and source control on the remote machine.
          </div>
          <button className="btn small primary" onClick={openNew}>
            <Icon name="codicon-add" /> Add SSH Connection
          </button>
        </div>
      ) : (
        <div className="remote-list">
          {profiles.map((profile) => {
            const isActive = status.state === 'connected' && status.profileId === profile.id
            const user = profile.user?.trim()
            const target = `${user ? `${user}@` : ''}${profile.host}:${profile.port || 22}`
            return (
              <div key={profile.id} className={`remote-profile ${isActive ? 'active' : ''}`}>
                <div className="remote-profile-head">
                  <Icon name="codicon-server" />
                  <div className="remote-profile-text">
                    <div className="remote-profile-name truncate">{profile.name || profile.host}</div>
                    <div className="remote-profile-host truncate">{target}</div>
                    {profile.defaultPath ? (
                      <div className="remote-profile-path truncate">{profile.defaultPath}</div>
                    ) : null}
                  </div>
                  {isActive ? <span className="remote-profile-badge">Connected</span> : null}
                </div>
                <div className="remote-profile-actions">
                  <button
                    className="btn small primary"
                    disabled={busy}
                    onClick={() =>
                      void useRemoteStore
                        .getState()
                        .connect(profile.id, profile.defaultPath || '/')
                    }
                  >
                    <Icon name="codicon-plug" /> {isActive ? 'Open' : 'Connect'}
                  </button>
                  <span className="grow" />
                  <button
                    className="icon-btn"
                    title="Edit connection"
                    onClick={() => openEdit(profile)}
                  >
                    <Icon name="codicon-edit" size={14} />
                  </button>
                  <button
                    className="icon-btn"
                    title="Delete connection"
                    onClick={() => void handleDelete(profile)}
                  >
                    <Icon name="codicon-trash" size={14} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {status.state === 'disconnected' && remoteWorkspace ? (
        <div className="remote-hint">
          The remote workspace is still open, but file, terminal and source control actions need a
          connection. Use Reconnect to restore it.
        </div>
      ) : null}
      {error ? <div className="remote-hint error">{error}</div> : null}
    </div>
  )
}
