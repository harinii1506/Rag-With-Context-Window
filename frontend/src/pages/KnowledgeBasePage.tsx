import { useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  FileText,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../api/client';
import { useFoundation } from '../context/FoundationContext';
import { CitationSource } from '../types/api';

const ALLOWED_EXTS = ['.pdf', '.docx', '.txt', '.md'];
const MAX_SIZE_BYTES = 25 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString();
}

export default function KnowledgeBasePage() {
  const {
    activeWorkspaceId,
    activeWorkspace,
    documents,
    refreshDocuments,
    refreshWorkspaces,
  } = useFoundation();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadErrors, setUploadErrors] = useState<{ filename: string; error: string }[]>([]);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busyDocId, setBusyDocId] = useState<string | null>(null);

  // Direct RAG retrieval inspector
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<CitationSource[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !activeWorkspaceId) return;
    const files = Array.from(fileList);
    const validFiles: File[] = [];
    const localErrors: { filename: string; error: string }[] = [];

    for (const file of files) {
      const lower = file.name.toLowerCase();
      const hasValidExt = ALLOWED_EXTS.some((ext) => lower.endsWith(ext));
      if (!hasValidExt) {
        localErrors.push({
          filename: file.name,
          error: 'Unsupported format. Allowed: PDF, DOCX, TXT, MD.',
        });
        continue;
      }
      if (file.size === 0) {
        localErrors.push({ filename: file.name, error: 'File is empty.' });
        continue;
      }
      if (file.size > MAX_SIZE_BYTES) {
        localErrors.push({
          filename: file.name,
          error: 'File exceeds the 25 MB limit.',
        });
        continue;
      }
      validFiles.push(file);
    }

    setUploadErrors(localErrors);
    setStatusMessage(null);

    if (validFiles.length === 0) return;

    setUploading(true);
    setProgress(5);
    try {
      const res = await api.uploadDocuments(activeWorkspaceId, validFiles, setProgress);
      await Promise.all([refreshDocuments(), refreshWorkspaces()]);
      const combinedErrors = [...localErrors, ...(res.errors || [])];
      setUploadErrors(combinedErrors);
      const indexedCount = res.documents.filter((d) => d.status === 'indexed').length;
      if (indexedCount > 0) {
        setStatusMessage(
          `Successfully indexed ${indexedCount} document(s) into "${activeWorkspace}".`
        );
      }
    } catch (err) {
      setUploadErrors([
        ...localErrors,
        {
          filename: validFiles.map((f) => f.name).join(', '),
          error: err instanceof Error ? err.message : 'Upload failed.',
        },
      ]);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleReindex = async (docId: string) => {
    setBusyDocId(docId);
    setStatusMessage(null);
    try {
      await api.reindexDocument(activeWorkspaceId, docId);
      await Promise.all([refreshDocuments(), refreshWorkspaces()]);
      setStatusMessage('Document re-indexed successfully.');
    } catch (err) {
      setUploadErrors([
        {
          filename: docId,
          error: err instanceof Error ? err.message : 'Re-index failed.',
        },
      ]);
    } finally {
      setBusyDocId(null);
    }
  };

  const handleDelete = async (docId: string) => {
    setBusyDocId(docId);
    try {
      await api.deleteDocument(activeWorkspaceId, docId);
      await Promise.all([refreshDocuments(), refreshWorkspaces()]);
    } finally {
      setBusyDocId(null);
    }
  };

  const handleClearAll = async () => {
    if (documents.length === 0) return;
    if (!window.confirm(`Clear all documents and vectors from "${activeWorkspace}"?`)) return;
    await api.clearDocuments(activeWorkspaceId);
    setSearchResults(null);
    await Promise.all([refreshDocuments(), refreshWorkspaces()]);
    setStatusMessage(`Cleared knowledge base for "${activeWorkspace}".`);
  };

  const handleTestRetrieval = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    setSearchError(null);
    try {
      const res = await api.ragSearch(activeWorkspaceId, searchQuery.trim(), 5);
      setSearchResults(res.results);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Retrieval search failed.');
    } finally {
      setSearching(false);
    }
  };

  const totalChunks = documents.reduce((acc, d) => acc + (d.chunk_count || 0), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.35rem' }}>
      <section style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '0.85rem' }}>
        <div>
          <span className="eyebrow">
            <BookOpen size={13} />
            <span>{activeWorkspace} • Persistent Vector Index</span>
          </span>
          <h1 style={{ fontSize: 'var(--text-2xl)', marginBottom: '0.25rem' }}>
            Knowledge Base Dashboard
          </h1>
          <p style={{ color: 'var(--color-ink-muted)', marginBottom: 0 }}>
            Upload PDF, DOCX, TXT, or MD files. CogniRAG extracts text, preserves PDF page numbers,
            splits into overlapping chunks, and indexes Gemini embeddings per workspace.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <span className="tag">{documents.length} Files</span>
          <span className="tag">{totalChunks} Chunks</span>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={handleClearAll}
            disabled={documents.length === 0 || uploading}
          >
            <Trash2 size={14} />
            <span>Clear Knowledge Base</span>
          </button>
        </div>
      </section>

      {/* Drag & Drop Upload Zone */}
      <div
        className={`dropzone ${dragging ? 'dragging' : ''}`}
        onClick={() => !uploading && fileInputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".pdf,.docx,.txt,.md"
          style={{ display: 'none' }}
          onChange={(e) => handleFiles(e.target.files)}
        />
        <Upload size={28} color="#810B38" style={{ marginBottom: '0.55rem' }} />
        <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, fontSize: '1.02rem', color: 'var(--color-wine)' }}>
          {uploading ? 'Uploading and generating Gemini embeddings…' : 'Drag & drop files here, or click to browse'}
        </div>
        <div style={{ fontSize: '0.84rem', color: 'var(--color-ink-muted)', marginTop: '0.25rem' }}>
          Supports multiple PDF, DOCX, TXT, and MD files (max 25 MB each) • Duplicate files blocked automatically
        </div>

        {uploading && (
          <div style={{ maxWidth: 420, margin: '1rem auto 0' }}>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${progress}%` }} />
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--color-wine)', marginTop: '0.3rem' }}>
              {progress < 95 ? `Uploading ${progress}%` : 'Chunking & generating Gemini embeddings…'}
            </div>
          </div>
        )}
      </div>

      {statusMessage && (
        <div className="editorial-card-beige" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <CheckCircle2 size={16} color="#810B38" />
          <span style={{ fontSize: '0.88rem', color: 'var(--color-wine)', fontWeight: 600 }}>
            {statusMessage}
          </span>
        </div>
      )}

      {uploadErrors.length > 0 && (
        <div className="editorial-card" style={{ borderColor: 'var(--color-burgundy)' }}>
          <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, color: 'var(--color-burgundy)', marginBottom: '0.4rem' }}>
            Upload / Processing Notices
          </div>
          <ul style={{ margin: 0, paddingLeft: '1.2rem', fontSize: '0.86rem' }}>
            {uploadErrors.map((err, i) => (
              <li key={i}>
                <strong>{err.filename}:</strong> {err.error}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Document List */}
      <section className="editorial-card">
        <h2 style={{ fontSize: 'var(--text-lg)', marginBottom: '0.85rem' }}>
          Workspace Documents ({documents.length})
        </h2>

        {documents.length === 0 ? (
          <p style={{ color: 'var(--color-ink-muted)', marginBottom: 0 }}>
            No documents uploaded in &ldquo;{activeWorkspace}&rdquo; yet.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {documents.map((doc) => {
              const isBusy = busyDocId === doc.id;
              return (
                <div
                  key={doc.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '0.75rem',
                    padding: '0.8rem 0.95rem',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-border)',
                    backgroundColor: 'var(--color-cream)',
                  }}
                >
                  <div style={{ minWidth: 220, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <FileText size={16} color="#810B38" />
                      <strong style={{ color: 'var(--color-wine)', fontFamily: 'var(--font-heading)' }}>
                        {doc.filename}
                      </strong>
                      <span
                        className={`tag ${doc.status === 'indexed' ? '' : 'tag-burgundy'}`}
                        style={{ textTransform: 'uppercase', fontSize: '0.68rem' }}
                      >
                        {doc.status}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--color-ink-muted)', marginTop: '0.25rem' }}>
                      {formatBytes(doc.file_size)} &bull; {doc.chunk_count} chunks
                      {doc.page_count > 0 ? ` • ${doc.page_count} pages` : ''} &bull; Uploaded{' '}
                      {formatDate(doc.created_at)}
                    </div>
                    {doc.error_message && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', color: 'var(--color-burgundy)', fontSize: '0.8rem', marginTop: '0.3rem' }}>
                        <AlertCircle size={14} />
                        <span>{doc.error_message}</span>
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: '0.45rem' }}>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => handleReindex(doc.id)}
                      disabled={isBusy}
                    >
                      <RefreshCw size={13} />
                      <span>{isBusy ? 'Working…' : 'Re-index'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => handleDelete(doc.id)}
                      disabled={isBusy}
                      aria-label={`Delete ${doc.filename}`}
                    >
                      <Trash2 size={13} />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Retrieval Inspector */}
      <section className="editorial-card">
        <h2 style={{ fontSize: 'var(--text-lg)', marginBottom: '0.35rem' }}>
          RAG Retrieval Inspector
        </h2>
        <p style={{ fontSize: '0.84rem', color: 'var(--color-ink-muted)', marginBottom: '0.85rem' }}>
          Test vector retrieval directly against &ldquo;{activeWorkspace}&rdquo; chunks and verify page/section citations.
        </p>

        <form onSubmit={handleTestRetrieval} style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="input-field"
            style={{ flex: 1, minWidth: 220 }}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Enter a test query to inspect matching chunks…"
          />
          <button type="submit" className="btn btn-burgundy" disabled={searching || !searchQuery.trim()}>
            <Search size={15} />
            <span>{searching ? 'Searching…' : 'Search Index'}</span>
          </button>
        </form>

        {searchError && (
          <div className="alert-banner" style={{ marginTop: '0.75rem' }}>
            <span>{searchError}</span>
          </div>
        )}

        {searchResults !== null && (
          <div style={{ marginTop: '0.9rem' }}>
            {searchResults.length === 0 ? (
              <div style={{ fontSize: '0.86rem', color: 'var(--color-ink-muted)' }}>
                No matching chunks exceeded the relevance threshold in &ldquo;{activeWorkspace}&rdquo;.
              </div>
            ) : (
              searchResults.map((hit, idx) => (
                <div key={`${hit.chunk_id}-${idx}`} className="citation-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem', marginBottom: '0.25rem' }}>
                    <strong style={{ color: 'var(--color-wine)' }}>
                      {hit.filename} &bull;{' '}
                      {hit.page_number !== null ? `Page ${hit.page_number}` : hit.section_label || 'Section'}
                    </strong>
                    <span className="tag" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem' }}>
                      Score {(hit.score * 100).toFixed(1)}%
                    </span>
                  </div>
                  <div>{hit.snippet}</div>
                </div>
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
}
