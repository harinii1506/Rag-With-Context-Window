import { useState } from 'react';
import { Check, Layers, Pencil, Plus, Trash2, X } from 'lucide-react';
import { api } from '../api/client';
import { useFoundation } from '../context/FoundationContext';
import { Workspace } from '../types/api';

export default function WorkspacesPage() {
  const {
    workspaces,
    activeWorkspaceId,
    switchWorkspace,
    refreshWorkspaces,
    setActiveSection,
  } = useFoundation();

  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPrompt, setNewPrompt] = useState('');
  const [newRagDefault, setNewRagDefault] = useState(true);
  const [newTopK, setNewTopK] = useState(5);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPrompt, setEditPrompt] = useState('');
  const [editTopK, setEditTopK] = useState(5);
  const [editRagDefault, setEditRagDefault] = useState(true);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = await api.createWorkspace({
        name: newName.trim(),
        description: newDesc.trim(),
        system_prompt: newPrompt.trim(),
        rag_enabled_default: newRagDefault,
        top_k: newTopK,
      });
      setNewName('');
      setNewDesc('');
      setNewPrompt('');
      await refreshWorkspaces();
      await switchWorkspace(res.workspace.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create workspace.');
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (ws: Workspace) => {
    setEditingId(ws.id);
    setEditName(ws.name);
    setEditDesc(ws.description);
    setEditPrompt(ws.system_prompt);
    setEditTopK(ws.top_k);
    setEditRagDefault(ws.rag_enabled_default);
    setError(null);
  };

  const handleSaveEdit = async (wsId: string) => {
    if (!editName.trim()) return;
    setError(null);
    try {
      await api.updateWorkspace(wsId, {
        name: editName.trim(),
        description: editDesc.trim(),
        system_prompt: editPrompt.trim(),
        top_k: editTopK,
        rag_enabled_default: editRagDefault,
      });
      setEditingId(null);
      await refreshWorkspaces();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update workspace.');
    }
  };

  const handleDelete = async (ws: Workspace) => {
    if (workspaces.length <= 1) return;
    if (
      !window.confirm(
        `Delete workspace "${ws.name}" and all of its documents, vectors, conversations, and study items?`
      )
    ) {
      return;
    }
    setError(null);
    try {
      await api.deleteWorkspace(ws.id);
      const updated = await refreshWorkspaces();
      if (ws.id === activeWorkspaceId && updated.length > 0) {
        await switchWorkspace(updated[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete workspace.');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.35rem' }}>
      <section>
        <span className="eyebrow">
          <Layers size={13} />
          <span>Strict Knowledge &amp; Memory Isolation</span>
        </span>
        <h1 style={{ fontSize: 'var(--text-2xl)', marginBottom: '0.25rem' }}>
          AI Workspaces
        </h1>
        <p style={{ color: 'var(--color-ink-muted)', marginBottom: 0 }}>
          Each workspace maintains its own isolated SQLite documents, FAISS/NumPy vector index,
          chat history, Gemini interaction IDs, and study decks.
        </p>
      </section>

      {error && (
        <div className="alert-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="btn-icon" onClick={() => setError(null)} aria-label="Dismiss">
            <X size={15} />
          </button>
        </div>
      )}

      {/* Workspace Cards */}
      <div className="grid grid-2">
        {workspaces.map((ws) => {
          const isActive = ws.id === activeWorkspaceId;
          const isEditing = editingId === ws.id;

          return (
            <div
              key={ws.id}
              className="editorial-card"
              style={{
                borderColor: isActive ? 'var(--color-burgundy)' : 'var(--color-border)',
                borderWidth: isActive ? '2px' : '1px',
              }}
            >
              {isEditing ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  <input
                    type="text"
                    className="input-field"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Workspace name"
                  />
                  <input
                    type="text"
                    className="input-field"
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    placeholder="Description"
                  />
                  <textarea
                    rows={2}
                    className="input-field"
                    value={editPrompt}
                    onChange={(e) => setEditPrompt(e.target.value)}
                    placeholder="Optional workspace instructions for Gemini"
                  />
                  <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <label style={{ fontSize: '0.82rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                      <input
                        type="checkbox"
                        checked={editRagDefault}
                        onChange={(e) => setEditRagDefault(e.target.checked)}
                      />
                      <span>RAG ON by default</span>
                    </label>
                    <label style={{ fontSize: '0.82rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                      <span>Top-K:</span>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={editTopK}
                        onChange={(e) => setEditTopK(Number(e.target.value))}
                        className="input-field"
                        style={{ width: 68, padding: '0.25rem 0.45rem' }}
                      />
                    </label>
                  </div>
                  <div style={{ display: 'flex', gap: '0.45rem', justifyContent: 'flex-end' }}>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditingId(null)}>
                      Cancel
                    </button>
                    <button type="button" className="btn btn-burgundy btn-sm" onClick={() => handleSaveEdit(ws.id)}>
                      <Check size={14} /> Save
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem', marginBottom: '0.4rem' }}>
                    <div>
                      <h2 style={{ fontSize: 'var(--text-lg)', marginBottom: '0.2rem' }}>{ws.name}</h2>
                      <p style={{ fontSize: '0.85rem', color: 'var(--color-ink-muted)', marginBottom: '0.5rem' }}>
                        {ws.description || 'Isolated knowledge & chat workspace.'}
                      </p>
                    </div>
                    {isActive && <span className="tag tag-burgundy">Active</span>}
                  </div>

                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.85rem' }}>
                    <span className="tag">{ws.indexed_document_count} Indexed Docs</span>
                    <span className="tag">{ws.conversation_count} Chats</span>
                    <span className="tag">Top-K: {ws.top_k}</span>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.45rem' }}>
                    <div style={{ display: 'flex', gap: '0.45rem' }}>
                      <button
                        type="button"
                        className={`btn btn-sm ${isActive ? 'btn-wine' : 'btn-burgundy'}`}
                        onClick={async () => {
                          await switchWorkspace(ws.id);
                          setActiveSection('chat');
                        }}
                      >
                        {isActive ? 'Open Chat' : 'Switch & Open'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={async () => {
                          await switchWorkspace(ws.id);
                          setActiveSection('knowledge');
                        }}
                      >
                        Documents
                      </button>
                    </div>

                    <div style={{ display: 'flex', gap: '0.35rem' }}>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => startEdit(ws)}
                        aria-label={`Edit ${ws.name}`}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => handleDelete(ws)}
                        disabled={workspaces.length <= 1}
                        aria-label={`Delete ${ws.name}`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      {/* Create New Workspace */}
      <section className="editorial-card">
        <h2 style={{ fontSize: 'var(--text-lg)', marginBottom: '0.75rem' }}>
          Create New Workspace
        </h2>
        <form onSubmit={handleCreate} className="grid grid-2">
          <div>
            <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.3rem' }}>
              Workspace Name
            </label>
            <input
              type="text"
              className="input-field"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g., Machine Learning Exam Prep"
              required
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.3rem' }}>
              Description
            </label>
            <input
              type="text"
              className="input-field"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Short summary of what lives in this workspace"
            />
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.3rem' }}>
              Optional Workspace Instructions
            </label>
            <input
              type="text"
              className="input-field"
              value={newPrompt}
              onChange={(e) => setNewPrompt(e.target.value)}
              placeholder="e.g., Explain concepts step-by-step for undergraduate exam review"
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.84rem' }}>
              <input
                type="checkbox"
                checked={newRagDefault}
                onChange={(e) => setNewRagDefault(e.target.checked)}
              />
              <span>RAG Mode ON by default</span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.84rem' }}>
              <span>Top-K:</span>
              <input
                type="number"
                min={1}
                max={20}
                value={newTopK}
                onChange={(e) => setNewTopK(Number(e.target.value))}
                className="input-field"
                style={{ width: 68, padding: '0.3rem 0.5rem' }}
              />
            </label>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center' }}>
            <button type="submit" className="btn btn-burgundy" disabled={creating || !newName.trim()}>
              <Plus size={15} />
              <span>{creating ? 'Creating…' : 'Create Workspace'}</span>
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
