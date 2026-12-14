import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  ReactNode,
} from 'react';
import { api } from '../api/client';
import {
  useReducedMotionPreference,
  useDevicePerformanceProfile,
  DevicePerformanceProfile,
} from '../hooks/useMotionAndDevice';
import {
  AppSettings,
  ChatMessage,
  Conversation,
  DocumentRecord,
  FontScale,
  HealthStatus,
  StudyItem,
  SupportedModel,
  Workspace,
} from '../types/api';

export type NavSection = 'chat' | 'knowledge' | 'workspaces' | 'study' | 'settings';

const LS_WORKSPACE_KEY = 'cognirag_active_workspace_id';
const LS_CONV_KEY = 'cognirag_active_conversation_id';

const DEFAULT_SETTINGS: AppSettings = {
  default_model: 'gemini-3.5-flash-lite',
  font_scale: 'standard',
  theme: 'warm-cream',
  response_style: 'balanced',
  rag_top_k: 5,
  chunk_size: 900,
  chunk_overlap: 150,
  reduced_motion: null,
  enable_3d: true,
};

interface FoundationContextValue {
  activeSection: NavSection;
  setActiveSection: (section: NavSection) => void;
  mobileSidebarOpen: boolean;
  setMobileSidebarOpen: (open: boolean) => void;

  health: HealthStatus | null;
  supportedModels: SupportedModel[];
  settings: AppSettings;
  updateAppSettings: (
    updates: Partial<AppSettings> & { clear_reduced_motion_override?: boolean }
  ) => Promise<void>;

  fontScale: FontScale;
  setFontScale: (scale: FontScale) => void;
  reducedMotionOverride: boolean | null;
  setReducedMotionOverride: (val: boolean | null) => void;
  prefersReducedMotion: boolean;
  systemReducedMotion: boolean;
  enable3DBackground: boolean;
  setEnable3DBackground: (enabled: boolean) => void;
  deviceProfile: DevicePerformanceProfile;

  workspaces: Workspace[];
  activeWorkspaceId: string;
  activeWorkspaceObj: Workspace | null;
  activeWorkspace: string;
  switchWorkspace: (workspaceId: string) => Promise<void>;
  refreshWorkspaces: () => Promise<Workspace[]>;

  documents: DocumentRecord[];
  refreshDocuments: (workspaceId?: string) => Promise<void>;

  conversations: Conversation[];
  conversationSearch: string;
  setConversationSearch: (q: string) => void;
  refreshConversations: (workspaceId?: string, search?: string) => Promise<void>;

  activeConversationId: string | null;
  activeConversation: Conversation | null;
  messages: ChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setActiveConversation: React.Dispatch<React.SetStateAction<Conversation | null>>;
  selectConversation: (convId: string) => Promise<void>;
  startNewChat: () => void;

  studyItems: StudyItem[];
  refreshStudyItems: (workspaceId?: string) => Promise<void>;

  bootstrapError: string | null;
  loadingInitial: boolean;
}

const FoundationContext = createContext<FoundationContextValue | null>(null);

