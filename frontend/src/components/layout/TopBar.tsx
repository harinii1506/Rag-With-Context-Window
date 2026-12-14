import { Menu, SlidersHorizontal, Accessibility, Database } from 'lucide-react';
import { useFoundation, NavSection } from '../../context/FoundationContext';

const SECTION_TITLES: Record<NavSection, string> = {
  chat: 'Assistant Workspace',
  knowledge: 'Knowledge Base',
  workspaces: 'AI Workspaces',
  study: 'Study Mode',
  settings: 'Settings & Preferences',
};

export default function TopBar() {
  const {
    activeSection,
    setActiveSection,
    activeWorkspace,
    activeWorkspaceObj,
    setMobileSidebarOpen,
    prefersReducedMotion,
    health,
  } = useFoundation();

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="mobile-menu-trigger"
          onClick={() => setMobileSidebarOpen(true)}
          aria-label="Open navigation sidebar"
        >
          <Menu size={18} />
        </button>

        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontFamily: 'var(--font-heading)',
              fontWeight: 700,
              fontSize: '1rem',
              color: 'var(--color-wine)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {SECTION_TITLES[activeSection]}
          </div>
        </div>

        <span className="tag" style={{ display: 'inline-flex' }}>
          Workspace: {activeWorkspace}
        </span>
      </div>

      <div className="topbar-right">
        <span className="tag" title="Indexed documents in active workspace">
          <Database size={12} />
          <span>{activeWorkspaceObj?.indexed_document_count ?? 0} Docs</span>
        </span>
        {health && (
          <span className="tag" title="Active vector index engine">
            Index: {health.vector_backend.toUpperCase()}
          </span>
        )}
        {prefersReducedMotion && (
          <span className="tag tag-burgundy" title="Reduced motion accessibility active">
            <Accessibility size={13} />
            <span>Reduced Motion</span>
          </span>
        )}
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={() => setActiveSection('settings')}
          aria-label="Open settings"
        >
          <SlidersHorizontal size={14} />
          <span>Settings</span>
        </button>
      </div>
    </header>
  );
}
