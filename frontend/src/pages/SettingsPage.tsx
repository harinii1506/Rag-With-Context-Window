import { useState } from 'react';
import { Accessibility, Check, Cpu, Settings, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import { useFoundation } from '../context/FoundationContext';
import { FontScale, ResponseStyle, ThemePreference } from '../types/api';

export default function SettingsPage() {
  const {
    settings,
    supportedModels,
    updateAppSettings,
    fontScale,
    setFontScale,
    reducedMotionOverride,
    setReducedMotionOverride,
    systemReducedMotion,
    enable3DBackground,
    setEnable3DBackground,
    deviceProfile,
    activeWorkspaceId,
    activeWorkspace,
    conversations,
    refreshConversations,
    refreshWorkspaces,
    startNewChat,
  } = useFoundation();

  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const persistUpdate = async (
    updates: Parameters<typeof updateAppSettings>[0],
    label: string
  ) => {
    await updateAppSettings(updates);
    setSavedNotice(`${label} saved.`);
    window.setTimeout(() => setSavedNotice(null), 1800);
  };

  const handleClearChats = async () => {
    if (conversations.length === 0) return;
    if (!window.confirm(`Delete all ${conversations.length} conversations in "${activeWorkspace}"?`)) {
      return;
    }
    await api.clearConversations(activeWorkspaceId);
    startNewChat();
    await Promise.all([refreshConversations(), refreshWorkspaces()]);
    setSavedNotice(`Cleared conversation history in "${activeWorkspace}".`);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.35rem' }}>
      <section style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div>
          <span className="eyebrow">
            <Settings size={13} />
            <span>Persisted in SQLite</span>
          </span>
          <h1 style={{ fontSize: 'var(--text-2xl)', marginBottom: '0.25rem' }}>
            Application Settings
          </h1>
          <p style={{ color: 'var(--color-ink-muted)', marginBottom: 0 }}>
            Configure default Gemini model, RAG retrieval parameters, typography, theme, and
            accessibility preferences.
          </p>
        </div>

        {savedNotice && <span className="tag tag-burgundy">{savedNotice}</span>}
      </section>

      <div className="grid grid-2">
        {/* Model & Response Preferences */}
        <section className="editorial-card">
          <h2 style={{ fontSize: 'var(--text-lg)', marginBottom: '0.85rem' }}>
            Gemini &amp; Response Preferences
          </h2>

          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 600, marginBottom: '0.35rem' }}>
              Default Gemini Model
            </label>
            <select
              className="input-field"
              value={settings.default_model}
              onChange={(e) =>
                persistUpdate({ default_model: e.target.value }, 'Default model')
              }
            >
              {supportedModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div style={{ fontSize: '0.84rem', fontWeight: 600, marginBottom: '0.4rem' }}>
              Response Style
            </div>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              {(['concise', 'balanced', 'detailed'] as ResponseStyle[]).map((style) => (
                <button
                  key={style}
                  type="button"
                  className={`btn btn-sm ${settings.response_style === style ? 'btn-burgundy' : 'btn-outline'}`}
                  onClick={() => persistUpdate({ response_style: style }, 'Response style')}
                  style={{ textTransform: 'capitalize' }}
                >
                  {settings.response_style === style && <Check size={13} />}
                  <span>{style}</span>
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* RAG Defaults */}
        <section className="editorial-card">
          <h2 style={{ fontSize: 'var(--text-lg)', marginBottom: '0.85rem' }}>
            RAG Retrieval &amp; Chunking
          </h2>

          <div style={{ marginBottom: '0.9rem' }}>
            <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 600, marginBottom: '0.3rem' }}>
              Default Top-K Chunks ({settings.rag_top_k})
            </label>
            <input
              type="range"
              min={1}
              max={15}
              value={settings.rag_top_k}
              onChange={(e) =>
                persistUpdate({ rag_top_k: Number(e.target.value) }, 'RAG Top-K')
              }
              style={{ width: '100%' }}
            />
          </div>

          <div className="grid grid-2">
            <div>
              <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 600, marginBottom: '0.3rem' }}>
                Chunk Size (chars)
              </label>
              <input
                type="number"
                min={250}
                max={3000}
                step={50}
                className="input-field"
                value={settings.chunk_size}
                onChange={(e) =>
                  persistUpdate({ chunk_size: Number(e.target.value) }, 'Chunk size')
                }
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 600, marginBottom: '0.3rem' }}>
                Chunk Overlap (chars)
              </label>
              <input
                type="number"
                min={0}
                max={800}
                step={25}
                className="input-field"
                value={settings.chunk_overlap}
                onChange={(e) =>
                  persistUpdate({ chunk_overlap: Number(e.target.value) }, 'Chunk overlap')
                }
              />
            </div>
          </div>
        </section>

        {/* Appearance & Accessibility */}
        <section className="editorial-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
            <Accessibility size={18} color="#1E2A2B" />
            <h2 style={{ margin: 0, fontSize: 'var(--text-lg)' }}>Typography, Theme &amp; Motion</h2>
          </div>

          <div style={{ marginBottom: '0.9rem' }}>
            <div style={{ fontSize: '0.84rem', fontWeight: 600, marginBottom: '0.35rem' }}>
              Font Size Scale
            </div>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              {(['compact', 'standard', 'comfortable'] as FontScale[]).map((scale) => (
                <button
                  key={scale}
                  type="button"
                  className={`btn btn-sm ${fontScale === scale ? 'btn-burgundy' : 'btn-outline'}`}
                  onClick={() => setFontScale(scale)}
                  style={{ textTransform: 'capitalize' }}
                >
                  {fontScale === scale && <Check size={13} />}
                  <span>{scale}</span>
                </button>
              ))}
            </div>
          </div>

          <div style={{ marginBottom: '0.9rem' }}>
            <div style={{ fontSize: '0.84rem', fontWeight: 600, marginBottom: '0.35rem' }}>
              Editorial Surface Theme
            </div>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              {(
                [
                  { id: 'warm-cream', label: 'Light Aqua (#CCFBFA)' },
                  { id: 'soft-parchment', label: 'Soft Aqua (#B1E5E6)' },
                ] as { id: ThemePreference; label: string }[]
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`btn btn-sm ${settings.theme === t.id ? 'btn-burgundy' : 'btn-outline'}`}
                  onClick={() => persistUpdate({ theme: t.id }, 'Theme')}
                >
                  {settings.theme === t.id && <Check size={13} />}
                  <span>{t.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div style={{ marginBottom: '0.9rem' }}>
            <div style={{ fontSize: '0.84rem', fontWeight: 600, marginBottom: '0.35rem' }}>
              Reduced Motion (OS setting: {systemReducedMotion ? 'On' : 'Off'})
            </div>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`btn btn-sm ${reducedMotionOverride === null ? 'btn-burgundy' : 'btn-outline'}`}
                onClick={() => setReducedMotionOverride(null)}
              >
                System Auto
              </button>
              <button
                type="button"
                className={`btn btn-sm ${reducedMotionOverride === true ? 'btn-burgundy' : 'btn-outline'}`}
                onClick={() => setReducedMotionOverride(true)}
              >
                Force Reduced
              </button>
              <button
                type="button"
                className={`btn btn-sm ${reducedMotionOverride === false ? 'btn-burgundy' : 'btn-outline'}`}
                onClick={() => setReducedMotionOverride(false)}
              >
                Allow Motion
              </button>
            </div>
          </div>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.88rem', fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={enable3DBackground}
              onChange={(e) => setEnable3DBackground(e.target.checked)}
            />
            <span>Enable 3D Burgundy &amp; Beige Ribbon Background</span>
          </label>
        </section>

        {/* Device Profile & Chat History Management */}
        <section className="editorial-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
            <Cpu size={18} color="#1E2A2B" />
            <h2 style={{ margin: 0, fontSize: 'var(--text-lg)' }}>
              Device Profile &amp; Chat History
            </h2>
          </div>

          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 1rem', display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: '0.86rem' }}>
            <li>
              <strong>3D Tier:</strong>{' '}
              <span className="tag tag-burgundy">{deviceProfile.tier.toUpperCase()}</span>
            </li>
            <li>
              <strong>WebGL:</strong>{' '}
              {deviceProfile.webglSupported ? 'Supported' : 'Static SVG Fallback'}
            </li>
            <li>
              <strong>Ribbon Segments:</strong> <code>{deviceProfile.ribbonTubularSegments}</code>
            </li>
          </ul>

          <hr className="editorial-divider" style={{ margin: '1rem 0' }} />

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
            <div>
              <strong style={{ color: 'var(--color-wine)' }}>Workspace Chat History</strong>
              <div style={{ fontSize: '0.82rem', color: 'var(--color-ink-muted)' }}>
                {conversations.length} saved conversation(s) in &ldquo;{activeWorkspace}&rdquo;.
              </div>
            </div>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={handleClearChats}
              disabled={conversations.length === 0}
            >
              <Trash2 size={14} />
              <span>Clear Workspace Chats</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
