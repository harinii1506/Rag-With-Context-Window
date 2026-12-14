import { useMemo, useState } from 'react';
import {
  Plus,
  Search,
  MessageSquare,
  BookOpen,
  Layers,
  GraduationCap,
  Settings,
  X,
  Pencil,
  Trash2,
  Check,
} from 'lucide-react';
import BrandMark from '../common/BrandMark';
import { api } from '../../api/client';
import { NavSection, useFoundation } from '../../context/FoundationContext';
import { Conversation } from '../../types/api';

const NAV_ITEMS: { id: NavSection; label: string; icon: typeof MessageSquare }[] = [
  { id: 'chat', label: 'Assistant Chat', icon: MessageSquare },
  { id: 'knowledge', label: 'Knowledge Base', icon: BookOpen },
  { id: 'workspaces', label: 'AI Workspaces', icon: Layers },
  { id: 'study', label: 'Study Mode', icon: GraduationCap },
  { id: 'settings', label: 'Settings', icon: Settings },
];

type HistoryBucket = 'Today' | 'Yesterday' | 'Previous 7 Days' | 'Older';

function bucketForIso(iso: string): HistoryBucket {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Older';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfItem = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
  const diffDays = Math.round(
    (startOfToday.getTime() - startOfItem.getTime()) / (1000 * 60 * 60 * 24)
  );
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays <= 7) return 'Previous 7 Days';
  return 'Older';
}

