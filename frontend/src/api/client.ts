import {
  AnswerMode,
  AppSettings,
  ChatMessage,
  CitationSource,
  Conversation,
  DocumentRecord,
  HealthStatus,
  StreamEventPayload,
  StudyItem,
  StudyItemType,
  SupportedModel,
  Workspace,
} from '../types/api';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
  });

  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data?.detail === 'string') detail = data.detail;
    } catch {
      const txt = await res.text();
      if (txt) detail = txt;
    }
    throw new ApiError(detail, res.status);
  }
  return (await res.json()) as T;
}

async function consumeSseStream(
  res: Response,
  onEvent: (event: StreamEventPayload) => void
): Promise<void> {
  if (!res.ok) {
    let detail = `Streaming request failed (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data?.detail === 'string') detail = data.detail;
    } catch {
      const txt = await res.text();
      if (txt) detail = txt;
    }
    throw new ApiError(detail, res.status);
  }

  if (!res.body) {
    throw new ApiError('Response body stream unavailable.', 500);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const rawBlock = buffer.slice(0, boundary).trim();
      buffer = buffer.slice(boundary + 2);
      if (rawBlock.startsWith('data:')) {
        const jsonPart = rawBlock.slice(5).trim();
        if (jsonPart) {
          onEvent(JSON.parse(jsonPart) as StreamEventPayload);
        }
      }
      boundary = buffer.indexOf('\n\n');
    }
  }
}

export const api = {
  getHealth: () => requestJson<HealthStatus>('/api/health'),

  getSettings: () =>
    requestJson<{
      settings: AppSettings;
      supported_models: SupportedModel[];
      default_model: string;
    }>('/api/settings'),

  updateSettings: (
    updates: Partial<AppSettings> & { clear_reduced_motion_override?: boolean }
  ) =>
    requestJson<{ settings: AppSettings; supported_models: SupportedModel[] }>(
      '/api/settings',
      { method: 'PUT', body: JSON.stringify(updates) }
    ),

  listWorkspaces: () => requestJson<{ workspaces: Workspace[] }>('/api/workspaces'),

  createWorkspace: (payload: {
    name: string;
    description?: string;
    system_prompt?: string;
    rag_enabled_default?: boolean;
    top_k?: number;
    chunk_size?: number;
    chunk_overlap?: number;
  }) =>
    requestJson<{ workspace: Workspace }>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateWorkspace: (
    workspaceId: string,
    payload: Partial<{
      name: string;
      description: string;
      system_prompt: string;
      rag_enabled_default: boolean;
      top_k: number;
      chunk_size: number;
      chunk_overlap: number;
    }>
  ) =>
    requestJson<{ workspace: Workspace }>(`/api/workspaces/${workspaceId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteWorkspace: (workspaceId: string) =>
    requestJson<{ deleted: boolean }>(`/api/workspaces/${workspaceId}`, {
      method: 'DELETE',
    }),

  listDocuments: (workspaceId: string) =>
    requestJson<{ documents: DocumentRecord[] }>(
      `/api/workspaces/${workspaceId}/documents`
    ),

  uploadDocuments: (
    workspaceId: string,
    files: File[],
    onProgress?: (percent: number) => void
  ): Promise<{ documents: DocumentRecord[]; errors: { filename: string; error: string }[] }> => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE}/api/workspaces/${workspaceId}/documents`);

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && onProgress) {
          onProgress(Math.min(95, Math.round((ev.loaded / ev.total) * 90)));
        }
      };

      xhr.onload = () => {
        onProgress?.(100);
        try {
          const data = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(data);
          } else {
            reject(new ApiError(data?.detail || `Upload failed (${xhr.status})`, xhr.status));
          }
        } catch {
          reject(new ApiError(`Upload failed (${xhr.status})`, xhr.status));
        }
      };

      xhr.onerror = () => {
        reject(new ApiError('Network error while uploading documents.', 0));
      };

      const form = new FormData();
      files.forEach((f) => form.append('files', f));
      xhr.send(form);
    });
  },

  reindexDocument: (workspaceId: string, docId: string) =>
    requestJson<{ document: DocumentRecord }>(
      `/api/workspaces/${workspaceId}/documents/${docId}/reindex`,
      { method: 'POST' }
    ),

  deleteDocument: (workspaceId: string, docId: string) =>
    requestJson<{ deleted: boolean }>(
      `/api/workspaces/${workspaceId}/documents/${docId}`,
      { method: 'DELETE' }
    ),

  clearDocuments: (workspaceId: string) =>
    requestJson<{ cleared: boolean }>(`/api/workspaces/${workspaceId}/documents`, {
      method: 'DELETE',
    }),

  ragSearch: (workspaceId: string, query: string, top_k = 5) =>
    requestJson<{ query: string; results: CitationSource[] }>(
      `/api/workspaces/${workspaceId}/rag/search`,
      { method: 'POST', body: JSON.stringify({ query, top_k }) }
    ),

  listConversations: (workspaceId: string, q = '') =>
    requestJson<{ conversations: Conversation[] }>(
      `/api/workspaces/${workspaceId}/conversations${q ? `?q=${encodeURIComponent(q)}` : ''}`
    ),

  createConversation: (
    workspaceId: string,
    payload: { title?: string; model?: string; rag_enabled?: boolean; mode?: AnswerMode } = {}
  ) =>
    requestJson<{ conversation: Conversation }>(
      `/api/workspaces/${workspaceId}/conversations`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getConversation: (convId: string) =>
    requestJson<{ conversation: Conversation; messages: ChatMessage[] }>(
      `/api/conversations/${convId}`
    ),

  updateConversation: (
    convId: string,
    payload: Partial<{ title: string; model: string; rag_enabled: boolean; mode: AnswerMode }>
  ) =>
    requestJson<{ conversation: Conversation }>(`/api/conversations/${convId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteConversation: (convId: string) =>
    requestJson<{ deleted: boolean }>(`/api/conversations/${convId}`, {
      method: 'DELETE',
    }),

  clearConversations: (workspaceId: string) =>
    requestJson<{ cleared: boolean }>(
      `/api/workspaces/${workspaceId}/conversations`,
      { method: 'DELETE' }
    ),

  streamMessage: async (
    convId: string,
    payload: {
      content: string;
      rag_enabled?: boolean;
      mode?: AnswerMode;
      model?: string;
      top_k?: number;
    },
    signal: AbortSignal,
    onEvent: (event: StreamEventPayload) => void
  ) => {
    const res = await fetch(`${API_BASE}/api/conversations/${convId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, stream: true }),
      signal,
    });
    await consumeSseStream(res, onEvent);
  },

  streamEditMessage: async (
    convId: string,
    msgId: string,
    payload: { content: string; rag_enabled?: boolean; mode?: AnswerMode; model?: string },
    signal: AbortSignal,
    onEvent: (event: StreamEventPayload) => void
  ) => {
    const res = await fetch(
      `${API_BASE}/api/conversations/${convId}/messages/${msgId}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, stream: true }),
        signal,
      }
    );
    await consumeSseStream(res, onEvent);
  },

  streamRegenerate: async (
    convId: string,
    payload: { rag_enabled?: boolean; mode?: AnswerMode; model?: string },
    signal: AbortSignal,
    onEvent: (event: StreamEventPayload) => void
  ) => {
    const res = await fetch(`${API_BASE}/api/conversations/${convId}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, stream: true }),
      signal,
    });
    await consumeSseStream(res, onEvent);
  },

  stopMessage: (convId: string, msgId: string, partialContent: string) =>
    requestJson<{ message: ChatMessage }>(
      `/api/conversations/${convId}/messages/${msgId}/stop`,
      {
        method: 'POST',
        body: JSON.stringify({ partial_content: partialContent }),
      }
    ),

  exportConversationPdfUrl: (convId: string) =>
    `${API_BASE}/api/conversations/${convId}/export/pdf`,

  listStudyItems: (workspaceId: string) =>
    requestJson<{ items: StudyItem[] }>(`/api/workspaces/${workspaceId}/study`),

  generateStudyItem: (
    workspaceId: string,
    payload: {
      item_type: StudyItemType;
      document_ids?: string[];
      count?: number;
      topic?: string;
      model?: string;
    }
  ) =>
    requestJson<{ item: StudyItem }>(
      `/api/workspaces/${workspaceId}/study/generate`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  updateStudyProgress: (itemId: string, progress: StudyItem['progress']) =>
    requestJson<{ item: StudyItem }>(`/api/study/${itemId}/progress`, {
      method: 'PATCH',
      body: JSON.stringify({ progress }),
    }),

  deleteStudyItem: (itemId: string) =>
    requestJson<{ deleted: boolean }>(`/api/study/${itemId}`, {
      method: 'DELETE',
    }),
};