export function FoundationProvider({ children }: { children: ReactNode }) {
  const [activeSection, setActiveSection] = useState<NavSection>('chat');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState<boolean>(false);

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [supportedModels, setSupportedModels] = useState<SupportedModel[]>([
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Default)' },
  ]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>('');
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationSearch, setConversationSearch] = useState<string>('');
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [activeConversation, setActiveConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [studyItems, setStudyItems] = useState<StudyItem[]>([]);

  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [loadingInitial, setLoadingInitial] = useState<boolean>(true);

  const { prefersReducedMotion, systemReducedMotion } = useReducedMotionPreference(
    settings.reduced_motion
  );
  const deviceProfile = useDevicePerformanceProfile(prefersReducedMotion);

  useEffect(() => {
    document.documentElement.setAttribute('data-font-scale', settings.font_scale);
  }, [settings.font_scale]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    document.documentElement.setAttribute(
      'data-reduced-motion',
      prefersReducedMotion ? 'true' : 'false'
    );
  }, [prefersReducedMotion]);

  const refreshWorkspaces = useCallback(async () => {
    const res = await api.listWorkspaces();
    setWorkspaces(res.workspaces);
    return res.workspaces;
  }, []);

  const refreshDocuments = useCallback(
    async (workspaceId?: string) => {
      const targetId = workspaceId || activeWorkspaceId;
      if (!targetId) return;
      const res = await api.listDocuments(targetId);
      setDocuments(res.documents);
    },
    [activeWorkspaceId]
  );

  const refreshConversations = useCallback(
    async (workspaceId?: string, search?: string) => {
      const targetId = workspaceId || activeWorkspaceId;
      if (!targetId) return;
      const q = search !== undefined ? search : conversationSearch;
      const res = await api.listConversations(targetId, q);
      setConversations(res.conversations);
    },
    [activeWorkspaceId, conversationSearch]
  );

  const refreshStudyItems = useCallback(
    async (workspaceId?: string) => {
      const targetId = workspaceId || activeWorkspaceId;
      if (!targetId) return;
      const res = await api.listStudyItems(targetId);
      setStudyItems(res.items);
    },
    [activeWorkspaceId]
  );

  const selectConversation = useCallback(async (convId: string) => {
    const res = await api.getConversation(convId);
    setActiveConversationId(convId);
    setActiveConversation(res.conversation);
    setMessages(res.messages);
    localStorage.setItem(LS_CONV_KEY, convId);
  }, []);

  const startNewChat = useCallback(() => {
    setActiveConversationId(null);
    setActiveConversation(null);
    setMessages([]);
    localStorage.removeItem(LS_CONV_KEY);
  }, []);

  const switchWorkspace = useCallback(
    async (workspaceId: string) => {
      setActiveWorkspaceId(workspaceId);
      localStorage.setItem(LS_WORKSPACE_KEY, workspaceId);
      localStorage.removeItem(LS_CONV_KEY);
      setActiveConversationId(null);
      setActiveConversation(null);
      setMessages([]);
      setConversationSearch('');

      const [docRes, convRes, studyRes] = await Promise.all([
        api.listDocuments(workspaceId),
        api.listConversations(workspaceId, ''),
        api.listStudyItems(workspaceId),
      ]);
      setDocuments(docRes.documents);
      setConversations(convRes.conversations);
      setStudyItems(studyRes.items);
    },
    []
  );

  // Initial Bootstrap
  useEffect(() => {
    let mounted = true;
    async function bootstrap() {
      setLoadingInitial(true);
      setBootstrapError(null);
      try {
        const [healthRes, settingsRes, wsRes] = await Promise.all([
          api.getHealth(),
          api.getSettings(),
          api.listWorkspaces(),
        ]);
        if (!mounted) return;

        setHealth(healthRes);
        setSettings(settingsRes.settings);
        setSupportedModels(settingsRes.supported_models);
        setWorkspaces(wsRes.workspaces);

        const savedWsId = localStorage.getItem(LS_WORKSPACE_KEY);
        const chosenWs =
          wsRes.workspaces.find((w) => w.id === savedWsId) ||
          wsRes.workspaces.find((w) => w.name === 'Research') ||
          wsRes.workspaces[0];

        if (chosenWs) {
          setActiveWorkspaceId(chosenWs.id);
          localStorage.setItem(LS_WORKSPACE_KEY, chosenWs.id);

          const [docRes, convRes, studyRes] = await Promise.all([
            api.listDocuments(chosenWs.id),
            api.listConversations(chosenWs.id, ''),
            api.listStudyItems(chosenWs.id),
          ]);
          if (!mounted) return;

          setDocuments(docRes.documents);
          setConversations(convRes.conversations);
          setStudyItems(studyRes.items);

          const savedConvId = localStorage.getItem(LS_CONV_KEY);
          if (savedConvId && convRes.conversations.some((c) => c.id === savedConvId)) {
            const fullConv = await api.getConversation(savedConvId);
            if (!mounted) return;
            setActiveConversationId(savedConvId);
            setActiveConversation(fullConv.conversation);
            setMessages(fullConv.messages);
          }
        }
      } catch (err) {
        if (!mounted) return;
        setBootstrapError(
          err instanceof Error ? err.message : 'Unable to connect to CogniRAG backend.'
        );
      } finally {
        if (mounted) setLoadingInitial(false);
      }
    }
    bootstrap();
    return () => {
      mounted = false;
    };
  }, []);

  // Refresh conversations when search query changes
  useEffect(() => {
    if (!activeWorkspaceId) return;
    const timer = window.setTimeout(() => {
      refreshConversations(activeWorkspaceId, conversationSearch).catch(() => {});
    }, 180);
    return () => window.clearTimeout(timer);
  }, [activeWorkspaceId, conversationSearch, refreshConversations]);

  const updateAppSettings = useCallback(
    async (updates: Partial<AppSettings> & { clear_reduced_motion_override?: boolean }) => {
      const res = await api.updateSettings(updates);
      setSettings(res.settings);
      setSupportedModels(res.supported_models);
    },
    []
  );

  const setFontScale = useCallback(
    (scale: FontScale) => {
      setSettings((prev) => ({ ...prev, font_scale: scale }));
      updateAppSettings({ font_scale: scale }).catch(() => {});
    },
    [updateAppSettings]
  );

  const setReducedMotionOverride = useCallback(
    (val: boolean | null) => {
      setSettings((prev) => ({ ...prev, reduced_motion: val }));
      if (val === null) {
        updateAppSettings({ clear_reduced_motion_override: true }).catch(() => {});
      } else {
        updateAppSettings({ reduced_motion: val }).catch(() => {});
      }
    },
    [updateAppSettings]
  );

  const setEnable3DBackground = useCallback(
    (enabled: boolean) => {
      setSettings((prev) => ({ ...prev, enable_3d: enabled }));
      updateAppSettings({ enable_3d: enabled }).catch(() => {});
    },
    [updateAppSettings]
  );

  const activeWorkspaceObj =
    workspaces.find((w) => w.id === activeWorkspaceId) || null;
  const activeWorkspace = activeWorkspaceObj?.name || 'Research';

  return (
    <FoundationContext.Provider
      value={{
        activeSection,
        setActiveSection,
        mobileSidebarOpen,
        setMobileSidebarOpen,
        health,
        supportedModels,
        settings,
        updateAppSettings,
        fontScale: settings.font_scale,
        setFontScale,
        reducedMotionOverride: settings.reduced_motion,
        setReducedMotionOverride,
        prefersReducedMotion,
        systemReducedMotion,
        enable3DBackground: settings.enable_3d,
        setEnable3DBackground,
        deviceProfile,
        workspaces,
        activeWorkspaceId,
        activeWorkspaceObj,
        activeWorkspace,
        switchWorkspace,
        refreshWorkspaces,
        documents,
        refreshDocuments,
        conversations,
        conversationSearch,
        setConversationSearch,
        refreshConversations,
        activeConversationId,
        activeConversation,
        messages,
        setMessages,
        setActiveConversation,
        selectConversation,
        startNewChat,
        studyItems,
        refreshStudyItems,
        bootstrapError,
        loadingInitial,
      }}
    >
      {children}
    </FoundationContext.Provider>
  );
}

export function useFoundation() {
  const ctx = useContext(FoundationContext);
  if (!ctx) throw new Error('useFoundation must be used within FoundationProvider');
  return ctx;
}