export default function Sidebar() {
  const {
    activeSection,
    setActiveSection,
    workspaces,
    activeWorkspaceId,
    activeWorkspace,
    switchWorkspace,
    mobileSidebarOpen,
    setMobileSidebarOpen,
    conversations,
    conversationSearch,
    setConversationSearch,
    activeConversationId,
    selectConversation,
    startNewChat,
    refreshConversations,
    refreshWorkspaces,
    health,
  } = useFoundation();

  const [editingConvId, setEditingConvId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState<string>('');

  const grouped = useMemo(() => {
    const groups: Record<HistoryBucket, Conversation[]> = {
      Today: [],
      Yesterday: [],
      'Previous 7 Days': [],
      Older: [],
    };
    for (const conv of conversations) {
      groups[bucketForIso(conv.updated_at)].push(conv);
    }
    return groups;
  }, [conversations]);

  const handleSelectNav = (id: NavSection) => {
    setActiveSection(id);
    setMobileSidebarOpen(false);
  };

  const handleNewChat = () => {
    startNewChat();
    setActiveSection('chat');
    setMobileSidebarOpen(false);
  };

  const handleSelectConversation = async (convId: string) => {
    await selectConversation(convId);
    setActiveSection('chat');
    setMobileSidebarOpen(false);
  };

  const beginRename = (conv: Conversation) => {
    setEditingConvId(conv.id);
    setEditingTitle(conv.title);
  };

  const submitRename = async (convId: string) => {
    const trimmed = editingTitle.trim();
    if (!trimmed) {
      setEditingConvId(null);
      return;
    }
    await api.updateConversation(convId, { title: trimmed });
    setEditingConvId(null);
    await refreshConversations();
  };

  const handleDeleteConversation = async (convId: string) => {
    await api.deleteConversation(convId);
    if (activeConversationId === convId) {
      startNewChat();
    }
    await Promise.all([refreshConversations(), refreshWorkspaces()]);
  };

  return (
    <>
      <div
        className={`sidebar-backdrop ${mobileSidebarOpen ? 'open' : ''}`}
        onClick={() => setMobileSidebarOpen(false)}
        aria-hidden="true"
      />

      <aside
        className={`sidebar ${mobileSidebarOpen ? 'open' : ''}`}
        aria-label="Primary Sidebar Navigation"
      >
        <div className="sidebar-header">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div className="brand-lockup">
              <BrandMark size={34} />
              <div>
                <div className="brand-title">ELORA</div>
                <div className="brand-tagline">AI Assistant with Your Knowledge</div>
              </div>
            </div>

            <button
              type="button"
              className="mobile-menu-trigger"
              onClick={() => setMobileSidebarOpen(false)}
              aria-label="Close sidebar"
              style={{
                background: 'transparent',
                borderColor: 'var(--color-border-strong)',
                color: 'var(--color-ink)',
              }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="sidebar-actions">
          <div>
            <label
              htmlFor="sidebar-workspace-select"
              style={{
                display: 'block',
                fontSize: '0.68rem',
                textTransform: 'uppercase',
                letterSpacing: '0.08em',
                color: 'var(--color-beige)',
                marginBottom: '0.25rem',
                fontWeight: 700,
              }}
            >
              Active Workspace
            </label>
            <select
              id="sidebar-workspace-select"
              value={activeWorkspaceId}
              onChange={(e) => switchWorkspace(e.target.value)}
              style={{
                width: '100%',
                padding: '0.46rem 0.65rem',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--color-sidebar-border)',
                backgroundColor: 'var(--color-dominant)',
                color: 'var(--color-ink)',
                fontSize: '0.84rem',
                fontWeight: 600,
              }}
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name} ({ws.indexed_document_count} docs)
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            className="btn btn-cream"
            style={{ width: '100%', justifyContent: 'flex-start' }}
            onClick={handleNewChat}
          >
            <Plus size={16} />
            <span>New Chat</span>
          </button>

          <div className="sidebar-search">
            <Search size={14} className="sidebar-search-icon" />
            <input
              type="search"
              value={conversationSearch}
              onChange={(e) => setConversationSearch(e.target.value)}
              placeholder="Search conversations…"
              aria-label="Search conversations"
            />
          </div>
        </div>

        <div className="sidebar-scroll">
          <div className="sidebar-section-label">Workspace Navigation</div>
          <nav aria-label="Workspace Sections" style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectNav(item.id)}
                  className={`nav-item ${isActive ? 'active' : ''}`}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <Icon size={16} strokeWidth={1.9} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="sidebar-section-label" style={{ marginTop: '0.75rem' }}>
            Chat History {conversations.length > 0 ? `(${conversations.length})` : ''}
          </div>

          {conversations.length === 0 ? (
            <div className="history-empty">
              {conversationSearch.trim()
                ? 'No matching conversations found.'
                : 'No saved conversations in this workspace yet.'}
            </div>
          ) : (
            (['Today', 'Yesterday', 'Previous 7 Days', 'Older'] as HistoryBucket[]).map(
              (bucket) => {
                const items = grouped[bucket];
                if (items.length === 0) return null;
                return (
                  <div key={bucket} className="history-group">
                    <div className="history-group-title">{bucket}</div>
                    {items.map((conv) => {
                      const isCurrent = conv.id === activeConversationId;
                      const isEditing = editingConvId === conv.id;
                      return (
                        <div
                          key={conv.id}
                          className={`history-row ${isCurrent ? 'active' : ''}`}
                        >
                          {isEditing ? (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', width: '100%' }}>
                              <input
                                type="text"
                                value={editingTitle}
                                onChange={(e) => setEditingTitle(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') submitRename(conv.id);
                                  if (e.key === 'Escape') setEditingConvId(null);
                                }}
                                autoFocus
                                aria-label="Rename conversation"
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  padding: '0.22rem 0.4rem',
                                  borderRadius: '4px',
                                  border: '1px solid var(--color-accent)',
                                  backgroundColor: 'var(--color-dominant)',
                                  color: 'var(--color-ink)',
                                  fontSize: '0.8rem',
                                }}
                              />
                              <button
                                type="button"
                                className="btn-icon"
                                onClick={() => submitRename(conv.id)}
                                aria-label="Save conversation name"
                              >
                                <Check size={13} />
                              </button>
                              <button
                                type="button"
                                className="btn-icon"
                                onClick={() => setEditingConvId(null)}
                                aria-label="Cancel rename"
                              >
                                <X size={13} />
                              </button>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="history-select-btn"
                                onClick={() => handleSelectConversation(conv.id)}
                                title={conv.title}
                              >
                                {conv.title}
                              </button>
                              <div className="history-row-actions">
                                <button
                                  type="button"
                                  className="btn-icon"
                                  onClick={() => beginRename(conv)}
                                  aria-label={`Rename ${conv.title}`}
                                  title="Rename conversation"
                                >
                                  <Pencil size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="btn-icon"
                                  onClick={() => handleDeleteConversation(conv.id)}
                                  aria-label={`Delete ${conv.title}`}
                                  title="Delete conversation"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              }
            )
          )}
        </div>

        <div className="sidebar-footer">
          <div className="profile-chip">
            <div className="profile-avatar" aria-hidden="true">
              {activeWorkspace.slice(0, 1).toUpperCase()}
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontFamily: 'var(--font-heading)',
                  fontSize: '0.82rem',
                  fontWeight: 700,
                  color: 'var(--color-cream)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {activeWorkspace}
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--color-beige)' }}>
                {health?.api_key_configured ? 'Gemini Connected' : 'API Check Needed'}
              </div>
            </div>
          </div>

          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: '0.68rem',
              color: 'var(--color-beige)',
              border: '1px solid var(--color-border-strong)',
              padding: '0.18rem 0.45rem',
              borderRadius: '4px',
            }}
          >
            {(health?.vector_backend || 'rag').toUpperCase()}
          </span>
        </div>
      </aside>
    </>
  );
}
