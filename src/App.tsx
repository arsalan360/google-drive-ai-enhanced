import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  Folder,
  FileText,
  Star,
  Clock,
  Trash2,
  Users,
  HardDrive,
  Sparkles,
  ScrollText,
  BarChart3,
  Network,
  ShieldAlert,
  Radar,
  Search,
  Upload,
  FolderPlus,
  Lock,
  LayoutGrid,
  List,
  Sun,
  Moon,
  ChevronRight,
  RotateCcw,
  Menu,
  X,
  Command,
} from 'lucide-react';
import { auth, formatAuthError, logOut, signInWithGoogle } from './lib/firebase.ts';
import {
  apiCreateFolder,
  apiDeleteFile,
  apiDeleteFolder,
  apiGetMe,
  apiGetTelemetry,
  apiListDrive,
  apiRestoreFile,
  apiRestoreFolder,
  apiTrashFile,
  apiTrashFolder,
  apiUpdateFile,
  apiUpdateFolder,
  type AppUser,
  type FileItem,
  type FolderItem,
  type TelemetryData,
} from './lib/api.ts';
import {
  fileTypeLabel,
  formatBytes,
  formatRelativeDate,
  formatShortSha,
} from './lib/format.ts';
import { GoogleDriveLogo } from './components/GoogleDriveLogo.tsx';
import { PublicShareView } from './components/PublicShareView.tsx';
import { UploadModal, type UploadedFileInfo } from './components/UploadModal.tsx';
import { InspectorPanel } from './components/InspectorPanel.tsx';
import { CopilotView } from './components/CopilotView.tsx';
import { TelemetryView } from './components/TelemetryView.tsx';
import { AuditLogsView } from './components/AuditLogsView.tsx';
import { KnowledgeGraphView } from './components/KnowledgeGraphView.tsx';
import { SecurityCenterView } from './components/SecurityCenterView.tsx';
import { CommandPalette } from './components/CommandPalette.tsx';
import { ActionRadarView } from './components/ActionRadarView.tsx';
import { SourceViewerModal, type SourceViewerTarget } from './components/SourceViewerModal.tsx';
import { NewButton3D } from './components/NewButton3D.tsx';
import { SignOutButton3D } from './components/SignOutButton3D.tsx';

type NavSection =
  | 'my-drive'
  | 'shared'
  | 'starred'
  | 'recent'
  | 'trash'
  | 'radar'
  | 'graph'
  | 'security'
  | 'copilot'
  | 'telemetry'
  | 'audit';

function fileIconColor(mimeType: string, name: string, isEncrypted: boolean): string {
  if (isEncrypted) return 'text-violet-600 dark:text-violet-400';
  if (mimeType === 'application/pdf' || /\.pdf$/i.test(name)) return 'text-[#D93025]';
  if (mimeType === 'application/json' || /\.(json|csv|xlsx?)$/i.test(name)) return 'text-[#188038] dark:text-[#81C995]';
  if (mimeType.startsWith('image/')) return 'text-[#EA8600]';
  return 'text-[#0B57D0] dark:text-[#A8C7FA]';
}

