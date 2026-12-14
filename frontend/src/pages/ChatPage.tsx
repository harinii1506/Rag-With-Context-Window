import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileDown,
  FileText,
  GraduationCap,
  Layers,
  Mic,
  MicOff,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import MarkdownMessage from '../components/chat/MarkdownMessage';
import { useFoundation } from '../context/FoundationContext';
import { AnswerMode, ChatMessage, CitationSource } from '../types/api';

const LS_MODE_KEY = 'cognirag_answer_mode';

const MODE_OPTIONS: {
  id: AnswerMode;
  label: string;
  description: string;
}[] = [
  {
    id: 'general',
    label: 'General AI',
    description: 'Normal Gemini conversation without searching workspace documents.',
  },
  {
    id: 'document_rag',
    label: 'Document RAG',
    description: 'Strict answers & citations exclusively from uploaded workspace documents.',
  },
  {
    id: 'hybrid',
    label: 'Hybrid AI',
    description: 'Searches workspace documents first and supplements with Gemini knowledge.',
  },
];

function loadSavedMode(): AnswerMode {
  if (typeof window === 'undefined') return 'hybrid';
  const raw = localStorage.getItem(LS_MODE_KEY);
  if (raw === 'general' || raw === 'document_rag' || raw === 'hybrid') return raw;
  return 'hybrid';
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionConstructor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function CitationsDrawer({ sources }: { sources: CitationSource[] }) {
  const [open, setOpen] = useState(false);
  if (!sources || sources.length === 0) return null;

  return (
    <div className="citations-panel">
      <button
        type="button"
        className="btn btn-outline btn-sm"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <FileText size={13} />
        <span>
          {sources.length} Source Reference{sources.length === 1 ? '' : 's'}
        </span>
        {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>

      {open && (
        <div style={{ marginTop: '0.45rem' }}>
          {sources.map((src, idx) => {
            const loc =
              src.page_number !== null && src.page_number !== undefined
                ? `Page ${src.page_number}`
                : src.section_label || 'Section';
            return (
              <div key={`${src.chunk_id}-${idx}`} className="citation-card">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                    flexWrap: 'wrap',
                    marginBottom: '0.3rem',
                  }}
                >
                  <strong style={{ color: 'var(--color-wine)', fontFamily: 'var(--font-heading)' }}>
                    [{idx + 1}] {src.filename} &bull; {loc}
                  </strong>
                  <span className="tag" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.7rem' }}>
                    Relevance {(src.score * 100).toFixed(0)}%
                  </span>
                </div>
                <div style={{ color: 'var(--color-ink)', lineHeight: 1.5 }}>{src.snippet}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function ChatPage() {
  const {
    activeWorkspaceId,
    activeWorkspace,
    activeWorkspaceObj,
    documents,
    settings,
    supportedModels,
    activeConversationId,
    activeConversation,
    setActiveConversation,
    messages,
    setMessages,
    selectConversation,
    startNewChat,
    refreshConversations,
    refreshDocuments,
    refreshWorkspaces,
    setActiveSection,
  } = useFoundation();

  const [input, setInput] = useState('');
  const [answerMode, setAnswerMode] = useState<AnswerMode>(loadSavedMode);
  const [selectedModel, setSelectedModel] = useState<string>(settings.default_model);
  const [isStreaming, setIsStreaming] = useState<boolean>(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Edit user message state
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState<string>('');

  // Attachment upload inside chat
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Voice input
  const SpeechCtor = getSpeechRecognitionConstructor();
  const [isListening, setIsListening] = useState<boolean>(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const streamingMsgIdRef = useRef<string | null>(null);
  const streamingTextRef = useRef<string>('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  // Sync local toggles when conversation or workspace changes
  useEffect(() => {
    if (activeConversation) {
      setAnswerMode(
        activeConversation.mode ||
          (activeConversation.rag_enabled ? 'hybrid' : 'general')
      );
      setSelectedModel(activeConversation.model);
    } else {
      setAnswerMode(loadSavedMode());
      setSelectedModel(settings.default_model);
    }
  }, [activeConversation, activeWorkspaceObj, settings.default_model]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, isStreaming]);

  const indexedDocsCount = documents.filter((d) => d.status === 'indexed').length;

  const handleSelectMode = async (nextMode: AnswerMode) => {
    setAnswerMode(nextMode);
    localStorage.setItem(LS_MODE_KEY, nextMode);
    if (activeConversationId) {
      try {
        const res = await api.updateConversation(activeConversationId, {
          mode: nextMode,
        });
        setActiveConversation(res.conversation);
      } catch {
        // applied immediately on next turn
      }
    }
  };

  const handleModelChange = async (nextModel: string) => {
    setSelectedModel(nextModel);
    if (activeConversationId) {
      try {
        const res = await api.updateConversation(activeConversationId, {
          model: nextModel,
        });
        setActiveConversation(res.conversation);
      } catch {
        // applied on next send
      }
    }
  };

  const runStream = async (
    executor: (signal: AbortSignal, onEvent: (ev: any) => void) => Promise<void>,
    convIdForStop: string
  ) => {
    setChatError(null);
    setIsStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;
    streamingMsgIdRef.current = null;
    streamingTextRef.current = '';

    try {
      await executor(controller.signal, (ev) => {
        if (ev.type === 'start') {
          setActiveConversation(ev.conversation);
          streamingMsgIdRef.current = ev.assistant_message_id;
          streamingTextRef.current = '';

          const placeholderAssistant: ChatMessage = {
            id: ev.assistant_message_id,
            conversation_id: ev.conversation.id,
            role: 'assistant',
            content: '',
            sources: ev.sources || [],
            interaction_id: null,
            status: 'streaming',
            error_message: null,
            created_at: new Date().toISOString(),
          };

          setMessages((prev) => {
            const withoutTemp = prev.filter((m) => !m.id.startsWith('temp-'));
            const hasUser = withoutTemp.some((m) => m.id === ev.user_message.id);
            const updatedBase = hasUser
              ? withoutTemp.map((m) => (m.id === ev.user_message.id ? ev.user_message : m))
              : [...withoutTemp, ev.user_message];
            return [...updatedBase, placeholderAssistant];
          });
        } else if (ev.type === 'delta') {
          streamingTextRef.current += ev.delta;
          const aid = streamingMsgIdRef.current;
          if (aid) {
            const nextText = streamingTextRef.current;
            setMessages((prev) =>
              prev.map((m) => (m.id === aid ? { ...m, content: nextText } : m))
            );
          }
        } else if (ev.type === 'done') {
          setActiveConversation(ev.conversation);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === ev.assistant_message.id ? ev.assistant_message : m
            )
          );
        } else if (ev.type === 'error') {
          setChatError(ev.error);
          const aid = ev.assistant_message_id || streamingMsgIdRef.current;
          if (aid) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === aid
                  ? { ...m, status: 'error', error_message: ev.error }
                  : m
              )
            );
          }
        }
      });

      await Promise.all([refreshConversations(), refreshWorkspaces()]);
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        const aid = streamingMsgIdRef.current;
        if (aid) {
          try {
            const stopped = await api.stopMessage(
              convIdForStop,
              aid,
              streamingTextRef.current
            );
            setMessages((prev) =>
              prev.map((m) => (m.id === aid ? stopped.message : m))
            );
          } catch {
            setMessages((prev) =>
              prev.map((m) => (m.id === aid ? { ...m, status: 'stopped' } : m))
            );
          }
        }
      } else {
        const msg =
          err instanceof ApiError || err instanceof Error
            ? err.message
            : 'Failed to communicate with Gemini.';
        setChatError(msg);
      }
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
      streamingMsgIdRef.current = null;
    }
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || isStreaming || !activeWorkspaceId) return;

    setChatError(null);
    if (!overrideText) setInput('');

    let convId = activeConversationId;
    try {
      if (!convId) {
        const created = await api.createConversation(activeWorkspaceId, {
          model: selectedModel,
          mode: answerMode,
        });
        convId = created.conversation.id;
        setActiveConversation(created.conversation);
        await selectConversation(convId);
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to create conversation.');
      return;
    }

    const tempUserMsg: ChatMessage = {
      id: `temp-user-${Date.now()}`,
      conversation_id: convId,
      role: 'user',
      content: text,
      sources: [],
      interaction_id: null,
      status: 'completed',
      error_message: null,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, tempUserMsg]);

    await runStream(
      (signal, onEvent) =>
        api.streamMessage(
          convId!,
          { content: text, mode: answerMode, model: selectedModel },
          signal,
          onEvent
        ),
      convId
    );
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleRegenerate = async () => {
    if (!activeConversationId || isStreaming) return;
    const lastUserIdx = [...messages]
      .reverse()
      .findIndex((m) => m.role === 'user');
    if (lastUserIdx === -1) return;
    const cutIdx = messages.length - 1 - lastUserIdx;
    setMessages(messages.slice(0, cutIdx + 1));

    await runStream(
      (signal, onEvent) =>
        api.streamRegenerate(
          activeConversationId,
          { mode: answerMode, model: selectedModel },
          signal,
          onEvent
        ),
      activeConversationId
    );
  };

  const handleSaveEdit = async (msgId: string) => {
    const trimmed = editingText.trim();
    if (!trimmed || !activeConversationId || isStreaming) return;
    const idx = messages.findIndex((m) => m.id === msgId);
    if (idx === -1) return;

    setEditingMsgId(null);
    setMessages(
      messages.slice(0, idx + 1).map((m) => (m.id === msgId ? { ...m, content: trimmed } : m))
    );

    await runStream(
      (signal, onEvent) =>
        api.streamEditMessage(
          activeConversationId,
          msgId,
          { content: trimmed, mode: answerMode, model: selectedModel },
          signal,
          onEvent
        ),
      activeConversationId
    );
  };

  const handleCopyMessage = (msg: ChatMessage) => {
    navigator.clipboard.writeText(msg.content).then(() => {
      setCopiedId(msg.id);
      window.setTimeout(() => setCopiedId(null), 1600);
    });
  };

  const handleAttachUpload = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeWorkspaceId) return;
    const list = Array.from(files);
    setUploadNotice(null);
    setUploadProgress(5);
    try {
      const res = await api.uploadDocuments(activeWorkspaceId, list, setUploadProgress);
      await Promise.all([refreshDocuments(), refreshWorkspaces()]);
      const indexedCount = res.documents.filter((d) => d.status === 'indexed').length;
      if (res.errors.length > 0) {
        setUploadNotice(
          `Indexed ${indexedCount} file(s). Issue: ${res.errors[0].filename} — ${res.errors[0].error}`
        );
      } else {
        const targetMode: AnswerMode = answerMode === 'general' ? 'hybrid' : answerMode;
        if (answerMode === 'general') {
          await handleSelectMode('hybrid');
        }
        setUploadNotice(
          `Indexed ${indexedCount} document(s) into "${activeWorkspace}". Active mode: ${
            targetMode === 'document_rag' ? 'Document RAG' : 'Hybrid AI'
          }.`
        );
      }
    } catch (err) {
      setUploadNotice(err instanceof Error ? err.message : 'Document upload failed.');
    } finally {
      window.setTimeout(() => setUploadProgress(null), 900);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const toggleVoiceInput = () => {
    if (!SpeechCtor) return;
    setVoiceError(null);

    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    try {
      const rec = new SpeechCtor();
      rec.continuous = false;
      rec.interimResults = false;
      rec.lang = 'en-US';
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript || '';
        if (transcript) {
          setInput((prev) => (prev ? `${prev.trim()} ${transcript}` : transcript));
        }
      };
      rec.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          setVoiceError('Microphone permission was denied. Enable mic access in your browser.');
        } else if (ev.error === 'no-speech') {
          setVoiceError('No speech detected. Try speaking closer to the microphone.');
        } else {
          setVoiceError(`Voice recognition error: ${ev.error}`);
        }
        setIsListening(false);
      };
      rec.onend = () => setIsListening(false);
      recognitionRef.current = rec;
      rec.start();
      setIsListening(true);
    } catch (err) {
      setVoiceError(
        err instanceof Error ? err.message : 'Unable to start voice recognition.'
      );
      setIsListening(false);
    }
  };

  const handleExportPdf = () => {
    if (!activeConversationId) return;
    window.open(api.exportConversationPdfUrl(activeConversationId), '_blank', 'noopener');
  };

  const lastMessage = messages[messages.length - 1];

  return (
    <div className="chat-container">
      {/* Toolbar */}
      <div className="chat-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
          <span className="tag tag-burgundy" style={{ fontSize: '0.75rem' }}>
            Mode: {MODE_OPTIONS.find((m) => m.id === answerMode)?.label}
          </span>

          <span className="tag" style={{ fontSize: '0.74rem' }}>
            {indexedDocsCount} Indexed Doc{indexedDocsCount === 1 ? '' : 's'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <select
            aria-label="Select Gemini model"
            value={selectedModel}
            onChange={(e) => handleModelChange(e.target.value)}
            className="input-field"
            style={{ width: 'auto', padding: '0.35rem 0.6rem', fontSize: '0.8rem' }}
          >
            {supportedModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={handleExportPdf}
            disabled={!activeConversationId || messages.length === 0}
            title="Export this conversation with citations as a CogniRAG PDF"
          >
            <FileDown size={14} />
            <span>Export PDF</span>
          </button>

          <button
            type="button"
            className="btn btn-cream btn-sm"
            onClick={startNewChat}
            disabled={isStreaming}
          >
            <Plus size={14} />
            <span>New Chat</span>
          </button>
        </div>
      </div>

      {chatError && (
        <div className="alert-banner" role="alert">
          <span>{chatError}</span>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            {messages.some((m) => m.role === 'user') && (
              <button
                type="button"
                className="btn btn-burgundy btn-sm"
                onClick={handleRegenerate}
                disabled={isStreaming}
              >
                <RefreshCw size={13} />
                <span>Retry</span>
              </button>
            )}
            <button
              type="button"
              className="btn-icon"
              onClick={() => setChatError(null)}
              aria-label="Dismiss error"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      {/* Messages or Editorial Welcome */}
      <div className="chat-messages-scroll">
        {messages.length === 0 ? (
          <div style={{ paddingTop: '0.75rem' }}>
            <div style={{ marginBottom: '1.35rem' }}>
              <span className="eyebrow">
                <Sparkles size={13} />
                <span>{activeWorkspace} • {selectedModel}</span>
              </span>
              <h1 style={{ fontSize: 'var(--text-2xl)', marginBottom: '0.45rem' }}>
                Ask CogniRAG Anything
              </h1>
              <p style={{ color: 'var(--color-ink-muted)', maxWidth: 660 }}>
                Switch seamlessly between <strong>General AI</strong>, <strong>Document RAG</strong>,
                and <strong>Hybrid AI</strong> to ask general questions, get strictly cited answers
                from your uploaded files, or combine both with persistent conversation memory.
              </p>
            </div>

            <div className="grid grid-4">
              <button
                type="button"
                className="editorial-card"
                style={{ textAlign: 'left', cursor: 'pointer' }}
                onClick={() => composerRef.current?.focus()}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', color: 'var(--color-burgundy)', fontWeight: 700, fontFamily: 'var(--font-heading)', marginBottom: '0.3rem' }}>
                  <Sparkles size={15} />
                  <span>Ask a Question</span>
                </div>
                <div style={{ fontSize: '0.82rem', color: 'var(--color-ink-muted)' }}>
                  Query your workspace documents or start a multi-turn Gemini thread.
                </div>
              </button>

              <button
                type="button"
                className="editorial-card"
                style={{ textAlign: 'left', cursor: 'pointer' }}
                onClick={() => fileInputRef.current?.click()}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', color: 'var(--color-burgundy)', fontWeight: 700, fontFamily: 'var(--font-heading)', marginBottom: '0.3rem' }}>
                  <BookOpen size={15} />
                  <span>Upload Documents</span>
                </div>
                <div style={{ fontSize: '0.82rem', color: 'var(--color-ink-muted)' }}>
                  Index PDF, DOCX, TXT, or MD files directly into {activeWorkspace}.
                </div>
              </button>

              <button
                type="button"
                className="editorial-card"
                style={{ textAlign: 'left', cursor: 'pointer' }}
                onClick={() => {
                  if (indexedDocsCount > 0) {
                    handleSend('Summarize the key concepts and main findings across my indexed documents with citations.');
                  } else {
                    setActiveSection('knowledge');
                  }
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', color: 'var(--color-burgundy)', fontWeight: 700, fontFamily: 'var(--font-heading)', marginBottom: '0.3rem' }}>
                  <Layers size={15} />
                  <span>Summarize Notes</span>
                </div>
                <div style={{ fontSize: '0.82rem', color: 'var(--color-ink-muted)' }}>
                  {indexedDocsCount > 0
                    ? `Synthesize your ${indexedDocsCount} indexed document(s) right now.`
                    : 'Add documents to unlock cited workspace summaries.'}
                </div>
              </button>

              <button
                type="button"
                className="editorial-card"
                style={{ textAlign: 'left', cursor: 'pointer' }}
                onClick={() => setActiveSection('study')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', color: 'var(--color-burgundy)', fontWeight: 700, fontFamily: 'var(--font-heading)', marginBottom: '0.3rem' }}>
                  <GraduationCap size={15} />
                  <span>Study &amp; Quiz</span>
                </div>
                <div style={{ fontSize: '0.82rem', color: 'var(--color-ink-muted)' }}>
                  Generate grounded MCQs, flip flashcards, and topic summaries.
                </div>
              </button>
            </div>
          </div>
        ) : (
          messages.map((msg, idx) => {
            const isUser = msg.role === 'user';
            const isEditing = editingMsgId === msg.id;
            const isLastAssistant = !isUser && idx === messages.length - 1;

            return (
              <article
                key={msg.id}
                className={`chat-bubble ${isUser ? 'chat-bubble-user' : 'chat-bubble-assistant'}`}
              >
                <div className="chat-role-row">
                  <span>{isUser ? 'You' : 'CogniRAG'}</span>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    {msg.status === 'stopped' && (
                      <span className="tag" style={{ fontSize: '0.68rem' }}>Stopped</span>
                    )}
                    {msg.status === 'error' && (
                      <span className="tag tag-burgundy" style={{ fontSize: '0.68rem' }}>Error</span>
                    )}
                    {isUser && !isEditing && !isStreaming && !msg.id.startsWith('temp-') && (
                      <button
                        type="button"
                        className="btn-icon"
                        onClick={() => {
                          setEditingMsgId(msg.id);
                          setEditingText(msg.content);
                        }}
                        title="Edit message and re-ask"
                        aria-label="Edit message"
                      >
                        <Pencil size={13} />
                      </button>
                    )}
                    {!isUser && msg.content && (
                      <button
                        type="button"
                        className="btn-icon"
                        onClick={() => handleCopyMessage(msg)}
                        title="Copy response"
                        aria-label="Copy response"
                      >
                        {copiedId === msg.id ? <Check size={13} /> : <Copy size={13} />}
                      </button>
                    )}
                    {isLastAssistant && !isStreaming && (
                      <button
                        type="button"
                        className="btn-icon"
                        onClick={handleRegenerate}
                        title={msg.status === 'error' ? 'Retry request' : 'Regenerate response'}
                        aria-label="Regenerate response"
                      >
                        <RotateCcw size={13} />
                      </button>
                    )}
                  </div>
                </div>

                {isEditing ? (
                  <div>
                    <textarea
                      rows={3}
                      className="input-field"
                      value={editingText}
                      onChange={(e) => setEditingText(e.target.value)}
                    />
                    <div style={{ display: 'flex', gap: '0.45rem', marginTop: '0.5rem', justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => setEditingMsgId(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn-burgundy btn-sm"
                        onClick={() => handleSaveEdit(msg.id)}
                      >
                        Save &amp; Ask Gemini
                      </button>
                    </div>
                  </div>
                ) : isUser ? (
                  <div style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</div>
                ) : (
                  <>
                    {msg.status === 'streaming' && !msg.content ? (
                      <div style={{ color: 'var(--color-ink-muted)', fontStyle: 'italic' }}>
                        Thinking with {selectedModel}…
                      </div>
                    ) : msg.content ? (
                      <MarkdownMessage content={msg.content} />
                    ) : null}

                    {msg.status === 'error' && msg.error_message && (
                      <div className="alert-banner" style={{ marginTop: '0.6rem' }}>
                        <span>{msg.error_message}</span>
                        <button
                          type="button"
                          className="btn btn-burgundy btn-sm"
                          onClick={handleRegenerate}
                        >
                          <RefreshCw size={13} />
                          <span>Retry</span>
                        </button>
                      </div>
                    )}

                    <CitationsDrawer sources={msg.sources} />
                  </>
                )}
              </article>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <div className="chat-composer">
        {uploadProgress !== null && (
          <div style={{ marginBottom: '0.55rem' }}>
            <div style={{ fontSize: '0.78rem', color: 'var(--color-wine)', marginBottom: '0.25rem' }}>
              Uploading &amp; indexing into {activeWorkspace}… {uploadProgress}%
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${uploadProgress}%` }} />
            </div>
          </div>
        )}

        {uploadNotice && (
          <div className="alert-banner" style={{ marginBottom: '0.55rem', padding: '0.45rem 0.75rem' }}>
            <span>{uploadNotice}</span>
            <button type="button" className="btn-icon" onClick={() => setUploadNotice(null)} aria-label="Close notice">
              <X size={14} />
            </button>
          </div>
        )}

        {voiceError && (
          <div className="alert-banner" style={{ marginBottom: '0.55rem', padding: '0.45rem 0.75rem' }}>
            <span>{voiceError}</span>
            <button type="button" className="btn-icon" onClick={() => setVoiceError(null)} aria-label="Close voice error">
              <X size={14} />
            </button>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".pdf,.docx,.txt,.md"
          style={{ display: 'none' }}
          onChange={(e) => handleAttachUpload(e.target.files)}
        />

        <div className="mode-selector-bar">
          <div
            className="mode-segmented"
            role="radiogroup"
            aria-label="AI answering mode"
          >
            {MODE_OPTIONS.map((opt) => {
              const isSelected = answerMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  className={`mode-option-btn ${isSelected ? 'active' : ''}`}
                  onClick={() => handleSelectMode(opt.id)}
                  disabled={isStreaming}
                  title={opt.description}
                >
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
          <span className="mode-description">
            {MODE_OPTIONS.find((m) => m.id === answerMode)?.description}
          </span>
        </div>

        <textarea
          ref={composerRef}
          rows={2}
          className="input-field"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder={
            answerMode === 'general'
              ? `Ask Gemini (${selectedModel}) any general question…`
              : answerMode === 'document_rag'
                ? `Ask strictly from documents in "${activeWorkspace}"…`
                : `Ask about "${activeWorkspace}" documents or anything (Hybrid AI)…`
          }
          disabled={isStreaming}
          style={{ resize: 'vertical', minHeight: 58 }}
        />

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: '0.6rem',
            gap: '0.5rem',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={isStreaming || uploadProgress !== null}
            >
              <Paperclip size={14} />
              <span>Attach Document</span>
            </button>

            {SpeechCtor && (
              <button
                type="button"
                className={`btn btn-sm ${isListening ? 'btn-burgundy' : 'btn-outline'}`}
                onClick={toggleVoiceInput}
                disabled={isStreaming}
                aria-pressed={isListening}
              >
                {isListening ? <MicOff size={14} /> : <Mic size={14} />}
                <span>{isListening ? 'Listening… Stop' : 'Voice Input'}</span>
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {lastMessage && !isStreaming && (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={handleRegenerate}
                title="Regenerate last Gemini response"
              >
                <RotateCcw size={14} />
                <span>Regenerate</span>
              </button>
            )}

            {isStreaming ? (
              <button
                type="button"
                className="btn btn-wine"
                onClick={handleStop}
              >
                <Square size={14} />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-burgundy"
                onClick={() => handleSend()}
                disabled={!input.trim()}
              >
                <Send size={15} />
                <span>Send</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
