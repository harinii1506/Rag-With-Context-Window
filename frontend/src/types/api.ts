export type FontScale = 'compact' | 'standard' | 'comfortable';
export type ThemePreference = 'warm-cream' | 'soft-parchment';
export type ResponseStyle = 'balanced' | 'concise' | 'detailed';
export type AnswerMode = 'general' | 'document_rag' | 'hybrid';

export interface SupportedModel {
  id: string;
  label: string;
}

export interface HealthStatus {
  status: string;
  api_key_configured: boolean;
  default_model: string;
  supported_models: SupportedModel[];
  vector_backend: string;
  faiss_available: boolean;
  workspace_count: number;
}

export interface AppSettings {
  default_model: string;
  font_scale: FontScale;
  theme: ThemePreference;
  response_style: ResponseStyle;
  rag_top_k: number;
  chunk_size: number;
  chunk_overlap: number;
  reduced_motion: boolean | null;
  enable_3d: boolean;
}

export interface Workspace {
  id: string;
  name: string;
  description: string;
  system_prompt: string;
  rag_enabled_default: boolean;
  top_k: number;
  chunk_size: number;
  chunk_overlap: number;
  created_at: string;
  updated_at: string;
  document_count: number;
  indexed_document_count: number;
  conversation_count: number;
}

export interface DocumentRecord {
  id: string;
  workspace_id: string;
  filename: string;
  file_ext: string;
  file_size: number;
  file_hash: string;
  stored_path: string;
  status: 'pending' | 'processing' | 'indexed' | 'error';
  chunk_count: number;
  page_count: number;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface CitationSource {
  chunk_id: string;
  document_id: string;
  filename: string;
  file_ext: string;
  chunk_index: number;
  page_number: number | null;
  section_label: string | null;
  snippet: string;
  score: number;
}

export interface Conversation {
  id: string;
  workspace_id: string;
  title: string;
  previous_interaction_id: string | null;
  model: string;
  rag_enabled: boolean;
  mode: AnswerMode;
  created_at: string;
  updated_at: string;
  message_count: number;
  preview: string;
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  sources: CitationSource[];
  interaction_id: string | null;
  status: 'completed' | 'streaming' | 'stopped' | 'error';
  error_message: string | null;
  created_at: string;
}

export interface McqQuestion {
  id: string;
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
  source_ref: string;
}

export interface Flashcard {
  id: string;
  front: string;
  back: string;
  source_ref: string;
}

export interface StudySummaryPayload {
  title: string;
  important_points: string[];
  short_notes: string[];
  key_definitions: { term: string; definition: string; source_ref: string }[];
  topic_explanations: { topic: string; explanation: string; source_ref: string }[];
}

export type StudyItemType = 'mcq' | 'flashcard' | 'summary';

export interface StudyItem {
  id: string;
  workspace_id: string;
  item_type: StudyItemType;
  title: string;
  document_ids: string[];
  payload: {
    title?: string;
    questions?: McqQuestion[];
    cards?: Flashcard[];
    important_points?: string[];
    short_notes?: string[];
    key_definitions?: { term: string; definition: string; source_ref: string }[];
    topic_explanations?: { topic: string; explanation: string; source_ref: string }[];
  };
  progress: {
    selected_answers?: Record<string, number>;
    submitted?: boolean;
    score?: number;
    statuses?: Record<string, 'unseen' | 'known' | 'difficult'>;
  };
  created_at: string;
  updated_at: string;
}

export type StreamEventPayload =
  | {
      type: 'start';
      conversation: Conversation;
      user_message: ChatMessage;
      assistant_message_id: string;
      sources: CitationSource[];
    }
  | { type: 'delta'; delta: string }
  | {
      type: 'done';
      conversation: Conversation;
      assistant_message: ChatMessage;
    }
  | {
      type: 'error';
      error: string;
      retryable?: boolean;
      status_code?: number;
      assistant_message_id?: string;
    };