export default function App() {
  const [shareToken, setShareToken] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('share');
  });

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    const stored = localStorage.getItem('gdrive-theme');
    return stored === 'dark';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
      localStorage.setItem('gdrive-theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('gdrive-theme', 'light');
    }
  }, [darkMode]);

  const [authReady, setAuthReady] = useState(false);
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [appUser, setAppUser] = useState<AppUser | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [section, setSection] = useState<NavSection>('my-drive');
  const [currentFolderId, setCurrentFolderId] = useState<number | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<Array<{ id: number; name: string }>>([]);
  const [moveTargets, setMoveTargets] = useState<Array<{ id: number; name: string }>>([]);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [telemetry, setTelemetry] = useState<TelemetryData | null>(null);

  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [sortBy, setSortBy] = useState<'updatedAt' | 'name' | 'sizeBytes'>('updatedAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [selectedFileId, setSelectedFileId] = useState<number | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadTargetFile, setUploadTargetFile] = useState<{ id: number; name: string } | null>(null);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [radarTargetFileId, setRadarTargetFileId] = useState<number | null>(null);
  const [sourceViewerTarget, setSourceViewerTarget] = useState<SourceViewerTarget | null>(null);
  const [pendingRadarPrompt, setPendingRadarPrompt] = useState<UploadedFileInfo | null>(null);

  // Global Cmd/Ctrl + K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
        setNewMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 4000);
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      setFbUser(u);
      if (u) {
        try {
          const profile = await apiGetMe();
          setAppUser(profile);
          setAuthError(null);
        } catch (err: unknown) {
          setAuthError(err instanceof Error ? err.message : 'Unable to load Google Drive profile.');
        }
      } else {
        setAppUser(null);
      }
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  const isDriveSection =
    section === 'my-drive' ||
    section === 'shared' ||
    section === 'starred' ||
    section === 'recent' ||
    section === 'trash';

  const loadWorkspace = useCallback(async () => {
    if (!appUser) return;
    setLoading(true);
    setError(null);
    try {
      const [ws, tel] = await Promise.all([
        isDriveSection
          ? apiListDrive({
              section,
              folderId: section === 'my-drive' || section === 'shared' ? currentFolderId : null,
              search,
              sortBy,
              sortDir,
            })
          : Promise.resolve(null),
        apiGetTelemetry().catch(() => null),
      ]);
      if (ws) {
        setFolders(ws.folders);
        setFiles(ws.files);
        setBreadcrumbs(ws.breadcrumbs);
        setMoveTargets(ws.moveTargets);
      }
      if (tel) setTelemetry(tel);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Drive.');
    } finally {
      setLoading(false);
    }
  }, [appUser, isDriveSection, section, currentFolderId, search, sortBy, sortDir]);

  useEffect(() => {
    if (appUser) {
      void loadWorkspace();
    }
  }, [appUser, loadWorkspace]);

  if (shareToken) {
    return (
      <PublicShareView
        token={shareToken}
        onBack={() => {
          window.history.replaceState({}, '', '/');
          setShareToken(null);
        }}
      />
    );
  }

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      setAuthError(formatAuthError(err));
    } finally {
      setSigningIn(false);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F8FAFD] dark:bg-[#131314] flex flex-col items-center justify-center gap-3 text-sm text-[#5F6368]">
        <GoogleDriveLogo className="w-10 h-10" />
        <span>Loading Google Drive...</span>
      </div>
    );
  }

  if (!fbUser || !appUser) {
    return (
      <div className="min-h-screen bg-[#F8FAFD] dark:bg-[#131314] text-[#1F1F1F] dark:text-[#E3E3E3] flex flex-col">
        <header className="h-16 px-8 flex items-center justify-between gap-8">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <GoogleDriveLogo className="w-8 h-8" />
            <span className="text-xl font-medium tracking-tight text-[#444746] dark:text-[#E3E3E3]">
              Google Drive
            </span>
          </div>
          <button
            onClick={() => setDarkMode((d) => !d)}
            aria-label="Toggle color theme"
            className="p-2 rounded-full text-[#444746] dark:text-[#E3E3E3] hover:bg-[#E9EEF6] dark:hover:bg-[#28292A]"
          >
            {darkMode ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </button>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-5xl grid grid-cols-1 md:grid-cols-2 gap-10 items-stretch">
            <div className="flex flex-col justify-center space-y-5">
              <h1 className="text-4xl font-semibold tracking-tight leading-tight text-balance">
                Easy and secure access to your content, upgraded with cryptographic safety.
              </h1>
              <p className="text-sm text-[#5F6368] dark:text-[#9AA0A6] leading-relaxed max-w-md">
                Google Drive workspace featuring SHA-256 deduplication, client-side AES-256-GCM encryption, an interactive Knowledge Graph, PII & secret leak scanning with one-click redaction, tamper-evident audit hash chains, and a policy-gated AI Copilot.
              </p>
              <div className="space-y-3 pt-2">
                <button
                  onClick={() => void handleSignIn()}
                  disabled={signingIn}
                  className="inline-flex items-center justify-center gap-2.5 px-6 py-3 text-sm font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white transition-colors disabled:opacity-50 whitespace-nowrap shadow-sm"
                >
                  {signingIn ? 'Signing in...' : 'Sign in with Google'}
                </button>
                {authError && (
                  <p className="text-xs text-[#B3261E] dark:text-[#F2B8B5]">{authError}</p>
                )}
              </div>
            </div>

            <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-3xl p-7 flex flex-col justify-center space-y-4 shadow-sm">
              {[
                {
                  title: 'Knowledge Graph & Auto-Organize',
                  desc: 'Visualize how every file relates via SHA-256 duplicates, SimHash similarity, and shared concepts—plus one-click topic clustering.',
                },
                {
                  title: 'Secret & PII Leak Guard',
                  desc: 'Auto-scans uploads for API keys, JWTs, Luhn-checked cards, and SSNs with one-click Auto-Redact into a clean version.',
                },
                {
                  title: 'Tamper-Evident Audit Hash Chain',
                  desc: 'Every security event is SHA-256 chained to the previous entry—verify the entire ledger or physical file bytes live.',
                },
                {
                  title: 'Policy-Gated AI Copilot & Zero-Knowledge Vault',
                  desc: 'ACL-filtered answers with citations, dry-run confirmations, client-side AES-256-GCM encryption, and Burn After Reading links.',
                },
              ].map((item) => (
                <div
                  key={item.title}
                  className="pb-3.5 border-b border-[#E1E5EA] dark:border-[#3C4043] last:border-b-0 last:pb-0"
                >
                  <h2 className="text-sm font-semibold">{item.title}</h2>
                  <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6] mt-0.5 leading-relaxed">
                    {item.desc}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </main>
      </div>
    );
  }

  const navItems: Array<{ id: NavSection; label: string; icon: typeof HardDrive }> = [
    { id: 'my-drive', label: 'My Drive', icon: HardDrive },
    { id: 'shared', label: 'Shared with me', icon: Users },
    { id: 'recent', label: 'Recent', icon: Clock },
    { id: 'starred', label: 'Starred', icon: Star },
    { id: 'trash', label: 'Trash', icon: Trash2 },
  ];

  const smartItems: Array<{ id: NavSection; label: string; icon: typeof Sparkles }> = [
    { id: 'radar', label: 'AI Action Radar', icon: Radar },
    { id: 'graph', label: 'Knowledge Graph', icon: Network },
    { id: 'security', label: 'Security Guard', icon: ShieldAlert },
    { id: 'copilot', label: 'AI Copilot', icon: Sparkles },
    { id: 'telemetry', label: 'Storage', icon: BarChart3 },
    { id: 'audit', label: 'Audit Chain', icon: ScrollText },
  ];

  const selectSection = (next: NavSection) => {
    setSection(next);
    setCurrentFolderId(null);
    setSearch('');
    setSelectedFileId(null);
    setSidebarOpen(false);
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    try {
      await apiCreateFolder(newFolderName.trim(), currentFolderId);
      setNewFolderName('');
      setFolderModalOpen(false);
      await loadWorkspace();
      showToast('Folder created');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to create folder.');
    }
  };

  const toggleSort = (col: 'name' | 'updatedAt' | 'sizeBytes') => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir(col === 'name' ? 'asc' : 'desc');
    }
  };

  const sectionTitleMap: Record<NavSection, string> = {
    'my-drive': 'My Drive',
    shared: 'Shared with me',
    starred: 'Starred',
    recent: 'Recent',
    trash: 'Trash',
    radar: 'AI Action Radar',
    graph: 'Knowledge Graph',
    security: 'Security Guard',
    copilot: 'AI Copilot',
    telemetry: 'Storage',
    audit: 'Audit Chain',
  };

  return (
    <div className="h-screen flex bg-[#F8FAFD] dark:bg-[#131314] text-[#1F1F1F] dark:text-[#E3E3E3] overflow-hidden">
      {/* Mobile backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/50 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Google Drive Sidebar */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-40 w-[252px] shrink-0 bg-[#F8FAFD] dark:bg-[#131314] flex flex-col transition-transform duration-150 ${
          sidebarOpen ? 'translate-x-0 shadow-xl' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-16 px-5 flex items-center justify-between">
          <button
            onClick={() => selectSection('my-drive')}
            className="flex items-center gap-2.5 whitespace-nowrap shrink-0"
          >
            <GoogleDriveLogo className="w-8 h-8" />
            <span className="text-[20px] font-medium tracking-tight text-[#444746] dark:text-[#E3E3E3]">
              Drive
            </span>
          </button>
          <button
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1.5 rounded-full hover:bg-[#E9EEF6] dark:hover:bg-[#28292A]"
            aria-label="Close sidebar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 3D Lit Google Drive "+ New" button */}
        <div className="px-4 pb-3 relative">
          <NewButton3D
            open={newMenuOpen}
            onClick={() => setNewMenuOpen((o) => !o)}
          />
          {newMenuOpen && (
            <div className="absolute left-4 top-16 w-52 z-20 bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-xl shadow-xl py-1.5">
              <button
                onClick={() => {
                  setNewMenuOpen(false);
                  setUploadTargetFile(null);
                  setUploadOpen(true);
                }}
                className="w-full px-4 py-2.5 text-left text-sm flex items-center gap-3 hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]"
              >
                <Upload className="w-4 h-4 text-[#5F6368]" />
                File upload
              </button>
              <button
                onClick={() => {
                  setNewMenuOpen(false);
                  setFolderModalOpen(true);
                }}
                className="w-full px-4 py-2.5 text-left text-sm flex items-center gap-3 hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]"
              >
                <FolderPlus className="w-4 h-4 text-[#5F6368]" />
                New folder
              </button>
            </div>
          )}
        </div>

        <nav className="flex-1 px-3 space-y-0.5 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                onClick={() => selectSection(item.id)}
                className={`w-full flex items-center gap-3 px-4 py-2 text-sm rounded-full transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#C2E7FF] dark:bg-[#004A77] text-[#041E49] dark:text-[#C2E7FF] font-medium'
                    : 'text-[#444746] dark:text-[#C4C7C5] hover:bg-[#E9EEF6] dark:hover:bg-[#28292A]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {item.label}
              </button>
            );
          })}

          <div className="my-3 mx-3 border-t border-[#E1E5EA] dark:border-[#3C4043]" />

          <p className="px-4 pb-1 text-[11px] font-medium text-[#5F6368] dark:text-[#9AA0A6]">
            Special Features
          </p>
          {smartItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                onClick={() => selectSection(item.id)}
                className={`w-full flex items-center gap-3 px-4 py-2 text-sm rounded-full transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#C2E7FF] dark:bg-[#004A77] text-[#041E49] dark:text-[#C2E7FF] font-medium'
                    : 'text-[#444746] dark:text-[#C4C7C5] hover:bg-[#E9EEF6] dark:hover:bg-[#28292A]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>

        {telemetry && (
          <div className="px-5 py-4 space-y-1.5 text-xs">
            <div className="flex justify-between text-[#444746] dark:text-[#C4C7C5] tabular-nums">
              <span>{formatBytes(telemetry.physicalBytes)} used</span>
              <span className="font-mono text-[#0B57D0] dark:text-[#A8C7FA]">
                -{telemetry.dedupRatioPercent}%
              </span>
            </div>
            <div className="h-1 bg-[#E1E5EA] dark:bg-[#3C4043] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#0B57D0] dark:bg-[#A8C7FA]"
                style={{
                  width: `${
                    telemetry.logicalBytes > 0
                      ? Math.max(5, Math.min(100, Math.round((telemetry.physicalBytes / telemetry.logicalBytes) * 100)))
                      : 5
                  }%`,
                }}
              />
            </div>
            <p className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6] tabular-nums">
              {formatBytes(telemetry.savedBytes)} saved via SHA-256 dedup
            </p>
          </div>
        )}
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top Bar with authentic pill search */}
        <header className="h-16 px-4 lg:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1 max-w-2xl">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 rounded-full hover:bg-[#E9EEF6] dark:hover:bg-[#28292A]"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[#444746] dark:text-[#C4C7C5] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  if (!isDriveSection && e.target.value.trim()) {
                    setSection('my-drive');
                  }
                }}
                placeholder="Search in Drive"
                className="w-full pl-11 pr-20 py-2.5 text-sm rounded-full bg-[#E9EEF6] dark:bg-[#28292A] border border-transparent focus:bg-white dark:focus:bg-[#1E1F20] focus:border-[#0B57D0]/30 focus:shadow-md focus:outline-none transition-all"
              />
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="hidden sm:inline-flex items-center gap-1 absolute right-3 top-1/2 -translate-y-1/2 px-2 py-0.5 text-[11px] font-mono rounded-full text-[#5F6368] dark:text-[#9AA0A6] hover:bg-black/5 dark:hover:bg-white/10"
                title="Open command palette"
              >
                <Command className="w-3 h-3" />K
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden md:block text-right pr-1">
              <p className="text-xs font-medium leading-tight truncate max-w-[160px]">
                {appUser.name}
              </p>
              <p className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6] leading-tight">
                {appUser.role}
              </p>
            </div>
            <button
              onClick={() => setDarkMode((d) => !d)}
              aria-label="Toggle theme"
              className="p-2 rounded-full text-[#444746] dark:text-[#E3E3E3] hover:bg-[#E9EEF6] dark:hover:bg-[#28292A]"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <SignOutButton3D onClick={() => void logOut()} />
          </div>
        </header>

        {/* Rounded-2xl White Google Drive Content Sheet */}
        <div className="flex-1 flex min-h-0 overflow-hidden px-0 lg:px-4 pb-0 lg:pb-4 gap-3">
          <div className="flex-1 flex min-h-0 overflow-hidden bg-white dark:bg-[#1E1F20] lg:rounded-2xl border-t lg:border border-[#E1E5EA] dark:border-[#3C4043]">
            <main className="flex-1 overflow-y-auto">
              {toast && (
                <div className="mx-6 mt-4 px-4 py-2.5 rounded-xl bg-[#1F1F1F] dark:bg-[#E3E3E3] text-white dark:text-[#1F1F1F] text-xs flex items-center justify-between gap-4">
                  <span>{toast}</span>
                  <button
                    onClick={() => setToast(null)}
                    className="opacity-75 hover:opacity-100"
                    aria-label="Dismiss notification"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {pendingRadarPrompt && (
                <div className="mx-6 mt-3 px-4 py-3 rounded-xl bg-[#EDF2FC] dark:bg-[#004A77]/35 border border-[#A8C7FA] dark:border-[#0B57D0]/50 text-xs flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Radar className="w-4 h-4 text-[#0B57D0] dark:text-[#A8C7FA] shrink-0" />
                    <div className="min-w-0">
                      <p className="font-medium text-[#041E49] dark:text-[#D3E3FD] truncate">
                        {pendingRadarPrompt.isNewVersion
                          ? `New version of ${pendingRadarPrompt.name} (v${pendingRadarPrompt.versionNumber}) uploaded`
                          : `Scan ${pendingRadarPrompt.name} for tasks & deadlines?`}
                      </p>
                      <p className="text-[11px] text-[#444746] dark:text-[#C4C7C5]">
                        {pendingRadarPrompt.isNewVersion
                          ? 'Re-scan in AI Action Radar to see added, removed, or moved deadlines.'
                          : 'AI Action Radar extracts deadlines, assignments, and meetings with your confirmation.'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setRadarTargetFileId(pendingRadarPrompt.id);
                        setPendingRadarPrompt(null);
                        setSelectedFileId(null);
                        setSection('radar');
                      }}
                      className="px-3.5 py-1.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white font-medium whitespace-nowrap"
                    >
                      {pendingRadarPrompt.isNewVersion ? 'Re-Scan & Diff' : 'Analyze with Radar'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingRadarPrompt(null)}
                      className="p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-[#5F6368]"
                      aria-label="Dismiss scan prompt"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {section === 'radar' && (
                <ActionRadarView
                  initialScanFileId={radarTargetFileId}
                  onClearInitialScan={() => setRadarTargetFileId(null)}
                  onOpenSource={(target) => setSourceViewerTarget(target)}
                  onNotify={showToast}
                />
              )}

              {section === 'graph' && (
                <KnowledgeGraphView
                  onOpenFile={(id) => {
                    setSection('my-drive');
                    setSelectedFileId(id);
                  }}
                />
              )}

              {section === 'security' && (
                <SecurityCenterView
                  onOpenFile={(id) => {
                    setSection('my-drive');
                    setSelectedFileId(id);
                  }}
                  onWorkspaceChanged={(msg) => {
                    showToast(msg);
                    void loadWorkspace();
                  }}
                />
              )}

              {section === 'copilot' && (
                <CopilotView
                  currentFolderId={currentFolderId}
                  onOpenFile={(id) => {
                    setSection('my-drive');
                    setSelectedFileId(id);
                  }}
                  onWorkspaceChanged={(msg) => {
                    showToast(msg);
                    void loadWorkspace();
                  }}
                />
              )}

              {section === 'telemetry' && <TelemetryView />}
              {section === 'audit' && <AuditLogsView />}

              {isDriveSection && (
                <div className="p-5 lg:p-6 space-y-4">
                  {/* Breadcrumbs & Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-1 text-xl font-normal tracking-tight min-w-0">
                      <button
                        onClick={() => setCurrentFolderId(null)}
                        className="hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] px-2.5 py-1 rounded-full whitespace-nowrap"
                      >
                        {sectionTitleMap[section]}
                      </button>
                      {breadcrumbs.map((crumb) => (
                        <span key={crumb.id} className="flex items-center gap-1 min-w-0">
                          <ChevronRight className="w-5 h-5 text-[#5F6368] shrink-0" />
                          <button
                            onClick={() => setCurrentFolderId(crumb.id)}
                            className="hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] px-2.5 py-1 rounded-full truncate max-w-[200px]"
                          >
                            {crumb.name}
                          </button>
                        </span>
                      ))}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => {
                          setUploadTargetFile(null);
                          setUploadOpen(true);
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043] hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] whitespace-nowrap"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        Upload
                      </button>
                      <div className="flex items-center p-0.5 rounded-full border border-[#DADCE0] dark:border-[#3C4043]">
                        <button
                          onClick={() => setViewMode('list')}
                          aria-label="List view"
                          className={`p-1.5 rounded-full ${
                            viewMode === 'list'
                              ? 'bg-[#C2E7FF] dark:bg-[#004A77] text-[#041E49] dark:text-[#C2E7FF]'
                              : 'text-[#5F6368]'
                          }`}
                        >
                          <List className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setViewMode('grid')}
                          aria-label="Grid view"
                          className={`p-1.5 rounded-full ${
                            viewMode === 'grid'
                              ? 'bg-[#C2E7FF] dark:bg-[#004A77] text-[#041E49] dark:text-[#C2E7FF]'
                              : 'text-[#5F6368]'
                          }`}
                        >
                          <LayoutGrid className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {error && (
                    <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-[#B3261E] dark:text-[#F2B8B5]">
                      {error}
                    </div>
                  )}

                  {loading && (
                    <div className="space-y-2 animate-pulse">
                      {[1, 2, 3, 4].map((n) => (
                        <div
                          key={n}
                          className="h-11 rounded-lg bg-[#F1F3F4] dark:bg-[#28292A]"
                        />
                      ))}
                    </div>
                  )}

                  {!loading && folders.length === 0 && files.length === 0 && (
                    <div className="py-16 text-center space-y-3">
                      <p className="text-base font-medium">
                        {search
                          ? 'No matching files or folders'
                          : section === 'trash'
                            ? 'Trash is empty'
                            : 'Drop files here or click Upload'}
                      </p>
                      <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6]">
                        {search
                          ? 'Try a different keyword or press Cmd+K to jump anywhere.'
                          : section === 'trash'
                            ? 'Deleted items stay here until restored or permanently removed.'
                            : 'Every upload gets SHA-256 deduplication, SimHash checks, and PII scanning.'}
                      </p>
                      {!search && section === 'my-drive' && (
                        <div className="flex items-center justify-center gap-2 pt-2">
                          <button
                            onClick={() => {
                              setUploadTargetFile(null);
                              setUploadOpen(true);
                            }}
                            className="px-5 py-2 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white"
                          >
                            Upload File
                          </button>
                          <button
                            onClick={() => setFolderModalOpen(true)}
                            className="px-5 py-2 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043]"
                          >
                            New Folder
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {!loading && (folders.length > 0 || files.length > 0) && viewMode === 'list' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[13px]">
                        <thead className="border-b border-[#E1E5EA] dark:border-[#3C4043] text-[#444746] dark:text-[#C4C7C5]">
                          <tr>
                            <th className="py-2.5 px-3 font-medium">
                              <button onClick={() => toggleSort('name')} className="hover:underline">
                                Name
                              </button>
                            </th>
                            <th className="py-2.5 px-3 font-medium hidden md:table-cell">Details</th>
                            <th className="py-2.5 px-3 font-medium">
                              <button onClick={() => toggleSort('updatedAt')} className="hover:underline">
                                Last modified
                              </button>
                            </th>
                            <th className="py-2.5 px-3 font-medium text-right">
                              <button onClick={() => toggleSort('sizeBytes')} className="hover:underline">
                                File size
                              </button>
                            </th>
                            <th className="py-2.5 px-3 font-medium text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043]">
                          {folders.map((folder) => (
                            <tr
                              key={`folder-${folder.id}`}
                              className="hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]/70 transition-colors"
                            >
                              <td className="py-3 px-3">
                                <button
                                  onClick={() => {
                                    if (!folder.isTrashed) setCurrentFolderId(folder.id);
                                  }}
                                  className="flex items-center gap-3 font-medium text-left"
                                >
                                  <Folder className="w-5 h-5 text-[#5F6368] dark:text-[#C4C7C5] fill-[#5F6368]/15 shrink-0" />
                                  <span className="truncate max-w-[260px]">{folder.name}</span>
                                </button>
                              </td>
                              <td className="py-3 px-3 text-xs text-[#5F6368] dark:text-[#9AA0A6] hidden md:table-cell">
                                Folder · {folder.ownerName}
                              </td>
                              <td className="py-3 px-3 text-xs text-[#5F6368] dark:text-[#9AA0A6] tabular-nums whitespace-nowrap">
                                {formatRelativeDate(folder.updatedAt)}
                              </td>
                              <td className="py-3 px-3 text-right text-xs text-[#5F6368] font-mono">—</td>
                              <td className="py-3 px-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  {!folder.isTrashed && folder.canWrite && (
                                    <>
                                      <button
                                        onClick={async () => {
                                          await apiUpdateFolder(folder.id, { isStarred: !folder.isStarred });
                                          await loadWorkspace();
                                        }}
                                        aria-label="Star folder"
                                        className="p-1.5 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-[#5F6368]"
                                      >
                                        <Star className={`w-4 h-4 ${folder.isStarred ? 'fill-amber-400 text-amber-500' : ''}`} />
                                      </button>
                                      <button
                                        onClick={async () => {
                                          await apiTrashFolder(folder.id);
                                          await loadWorkspace();
                                          showToast('Folder moved to Trash');
                                        }}
                                        aria-label="Move folder to Trash"
                                        className="p-1.5 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-[#5F6368] hover:text-[#B3261E]"
                                      >
                                        <Trash2 className="w-4 h-4" />
                                      </button>
                                    </>
                                  )}
                                  {folder.isTrashed && (
                                    <>
                                      <button
                                        onClick={async () => {
                                          await apiRestoreFolder(folder.id);
                                          await loadWorkspace();
                                          showToast('Folder restored');
                                        }}
                                        className="text-xs text-[#0B57D0] dark:text-[#A8C7FA] hover:underline inline-flex items-center gap-1"
                                      >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                        Restore
                                      </button>
                                      <button
                                        onClick={async () => {
                                          await apiDeleteFolder(folder.id);
                                          await loadWorkspace();
                                          showToast('Folder permanently deleted');
                                        }}
                                        className="text-xs text-[#B3261E] hover:underline"
                                      >
                                        Delete
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}

                          {files.map((file) => (
                            <tr
                              key={`file-${file.id}`}
                              onClick={() => setSelectedFileId(file.id)}
                              className={`cursor-pointer transition-colors ${
                                selectedFileId === file.id
                                  ? 'bg-[#C2E7FF]/45 dark:bg-[#004A77]/45'
                                  : 'hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]/70'
                              }`}
                            >
                              <td className="py-3 px-3">
                                <div className="flex items-center gap-3 font-medium min-w-0">
                                  {file.isEncrypted ? (
                                    <Lock className="w-5 h-5 text-violet-600 dark:text-violet-400 shrink-0" />
                                  ) : (
                                    <FileText
                                      className={`w-5 h-5 shrink-0 ${fileIconColor(file.mimeType, file.name, file.isEncrypted)}`}
                                    />
                                  )}
                                  <span className="truncate max-w-[260px]">{file.name}</span>
                                </div>
                              </td>
                              <td className="py-3 px-3 text-xs text-[#5F6368] dark:text-[#9AA0A6] hidden md:table-cell whitespace-nowrap tabular-nums">
                                {fileTypeLabel(file.mimeType, file.name, file.isEncrypted)} · v{file.versionCount}
                                {file.blobRefCount > 1 ? ` · Dedup ×${file.blobRefCount}` : ''}
                                {file.riskLevel === 'CRITICAL' || file.riskLevel === 'HIGH'
                                  ? ` · Risk: ${file.riskLevel}`
                                  : ''}
                              </td>
                              <td className="py-3 px-3 text-xs text-[#5F6368] dark:text-[#9AA0A6] tabular-nums whitespace-nowrap">
                                {formatRelativeDate(file.updatedAt)}
                              </td>
                              <td className="py-3 px-3 text-right text-xs font-mono tabular-nums whitespace-nowrap text-[#5F6368] dark:text-[#9AA0A6]">
                                {formatBytes(file.sizeBytes)}
                              </td>
                              <td
                                className="py-3 px-3 text-right whitespace-nowrap"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <div className="inline-flex items-center gap-1.5">
                                  {!file.isTrashed ? (
                                    <>
                                      <button
                                        onClick={async () => {
                                          await apiUpdateFile(file.id, { isStarred: !file.isStarred });
                                          await loadWorkspace();
                                        }}
                                        aria-label="Star file"
                                        className="p-1.5 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-[#5F6368]"
                                      >
                                        <Star className={`w-4 h-4 ${file.isStarred ? 'fill-amber-400 text-amber-500' : ''}`} />
                                      </button>
                                      <button
                                        onClick={async () => {
                                          await apiTrashFile(file.id);
                                          if (selectedFileId === file.id) setSelectedFileId(null);
                                          await loadWorkspace();
                                          showToast('File moved to Trash');
                                        }}
                                        aria-label="Move file to Trash"
                                        className="p-1.5 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-[#5F6368] hover:text-[#B3261E]"
                                      >
                                        <Trash2 className="w-4 h-4" />
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        onClick={async () => {
                                          await apiRestoreFile(file.id);
                                          await loadWorkspace();
                                          showToast('File restored');
                                        }}
                                        className="text-xs text-[#0B57D0] dark:text-[#A8C7FA] hover:underline inline-flex items-center gap-1"
                                      >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                        Restore
                                      </button>
                                      <button
                                        onClick={async () => {
                                          await apiDeleteFile(file.id);
                                          if (selectedFileId === file.id) setSelectedFileId(null);
                                          await loadWorkspace();
                                          showToast('File permanently deleted');
                                        }}
                                        className="text-xs text-[#B3261E] hover:underline"
                                      >
                                        Delete
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {!loading && (folders.length > 0 || files.length > 0) && viewMode === 'grid' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                      {folders.map((folder) => (
                        <button
                          key={`gf-${folder.id}`}
                          onClick={() => {
                            if (!folder.isTrashed) setCurrentFolderId(folder.id);
                          }}
                          className="p-4 rounded-xl bg-[#F0F4F9] dark:bg-[#28292A] hover:bg-[#E1E5EA] dark:hover:bg-[#333537] text-left flex items-center gap-3 transition-colors"
                        >
                          <Folder className="w-5 h-5 text-[#5F6368] dark:text-[#C4C7C5] fill-[#5F6368]/15 shrink-0" />
                          <span className="text-sm font-medium truncate">{folder.name}</span>
                        </button>
                      ))}
                      {files.map((file) => (
                        <button
                          key={`gfile-${file.id}`}
                          onClick={() => setSelectedFileId(file.id)}
                          className={`p-4 rounded-xl border text-left space-y-3 transition-colors ${
                            selectedFileId === file.id
                              ? 'bg-[#C2E7FF]/40 dark:bg-[#004A77]/40 border-[#0B57D0]'
                              : 'bg-[#F8FAFD] dark:bg-[#28292A] border-[#E1E5EA] dark:border-[#3C4043] hover:bg-[#EDF2FC] dark:hover:bg-[#333537]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            {file.isEncrypted ? (
                              <Lock className="w-5 h-5 text-violet-600 dark:text-violet-400 shrink-0" />
                            ) : (
                              <FileText
                                className={`w-5 h-5 shrink-0 ${fileIconColor(file.mimeType, file.name, file.isEncrypted)}`}
                              />
                            )}
                            <span className="text-[11px] font-mono tabular-nums text-[#5F6368]">
                              v{file.versionCount}
                            </span>
                          </div>
                          <p className="text-sm font-medium truncate">{file.name}</p>
                          <p className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6] font-mono tabular-nums">
                            {formatBytes(file.sizeBytes)} · {formatShortSha(file.sha256)}
                          </p>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </main>

            {selectedFileId !== null && isDriveSection && (
              <InspectorPanel
                fileId={selectedFileId}
                moveTargets={moveTargets}
                onClose={() => setSelectedFileId(null)}
                onMutated={(msg) => {
                  if (msg) showToast(msg);
                  void loadWorkspace();
                }}
                onUploadNewVersion={(target) => {
                  setUploadTargetFile(target);
                  setUploadOpen(true);
                }}
                onAnalyzeWithRadar={(fileId) => {
                  setRadarTargetFileId(fileId);
                  setSelectedFileId(null);
                  setSection('radar');
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Upload Modal */}
      <UploadModal
        open={uploadOpen}
        folderId={currentFolderId}
        targetFile={uploadTargetFile}
        onClose={() => {
          setUploadOpen(false);
          setUploadTargetFile(null);
        }}
        onUploaded={(msg, uploaded) => {
          showToast(msg);
          if (
            uploaded &&
            !uploaded.isEncrypted &&
            (uploaded.mimeType === 'application/pdf' ||
              uploaded.mimeType.startsWith('text/') ||
              uploaded.mimeType === 'application/json' ||
              /\.(pdf|md|txt|csv|json)$/i.test(uploaded.name))
          ) {
            setPendingRadarPrompt(uploaded);
          }
          void loadWorkspace();
        }}
      />

      {/* New Folder Modal */}
      {folderModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            onSubmit={handleCreateFolder}
            className="w-full max-w-sm bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-6 space-y-4 shadow-2xl"
          >
            <h2 className="text-base font-medium">New folder</h2>
            <input
              type="text"
              autoFocus
              required
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="Untitled folder"
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-[#0B57D0] bg-white dark:bg-[#131314] focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFolderModalOpen(false)}
                className="px-4 py-2 text-xs font-medium rounded-full hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white"
              >
                Create
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cmd/Ctrl+K Command Palette */}
      <CommandPalette
        open={paletteOpen}
        files={files}
        darkMode={darkMode}
        onClose={() => setPaletteOpen(false)}
        onNavigate={selectSection}
        onOpenFile={(id) => {
          setSection('my-drive');
          setSelectedFileId(id);
        }}
        onUpload={() => {
          setUploadTargetFile(null);
          setUploadOpen(true);
        }}
        onNewFolder={() => setFolderModalOpen(true)}
        onToggleTheme={() => setDarkMode((d) => !d)}
      />

      {/* Authenticated PDF / Document Source Viewer Modal */}
      <SourceViewerModal
        target={sourceViewerTarget}
        onClose={() => setSourceViewerTarget(null)}
      />
    </div>
  );
}
