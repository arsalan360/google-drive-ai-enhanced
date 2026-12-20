import { useEffect, useState } from 'react';
import {
  Search,
  Upload,
  FolderPlus,
  Sparkles,
  Network,
  ShieldAlert,
  Radar,
  ScrollText,
  BarChart3,
  FileText,
  Sun,
  Moon,
} from 'lucide-react';
import type { FileItem } from '../lib/api.ts';

interface CommandPaletteProps {
  open: boolean;
  files: FileItem[];
  darkMode: boolean;
  onClose: () => void;
  onNavigate: (
    section:
      | 'my-drive'
      | 'shared'
      | 'starred'
      | 'recent'
      | 'trash'
      | 'copilot'
      | 'radar'
      | 'graph'
      | 'security'
      | 'telemetry'
      | 'audit',
  ) => void;
  onOpenFile: (id: number) => void;
  onUpload: () => void;
  onNewFolder: () => void;
  onToggleTheme: () => void;
}

export function CommandPalette({
  open,
  files,
  darkMode,
  onClose,
  onNavigate,
  onOpenFile,
  onUpload,
  onNewFolder,
  onToggleTheme,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  if (!open) return null;

  const q = query.trim().toLowerCase();

  const actions = [
    { id: 'upload', label: 'Upload file (chunked + SHA-256)', icon: Upload, run: onUpload },
    { id: 'folder', label: 'Create new folder', icon: FolderPlus, run: onNewFolder },
    { id: 'radar', label: 'Open AI Action Radar', icon: Radar, run: () => onNavigate('radar') },
    { id: 'graph', label: 'Open Knowledge Graph', icon: Network, run: () => onNavigate('graph') },
    {
      id: 'security',
      label: 'Open Security Guard & Auto-Organize',
      icon: ShieldAlert,
      run: () => onNavigate('security'),
    },
    { id: 'copilot', label: 'Ask AI Copilot', icon: Sparkles, run: () => onNavigate('copilot') },
    {
      id: 'telemetry',
      label: 'View Storage Telemetry',
      icon: BarChart3,
      run: () => onNavigate('telemetry'),
    },
    {
      id: 'audit',
      label: 'Verify Audit Hash Chain',
      icon: ScrollText,
      run: () => onNavigate('audit'),
    },
    {
      id: 'theme',
      label: darkMode ? 'Switch to Light theme' : 'Switch to Dark theme',
      icon: darkMode ? Sun : Moon,
      run: onToggleTheme,
    },
  ].filter((a) => !q || a.label.toLowerCase().includes(q));

  const matchedFiles = files
    .filter((f) => !q || f.name.toLowerCase().includes(q))
    .slice(0, 6);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] bg-slate-950/45 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-[#E1E5EA] dark:border-[#3C4043]">
          <Search className="w-4 h-4 text-[#5F6368]" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command or search files... (Esc to close)"
            className="flex-1 bg-transparent text-sm focus:outline-none"
          />
          <kbd className="text-[11px] font-mono px-1.5 py-0.5 rounded border border-[#DADCE0] dark:border-[#3C4043] text-[#5F6368]">
            Esc
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 space-y-2">
          {actions.length > 0 && (
            <div>
              <p className="px-3 py-1 text-[11px] font-medium text-[#5F6368] dark:text-[#9AA0A6]">
                Quick Actions
              </p>
              {actions.map((action) => {
                const Icon = action.icon;
                return (
                  <button
                    key={action.id}
                    onClick={() => {
                      action.run();
                      onClose();
                    }}
                    className="w-full px-3 py-2 text-left text-sm rounded-xl flex items-center gap-3 hover:bg-[#EDF2FC] dark:hover:bg-[#004A77]/40"
                  >
                    <Icon className="w-4 h-4 text-[#0B57D0] dark:text-[#A8C7FA] shrink-0" />
                    <span>{action.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {matchedFiles.length > 0 && (
            <div>
              <p className="px-3 py-1 text-[11px] font-medium text-[#5F6368] dark:text-[#9AA0A6]">
                Files
              </p>
              {matchedFiles.map((file) => (
                <button
                  key={file.id}
                  onClick={() => {
                    onOpenFile(file.id);
                    onClose();
                  }}
                  className="w-full px-3 py-2 text-left text-sm rounded-xl flex items-center gap-3 hover:bg-[#EDF2FC] dark:hover:bg-[#004A77]/40"
                >
                  <FileText className="w-4 h-4 text-[#5F6368] shrink-0" />
                  <span className="truncate">{file.name}</span>
                </button>
              ))}
            </div>
          )}

          {actions.length === 0 && matchedFiles.length === 0 && (
            <p className="py-6 text-center text-xs text-[#5F6368]">No matching actions or files.</p>
          )}
        </div>
      </div>
    </div>
  );
}
