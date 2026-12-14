import { FoundationProvider, useFoundation } from './context/FoundationContext';
import AppShell from './layouts/AppShell';
import ChatPage from './pages/ChatPage';
import KnowledgeBasePage from './pages/KnowledgeBasePage';
import SettingsPage from './pages/SettingsPage';
import StudyModePage from './pages/StudyModePage';
import WorkspacesPage from './pages/WorkspacesPage';

function MainWorkspaceContent() {
  const { activeSection, loadingInitial, bootstrapError } = useFoundation();

  if (loadingInitial) {
    return (
      <div className="editorial-card" style={{ marginTop: '2rem', textAlign: 'center' }}>
        <h2 style={{ fontSize: 'var(--text-lg)' }}>Connecting to CogniRAG…</h2>
        <p style={{ color: 'var(--color-ink-muted)', marginBottom: 0 }}>
          Loading workspaces, persistent knowledge index, and conversation history.
        </p>
      </div>
    );
  }

  return (
    <>
      {bootstrapError && (
        <div className="alert-banner" role="alert" style={{ marginBottom: '1rem' }}>
          <span>
            Backend connection issue: {bootstrapError}. Ensure the FastAPI server is running on port
            8000.
          </span>
          <button
            type="button"
            className="btn btn-burgundy btn-sm"
            onClick={() => window.location.reload()}
          >
            Retry
          </button>
        </div>
      )}

      {activeSection === 'chat' && <ChatPage />}
      {activeSection === 'knowledge' && <KnowledgeBasePage />}
      {activeSection === 'workspaces' && <WorkspacesPage />}
      {activeSection === 'study' && <StudyModePage />}
      {activeSection === 'settings' && <SettingsPage />}
    </>
  );
}

export default function App() {
  return (
    <FoundationProvider>
      <AppShell>
        <MainWorkspaceContent />
      </AppShell>
    </FoundationProvider>
  );
}
