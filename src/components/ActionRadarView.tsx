import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Radar,
  CalendarClock,
  CheckCircle2,
  Circle,
  Clock,
  FileText,
  Sparkles,
  Trash2,
  Pencil,
  ExternalLink,
  AlertTriangle,
  Search,
  CheckSquare,
  Square,
  Calendar,
  Users,
  ClipboardList,
  RefreshCw,
  X,
  BookOpen,
  Download,
  CalendarPlus,
  GitCompare,
  ChevronDown,
  Flame,
} from 'lucide-react';
import {
  apiConfirmRadarTasks,
  apiDeleteRadarTask,
  apiGetRadarOverview,
  apiRecordCalendarSync,
  apiScanRadarDocument,
  apiUpdateRadarTask,
  type ActionTaskCategory,
  type ActionTaskPriority,
  type ActionTaskRecord,
  type DateConfidence,
  type ExtractionOrigin,
  type RadarCandidateTask,
  type RadarOverviewResponse,
  type RadarScanRecord,
} from '../lib/api.ts';
import {
  clearCalendarAccessToken,
  connectGoogleCalendar,
  getCalendarAccessToken,
  subscribeCalendarConnection,
} from '../lib/firebase.ts';
import { CalendarAuthExpiredError, syncTaskToGoogleCalendar } from '../lib/googleCalendar.ts';
import {
  buildCsvExport,
  buildIcsCalendar,
  buildMarkdownChecklist,
  triggerTextDownload,
} from '../lib/radarExport.ts';
import type { SourceViewerTarget } from './SourceViewerModal.tsx';
import { formatBytes, formatRelativeDate } from '../lib/format.ts';

type RadarTab = 'dashboard' | 'analyze' | 'timeline' | 'tasks';

const CATEGORY_LABELS: Record<ActionTaskCategory, string> = {
  TASK: 'Task',
  ASSIGNMENT: 'Assignment',
  DEADLINE: 'Deadline',
  MEETING: 'Meeting',
  REQUIREMENT: 'Requirement',
};

const CATEGORY_COLORS: Record<ActionTaskCategory, string> = {
  TASK: '#0B57D0',
  ASSIGNMENT: '#7B1FA2',
  DEADLINE: '#D93025',
  MEETING: '#188038',
  REQUIREMENT: '#EA8600',
};

function formatDateDisplay(iso: string | null, label: string | null, confidence: DateConfidence) {
  if (iso) {
    const dt = new Date(iso);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
    }
  }
  if (label && label.trim()) {
    return confidence === 'RELATIVE' ? `${label} (Relative)` : label;
  }
  return 'No deadline specified';
}

interface EditableCandidate extends RadarCandidateTask {
  selected: boolean;
}

export function ActionRadarView({
  initialScanFileId,
  onClearInitialScan,
  onOpenSource,
  onNotify,
}: {
  initialScanFileId?: number | null;
  onClearInitialScan?: () => void;
  onOpenSource: (target: SourceViewerTarget) => void;
  onNotify: (msg: string) => void;
}) {
  const [tab, setTab] = useState<RadarTab>('dashboard');
  const [overview, setOverview] = useState<RadarOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Analyze & Review state
  const [selectedFileId, setSelectedFileId] = useState<string>('');
  const [scanning, setScanning] = useState(false);
  const [activeScan, setActiveScan] = useState<RadarScanRecord | null>(null);
  const [editableCandidates, setEditableCandidates] = useState<EditableCandidate[]>([]);
  const [confirming, setConfirming] = useState(false);

  // Filters for Timeline & Tasks
  const [timelineCategory, setTimelineCategory] = useState<'ALL' | ActionTaskCategory>('ALL');
  const [taskSearch, setTaskSearch] = useState('');
  const [taskStatusFilter, setTaskStatusFilter] = useState<'ALL' | 'PENDING' | 'COMPLETED'>('ALL');
  const [taskCategoryFilter, setTaskCategoryFilter] = useState<'ALL' | ActionTaskCategory>('ALL');
  const [taskOriginFilter, setTaskOriginFilter] = useState<'ALL' | ExtractionOrigin>('ALL');

  // Edit task modal state
  const [editingTask, setEditingTask] = useState<ActionTaskRecord | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editCategory, setEditCategory] = useState<ActionTaskCategory>('TASK');
  const [editPriority, setEditPriority] = useState<ActionTaskPriority>('MEDIUM');
  const [editDueDate, setEditDueDate] = useState('');
  const [editDueLabel, setEditDueLabel] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Export & Google Calendar Sync state
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [calendarConnected, setCalendarConnected] = useState(false);
  const [connectingCalendar, setConnectingCalendar] = useState(false);
  const [pendingCalendarTasks, setPendingCalendarTasks] = useState<ActionTaskRecord[] | null>(null);
  const [syncingCalendar, setSyncingCalendar] = useState(false);

  useEffect(() => {
    return subscribeCalendarConnection(setCalendarConnected);
  }, []);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiGetRadarOverview();
      setOverview(data);
      setSelectedFileId((prev) =>
        prev && data.supportedFiles.some((f) => String(f.id) === prev)
          ? prev
          : data.supportedFiles[0]
            ? String(data.supportedFiles[0].id)
            : '',
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load AI Action Radar.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleAnalyzeFile = useCallback(
    async (fileIdNum: number) => {
      setScanning(true);
      setError(null);
      setActiveScan(null);
      setEditableCandidates([]);
      setTab('analyze');
      try {
        const res = await apiScanRadarDocument(fileIdNum);
        setActiveScan(res.scan);
        setEditableCandidates(
          res.scan.candidateTasks.map((c) => ({
            ...c,
            // Never pre-select duplicates so user cannot accidentally save duplicates
            selected: !c.isDuplicate,
          })),
        );
        await loadOverview();
        onNotify(
          `Analyzed ${res.scan.fileName}: found ${res.scan.candidateTasks.length} actionable item(s) for review`,
        );
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'AI document analysis failed.');
      } finally {
        setScanning(false);
      }
    },
    [loadOverview, onNotify],
  );

  // Support jumping directly from Drive Inspector ("Analyze with Action Radar")
  useEffect(() => {
    if (initialScanFileId && !scanning) {
      setSelectedFileId(String(initialScanFileId));
      onClearInitialScan?.();
      void handleAnalyzeFile(initialScanFileId);
    }
  }, [initialScanFileId, onClearInitialScan, handleAnalyzeFile, scanning]);

  const handleConfirmSelected = async () => {
    if (!activeScan) return;
    const chosen = editableCandidates.filter((c) => c.selected);
    if (chosen.length === 0) {
      setError('Select at least one extracted task to save.');
      return;
    }
    setConfirming(true);
    setError(null);
    try {
      const res = await apiConfirmRadarTasks({
        scanId: activeScan.id,
        tasks: chosen.map((c) => ({
          title: c.title,
          description: c.description,
          category: c.category,
          priority: c.priority,
          dueDate: c.dueDate,
          dueDateLabel: c.dueDateLabel,
          dateConfidence: c.dateConfidence,
          origin: c.origin,
          sourcePageNumber: c.sourcePageNumber,
          sourceQuote: c.sourceQuote,
        })),
      });
      onNotify(
        `Saved ${res.savedCount} task(s)${
          res.skippedDuplicates > 0 ? ` · skipped ${res.skippedDuplicates} duplicate(s)` : ''
        }`,
      );
      setActiveScan(null);
      setEditableCandidates([]);
      setTab('dashboard');
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save confirmed tasks.');
    } finally {
      setConfirming(false);
    }
  };

  const handleToggleComplete = async (task: ActionTaskRecord) => {
    const nextStatus = task.status === 'COMPLETED' ? 'PENDING' : 'COMPLETED';
    try {
      await apiUpdateRadarTask(task.id, { status: nextStatus });
      await loadOverview();
      onNotify(nextStatus === 'COMPLETED' ? 'Task marked completed' : 'Task reopened');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update task.');
    }
  };

  const handleDeleteTask = async (task: ActionTaskRecord) => {
    try {
      await apiDeleteRadarTask(task.id);
      await loadOverview();
      onNotify('Task deleted');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete task.');
    }
  };

  const openEditModal = (task: ActionTaskRecord) => {
    setEditingTask(task);
    setEditTitle(task.title);
    setEditDesc(task.description);
    setEditCategory(task.category);
    setEditPriority(task.priority);
    setEditDueDate(task.dueDate ? task.dueDate.slice(0, 10) : '');
    setEditDueLabel(task.dueDateLabel ?? '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTask) return;
    setSavingEdit(true);
    try {
      await apiUpdateRadarTask(editingTask.id, {
        title: editTitle.trim(),
        description: editDesc.trim(),
        category: editCategory,
        priority: editPriority,
        dueDate: editDueDate.trim() || null,
        dueDateLabel: editDueLabel.trim() || null,
      });
      setEditingTask(null);
      await loadOverview();
      onNotify('Task updated');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save task changes.');
    } finally {
      setSavingEdit(false);
    }
  };

  // ---------------- Exports (.ics / CSV / Markdown) ----------------
  const handleExport = (kind: 'ics' | 'csv' | 'md') => {
    setExportMenuOpen(false);
    if (!overview || overview.tasks.length === 0) {
      setError('No confirmed tasks available to export yet.');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === 'ics') {
      const { content, eventCount } = buildIcsCalendar(overview.tasks);
      if (eventCount === 0) {
        setError('No tasks with exact due dates to export to a calendar (.ics) file.');
        return;
      }
      triggerTextDownload(`action-radar-deadlines-${stamp}.ics`, content, 'text/calendar');
      onNotify(`Exported ${eventCount} deadline(s) to .ics calendar file`);
    } else if (kind === 'csv') {
      const csv = buildCsvExport(overview.tasks);
      triggerTextDownload(`action-radar-tasks-${stamp}.csv`, csv, 'text/csv');
      onNotify(`Exported ${overview.tasks.length} task(s) to CSV`);
    } else {
      const md = buildMarkdownChecklist(overview.tasks);
      triggerTextDownload(`action-radar-checklist-${stamp}.md`, md, 'text/markdown');
      onNotify(`Exported ${overview.tasks.length} task(s) as Markdown checklist`);
    }
  };

  // ---------------- Google Calendar Sync (Explicit Confirmation Required) ----------------
  const handleConnectCalendar = async () => {
    setConnectingCalendar(true);
    setError(null);
    try {
      await connectGoogleCalendar();
      onNotify('Google Calendar connected. You can now review and sync deadlines.');
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Google Calendar connection was cancelled or blocked. Please allow pop-ups and try again.',
      );
    } finally {
      setConnectingCalendar(false);
    }
  };

  const requestCalendarSync = (tasksToSync: ActionTaskRecord[]) => {
    const eligible = tasksToSync.filter((t) => Boolean(t.dueDate));
    if (eligible.length === 0) {
      setError('Only tasks with an exact due date can be synced to Google Calendar.');
      return;
    }
    setError(null);
    setPendingCalendarTasks(eligible);
  };

  const handleConfirmCalendarSync = async () => {
    if (!pendingCalendarTasks || pendingCalendarTasks.length === 0) return;
    setSyncingCalendar(true);
    setError(null);
    try {
      let token = getCalendarAccessToken();
      if (!token) {
        token = await connectGoogleCalendar();
      }
      let syncedCount = 0;
      for (const task of pendingCalendarTasks) {
        const result = await syncTaskToGoogleCalendar(token, task);
        await apiRecordCalendarSync(task.id, {
          eventId: result.eventId,
          htmlLink: result.htmlLink,
        });
        syncedCount += 1;
      }
      setPendingCalendarTasks(null);
      await loadOverview();
      onNotify(`Synced ${syncedCount} event(s) to your Google Calendar`);
    } catch (err: unknown) {
      if (err instanceof CalendarAuthExpiredError) {
        clearCalendarAccessToken();
        setError('Google Calendar permission expired. Click "Connect Calendar" to reconnect and try again.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to sync tasks to Google Calendar.');
      }
    } finally {
      setSyncingCalendar(false);
    }
  };

  const filteredTasks = useMemo(() => {
    if (!overview) return [];
    const q = taskSearch.trim().toLowerCase();
    return overview.tasks.filter((t) => {
      if (taskStatusFilter !== 'ALL' && t.status !== taskStatusFilter) return false;
      if (taskCategoryFilter !== 'ALL' && t.category !== taskCategoryFilter) return false;
      if (taskOriginFilter !== 'ALL' && t.origin !== taskOriginFilter) return false;
      if (
        q &&
        !t.title.toLowerCase().includes(q) &&
        !t.description.toLowerCase().includes(q) &&
        !t.sourceFileName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [overview, taskSearch, taskStatusFilter, taskCategoryFilter, taskOriginFilter]);

  const timelineGroups = useMemo(() => {
    if (!overview) return { overdue: [], dueSoon: [], upcoming: [], undated: [] };
    const scoped = overview.tasks.filter(
      (t) =>
        t.status === 'PENDING' &&
        (timelineCategory === 'ALL' || t.category === timelineCategory),
    );
    return {
      overdue: scoped.filter((t) => t.deadlineBucket === 'OVERDUE'),
      dueSoon: scoped.filter((t) => t.deadlineBucket === 'DUE_SOON'),
      upcoming: scoped.filter((t) => t.deadlineBucket === 'UPCOMING'),
      undated: scoped.filter((t) => t.deadlineBucket === 'UNDATED'),
    };
  }, [overview, timelineCategory]);

  // SVG Donut chart geometry
  const metrics = overview?.metrics;
  const totalForRing = metrics ? metrics.pendingCount + metrics.completedCount : 0;
  const completedRatio = totalForRing > 0 && metrics ? metrics.completedCount / totalForRing : 0;
  const ringRadius = 42;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const completedStroke = completedRatio * ringCircumference;

  return (
    <div className="max-w-6xl mx-auto p-5 lg:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#D3E3FD] dark:bg-[#004A77] flex items-center justify-center text-[#0B57D0] dark:text-[#C2E7FF]">
              <Radar className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-[22px] font-normal tracking-tight text-[#1F1F1F] dark:text-[#E3E3E3]">
                AI Action Radar
              </h1>
              <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6]">
                Turn Your Documents Into Actionable Intelligence.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Export Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setExportMenuOpen((o) => !o)}
              disabled={!overview || overview.tasks.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043] hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] disabled:opacity-50 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export
              <ChevronDown className="w-3 h-3" />
            </button>
            {exportMenuOpen && (
              <div
                className="absolute right-0 mt-1.5 w-48 z-30 bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-xl shadow-lg py-1 text-xs"
                onMouseLeave={() => setExportMenuOpen(false)}
              >
                <button
                  type="button"
                  onClick={() => handleExport('ics')}
                  className="w-full text-left px-3.5 py-2 hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]"
                >
                  Calendar (.ics)
                </button>
                <button
                  type="button"
                  onClick={() => handleExport('csv')}
                  className="w-full text-left px-3.5 py-2 hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]"
                >
                  Spreadsheet (CSV)
                </button>
                <button
                  type="button"
                  onClick={() => handleExport('md')}
                  className="w-full text-left px-3.5 py-2 hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]"
                >
                  Checklist (Markdown)
                </button>
              </div>
            )}
          </div>

          {/* Google Calendar Sync */}
          {calendarConnected ? (
            <button
              type="button"
              onClick={() =>
                requestCalendarSync(
                  (overview?.tasks ?? []).filter((t) => t.status === 'PENDING' && Boolean(t.dueDate)),
                )
              }
              disabled={
                !overview ||
                overview.tasks.filter((t) => t.status === 'PENDING' && Boolean(t.dueDate)).length === 0
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-full border border-[#188038]/40 text-[#188038] dark:text-[#81C995] hover:bg-[#E6F4EA] dark:hover:bg-[#188038]/15 disabled:opacity-50 whitespace-nowrap"
            >
              <CalendarPlus className="w-3.5 h-3.5" />
              Sync Calendar
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleConnectCalendar()}
              disabled={connectingCalendar}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043] hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] whitespace-nowrap"
            >
              <Calendar className="w-3.5 h-3.5 text-[#0B57D0] dark:text-[#A8C7FA]" />
              {connectingCalendar ? 'Connecting...' : 'Connect Calendar'}
            </button>
          )}

          <button
            onClick={() => void loadOverview()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043] hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            onClick={() => setTab('analyze')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white transition-colors whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Analyze Document
          </button>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#E1E5EA] dark:border-[#3C4043] pb-3">
        {(
          [
            { id: 'dashboard', label: 'Dashboard', icon: Radar },
            { id: 'analyze', label: 'Analyze & Confirm', icon: Sparkles },
            { id: 'timeline', label: 'Smart Timeline', icon: CalendarClock },
            {
              id: 'tasks',
              label: `All Tasks (${metrics?.totalTasks ?? 0})`,
              icon: ClipboardList,
            },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-full transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[#C2E7FF] dark:bg-[#004A77] text-[#041E49] dark:text-[#C2E7FF]'
                  : 'text-[#444746] dark:text-[#C4C7C5] hover:bg-[#E9EEF6] dark:hover:bg-[#28292A]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-[#FCE8E6] dark:bg-[#601410]/40 border border-[#F2B8B5] dark:border-[#8C1D18] text-xs text-[#B3261E] dark:text-[#F2B8B5] flex items-center justify-between gap-2">
          <span>{error}</span>
          <button onClick={() => setError(null)} aria-label="Dismiss error">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {loading && !overview && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 animate-pulse">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div key={n} className="h-24 rounded-2xl bg-[#F0F4F9] dark:bg-[#28292A]" />
          ))}
        </div>
      )}

      {/* ==================== TAB 1: DASHBOARD ==================== */}
      {overview && tab === 'dashboard' && (
        <div className="space-y-6">
          {/* 6 KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
            {[
              {
                label: 'Upcoming Tasks',
                value: overview.metrics.upcomingCount,
                sub: `${overview.metrics.dueSoonCount} due in 7d`,
                color: 'text-[#0B57D0] dark:text-[#A8C7FA]',
              },
              {
                label: 'Pending Tasks',
                value: overview.metrics.pendingCount,
                sub: `${overview.metrics.undatedCount} undated`,
                color: 'text-[#1F1F1F] dark:text-[#E3E3E3]',
              },
              {
                label: 'Completed Tasks',
                value: overview.metrics.completedCount,
                sub: `${Math.round(completedRatio * 100)}% done`,
                color: 'text-[#188038] dark:text-[#81C995]',
              },
              {
                label: 'Upcoming Deadlines',
                value: overview.metrics.upcomingDeadlinesCount,
                sub:
                  overview.metrics.overdueCount > 0
                    ? `${overview.metrics.overdueCount} overdue`
                    : 'All on track',
                color:
                  overview.metrics.overdueCount > 0
                    ? 'text-[#D93025] dark:text-[#F2B8B5]'
                    : 'text-[#0B57D0] dark:text-[#A8C7FA]',
              },
              {
                label: 'Important Dates',
                value: overview.metrics.importantDatesCount,
                sub: 'From scanned docs',
                color: 'text-[#7B1FA2] dark:text-[#D7AEFB]',
              },
              {
                label: 'AI Discoveries',
                value: overview.metrics.scansCount,
                sub: `${overview.metrics.factCount} facts · ${overview.metrics.suggestionCount} tips`,
                color: 'text-[#EA8600] dark:text-[#FDD663]',
              },
            ].map((card) => (
              <div
                key={card.label}
                className="bg-[#F8FAFD] dark:bg-[#131314] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-4 space-y-1"
              >
                <p className="text-[11px] font-medium text-[#5F6368] dark:text-[#9AA0A6]">
                  {card.label}
                </p>
                <p className={`text-2xl font-semibold font-mono tabular-nums ${card.color}`}>
                  {card.value}
                </p>
                <p className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6] truncate">
                  {card.sub}
                </p>
              </div>
            ))}
          </div>

          {/* Charts Row */}
          <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
            {/* Completion Progress Donut Chart */}
            <div className="lg:col-span-2 bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 flex items-center gap-5">
              <svg viewBox="0 0 110 110" className="w-28 h-28 shrink-0">
                <circle
                  cx="55"
                  cy="55"
                  r={ringRadius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="12"
                  className="text-[#E9EEF6] dark:text-[#2A2D31]"
                />
                <circle
                  cx="55"
                  cy="55"
                  r={ringRadius}
                  fill="none"
                  stroke="#0B57D0"
                  strokeWidth="12"
                  strokeLinecap="round"
                  strokeDasharray={`${completedStroke} ${ringCircumference}`}
                  transform="rotate(-90 55 55)"
                />
                <text
                  x="55"
                  y="53"
                  textAnchor="middle"
                  className="fill-[#1F1F1F] dark:fill-[#E3E3E3] text-lg font-semibold font-mono"
                >
                  {Math.round(completedRatio * 100)}%
                </text>
                <text
                  x="55"
                  y="68"
                  textAnchor="middle"
                  className="fill-[#5F6368] dark:fill-[#9AA0A6] text-[9px]"
                >
                  completed
                </text>
              </svg>
              <div className="space-y-2 min-w-0">
                <h2 className="text-sm font-medium">Action Completion</h2>
                <div className="space-y-1 text-xs text-[#444746] dark:text-[#C4C7C5]">
                  <p className="tabular-nums">
                    <span className="inline-block w-2 h-2 rounded-full bg-[#0B57D0] mr-2" />
                    {overview.metrics.completedCount} completed
                  </p>
                  <p className="tabular-nums">
                    <span className="inline-block w-2 h-2 rounded-full bg-[#E9EEF6] dark:bg-[#5F6368] mr-2" />
                    {overview.metrics.pendingCount} pending
                  </p>
                  <p className="tabular-nums">
                    <span className="inline-block w-2 h-2 rounded-full bg-[#D93025] mr-2" />
                    {overview.metrics.overdueCount} overdue
                  </p>
                </div>
              </div>
            </div>

            {/* Category Breakdown Bar Chart */}
            <div className="lg:col-span-3 bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium">Extracted Items by Category</h2>
                <span className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6] tabular-nums">
                  {overview.metrics.totalTasks} saved total
                </span>
              </div>
              <div className="space-y-2.5">
                {overview.categoryCounts.map((row) => {
                  const maxVal = Math.max(
                    1,
                    ...overview.categoryCounts.map((c) => c.total),
                  );
                  const pct = Math.round((row.total / maxVal) * 100);
                  return (
                    <div key={row.category} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-medium">{CATEGORY_LABELS[row.category]}</span>
                        <span className="font-mono tabular-nums text-[#5F6368] dark:text-[#9AA0A6]">
                          {row.total} ({row.completed} done)
                        </span>
                      </div>
                      <div className="h-2 bg-[#E9EEF6] dark:bg-[#2A2D31] rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${row.total === 0 ? 0 : Math.max(6, pct)}%`,
                            backgroundColor: CATEGORY_COLORS[row.category],
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Cross-Document Conflicts & Overload Alerts */}
          {(overview.conflicts.length > 0 || overview.overloadWeeks.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {overview.conflicts.length > 0 && (
                <section className="bg-[#FCE8E6]/60 dark:bg-[#601410]/25 border border-[#F2B8B5] dark:border-[#8C1D18] rounded-2xl p-5 space-y-3">
                  <h2 className="text-sm font-semibold text-[#B3261E] dark:text-[#F2B8B5] flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    Cross-Document Date Conflicts ({overview.conflicts.length})
                  </h2>
                  <ul className="space-y-2.5">
                    {overview.conflicts.slice(0, 4).map((conflict) => (
                      <li
                        key={conflict.id}
                        className="p-3 rounded-xl bg-white/80 dark:bg-[#1E1F20] border border-[#F2B8B5]/60 dark:border-[#8C1D18]/60 text-xs space-y-1.5"
                      >
                        <p className="font-medium text-[#1F1F1F] dark:text-[#E3E3E3]">
                          {conflict.title}
                        </p>
                        <p className="text-[#5F6368] dark:text-[#C4C7C5]">{conflict.summary}</p>
                        <div className="flex flex-wrap gap-3 pt-0.5">
                          {conflict.entries.map((entry) =>
                            entry.fileId ? (
                              <button
                                key={entry.taskId}
                                type="button"
                                onClick={() =>
                                  onOpenSource({
                                    fileId: entry.fileId!,
                                    fileName: entry.sourceFileName,
                                    pageNumber: entry.sourcePageNumber,
                                  })
                                }
                                className="text-[11px] font-mono text-[#0B57D0] dark:text-[#A8C7FA] hover:underline"
                              >
                                {entry.sourceFileName} ({entry.dueDate})
                              </button>
                            ) : (
                              <span key={entry.taskId} className="text-[11px] font-mono">
                                {entry.sourceFileName} ({entry.dueDate})
                              </span>
                            ),
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {overview.overloadWeeks.length > 0 && (
                <section className="bg-[#FEF7E0]/70 dark:bg-[#5C3B00]/25 border border-[#FDD663] dark:border-[#B06000] rounded-2xl p-5 space-y-3">
                  <h2 className="text-sm font-semibold text-[#8A4D00] dark:text-[#FDD663] flex items-center gap-2">
                    <Flame className="w-4 h-4 shrink-0" />
                    Deadline Overload Weeks ({overview.overloadWeeks.length})
                  </h2>
                  <ul className="space-y-2.5">
                    {overview.overloadWeeks.slice(0, 4).map((wk) => (
                      <li
                        key={wk.weekStart}
                        className="p-3 rounded-xl bg-white/80 dark:bg-[#1E1F20] border border-[#FDD663]/60 dark:border-[#B06000]/60 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">{wk.label}</span>
                          <span className="font-mono tabular-nums text-[11px] text-[#B06000] dark:text-[#FDD663]">
                            {wk.taskCount} due
                            {wk.highPriorityCount > 0 ? ` · ${wk.highPriorityCount} high` : ''}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#5F6368] dark:text-[#C4C7C5] line-clamp-2">
                          {wk.tasks.map((t) => t.title).join(' · ')}
                        </p>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}

          {/* Empty Onboarding Callout */}
          {overview.metrics.totalTasks === 0 && overview.recentDiscoveries.length === 0 && (
            <div className="bg-[#F8FAFD] dark:bg-[#131314] border border-dashed border-[#C4C7C5] dark:border-[#5F6368] rounded-2xl p-8 text-center space-y-3">
              <Radar className="w-8 h-8 mx-auto text-[#0B57D0] dark:text-[#A8C7FA]" />
              <h2 className="text-base font-medium">No documents scanned yet</h2>
              <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6] max-w-md mx-auto leading-relaxed">
                AI Action Radar extracts only real tasks, assignments, deadlines, meetings, and requirements from your Drive PDFs and text files—and asks for your confirmation before saving anything.
              </p>
              <button
                onClick={() => setTab('analyze')}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Scan Your First Document
              </button>
            </div>
          )}

          {/* Action Lists & Discoveries */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Upcoming Tasks & Deadlines */}
            <section className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium flex items-center gap-2">
                  <CalendarClock className="w-4 h-4 text-[#0B57D0] dark:text-[#A8C7FA]" />
                  Upcoming Deadlines & Tasks
                </h2>
                <button
                  onClick={() => setTab('timeline')}
                  className="text-xs text-[#0B57D0] dark:text-[#A8C7FA] hover:underline"
                >
                  View timeline
                </button>
              </div>
              {overview.upcomingTasks.length === 0 ? (
                <p className="text-xs text-[#5F6368] py-4">No upcoming dated tasks yet.</p>
              ) : (
                <ul className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043]">
                  {overview.upcomingTasks.map((task) => (
                    <li key={task.id} className="py-2.5 flex items-start gap-2.5">
                      <button
                        onClick={() => void handleToggleComplete(task)}
                        className="mt-0.5 text-[#5F6368] hover:text-[#0B57D0]"
                        aria-label="Toggle task complete"
                      >
                        {task.status === 'COMPLETED' ? (
                          <CheckCircle2 className="w-4 h-4 text-[#188038]" />
                        ) : (
                          <Circle className="w-4 h-4" />
                        )}
                      </button>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="text-xs font-medium truncate">{task.title}</p>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#5F6368] dark:text-[#9AA0A6]">
                          <span
                            className={
                              task.deadlineBucket === 'OVERDUE'
                                ? 'text-[#D93025] font-medium'
                                : task.deadlineBucket === 'DUE_SOON'
                                  ? 'text-[#EA8600] font-medium'
                                  : ''
                            }
                          >
                            {formatDateDisplay(
                              task.dueDate,
                              task.dueDateLabel,
                              task.dateConfidence,
                            )}
                          </span>
                          <span>·</span>
                          {task.fileId ? (
                            <button
                              onClick={() =>
                                onOpenSource({
                                  fileId: task.fileId!,
                                  fileName: task.sourceFileName,
                                  pageNumber: task.sourcePageNumber,
                                  quote: task.sourceQuote,
                                })
                              }
                              className="text-[#0B57D0] dark:text-[#A8C7FA] hover:underline truncate max-w-[180px]"
                            >
                              {task.sourceFileName}
                              {task.sourcePageNumber ? ` p.${task.sourcePageNumber}` : ''}
                            </button>
                          ) : (
                            <span>{task.sourceFileName}</span>
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Important Dates */}
            <section className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 space-y-3">
              <h2 className="text-sm font-medium flex items-center gap-2">
                <Calendar className="w-4 h-4 text-[#7B1FA2] dark:text-[#D7AEFB]" />
                Important Dates
              </h2>
              {overview.importantDates.length === 0 ? (
                <p className="text-xs text-[#5F6368] py-4">
                  Dates extracted from scanned documents will appear here.
                </p>
              ) : (
                <ul className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043]">
                  {overview.importantDates.slice(0, 6).map((d) => (
                    <li key={d.id} className="py-2.5 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs font-medium truncate">{d.label}</p>
                        <button
                          onClick={() =>
                            onOpenSource({
                              fileId: d.fileId,
                              fileName: d.fileName,
                              pageNumber: d.pageNumber,
                              quote: d.quote,
                            })
                          }
                          className="text-[11px] text-[#0B57D0] dark:text-[#A8C7FA] hover:underline"
                        >
                          {d.fileName}
                          {d.pageNumber ? ` · p.${d.pageNumber}` : ''}
                        </button>
                      </div>
                      <span className="text-[11px] font-mono tabular-nums whitespace-nowrap text-[#444746] dark:text-[#C4C7C5]">
                        {formatDateDisplay(d.date, d.dateLabel, d.confidence)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Recent AI Discoveries */}
          {overview.recentDiscoveries.length > 0 && (
            <section className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 space-y-3">
              <h2 className="text-sm font-medium flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#EA8600]" />
                Recent AI Discoveries
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {overview.recentDiscoveries.slice(0, 6).map((scan) => (
                  <div
                    key={scan.id}
                    className="p-4 rounded-xl bg-[#F8FAFD] dark:bg-[#131314] border border-[#E1E5EA] dark:border-[#3C4043] space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        onClick={() =>
                          onOpenSource({ fileId: scan.fileId, fileName: scan.fileName })
                        }
                        className="text-xs font-semibold text-[#0B57D0] dark:text-[#A8C7FA] hover:underline truncate"
                      >
                        {scan.fileName}
                      </button>
                      <span className="text-[11px] text-[#5F6368] whitespace-nowrap tabular-nums">
                        {formatRelativeDate(scan.createdAt)}
                      </span>
                    </div>
                    <p className="text-xs text-[#444746] dark:text-[#C4C7C5] line-clamp-2">
                      {scan.summary}
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[#5F6368] dark:text-[#9AA0A6] tabular-nums">
                      <span>
                        {scan.tasksFound} tasks · {scan.datesFound} dates · {scan.meetingsFound}{' '}
                        meetings · {scan.requirementsFound} reqs
                      </span>
                      {scan.status === 'PREVIEW' && scan.pendingCandidates && (
                        <button
                          onClick={() => {
                            setActiveScan({
                              id: scan.id,
                              fileId: scan.fileId,
                              fileName: scan.fileName,
                              summary: scan.summary,
                              importantDates: scan.importantDates,
                              meetings: scan.meetings,
                              requirements: scan.requirements,
                              candidateTasks: scan.pendingCandidates!,
                              scanDiff: scan.scanDiff ?? null,
                              status: scan.status,
                              model: 'gemini-helium',
                              createdAt: scan.createdAt,
                            });
                            setEditableCandidates(
                              scan.pendingCandidates!.map((c) => ({
                                ...c,
                                selected: !c.isDuplicate,
                              })),
                            );
                            setTab('analyze');
                          }}
                          className="text-[#0B57D0] dark:text-[#A8C7FA] font-medium hover:underline"
                        >
                          Review & Confirm →
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* ==================== TAB 2: ANALYZE & CONFIRM ==================== */}
      {overview && tab === 'analyze' && (
        <div className="space-y-5">
          <div className="bg-[#F8FAFD] dark:bg-[#131314] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 space-y-4">
            <div>
              <h2 className="text-sm font-medium">Analyze a Google Drive Document</h2>
              <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6] mt-0.5">
                Reads real PDF pages (multimodal) and text files via Gemini, separates Document Facts from AI Suggestions, detects duplicates, and asks your confirmation before saving. Zero-knowledge encrypted files are strictly excluded.
              </p>
            </div>
            {overview.supportedFiles.length === 0 ? (
              <p className="text-xs text-[#5F6368]">
                No unencrypted PDF or text documents found in your Drive yet. Upload a PDF, Markdown, TXT, JSON, or CSV file first.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2.5">
                <select
                  value={selectedFileId}
                  onChange={(e) => setSelectedFileId(e.target.value)}
                  className="flex-1 min-w-[240px] px-4 py-2.5 text-sm rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20]"
                >
                  {overview.supportedFiles.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name} ({f.isPdf ? 'PDF' : 'Text'} · {formatBytes(f.sizeBytes)})
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => selectedFileId && void handleAnalyzeFile(Number(selectedFileId))}
                  disabled={!selectedFileId || scanning}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white disabled:opacity-50 whitespace-nowrap"
                >
                  <Sparkles className={`w-4 h-4 ${scanning ? 'animate-pulse' : ''}`} />
                  {scanning ? 'Extracting with AI...' : 'Run Action Radar'}
                </button>
              </div>
            )}
          </div>

          {scanning && (
            <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-8 text-center space-y-2">
              <Radar className="w-7 h-7 mx-auto text-[#0B57D0] animate-spin" />
              <p className="text-sm font-medium">Scanning document pages & verifying dates...</p>
              <p className="text-xs text-[#5F6368]">
                Extracting assignments, deadlines, meetings, and requirements with verbatim quotes.
              </p>
            </div>
          )}

          {activeScan && !scanning && (
            <div className="space-y-5">
              {/* Summary Banner */}
              <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-[#0B57D0]" />
                    Extraction Preview: {activeScan.fileName}
                  </h3>
                  <button
                    onClick={() =>
                      onOpenSource({
                        fileId: activeScan.fileId,
                        fileName: activeScan.fileName,
                      })
                    }
                    className="inline-flex items-center gap-1 text-xs text-[#0B57D0] dark:text-[#A8C7FA] hover:underline"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Original Document
                  </button>
                </div>
                <p className="text-xs text-[#444746] dark:text-[#C4C7C5] leading-relaxed">
                  {activeScan.summary}
                </p>
              </div>

              {/* Version-Aware Re-Scan Diff */}
              {activeScan.scanDiff && (
                <div className="bg-[#F8FAFD] dark:bg-[#131314] border border-[#A8C7FA] dark:border-[#0B57D0]/50 rounded-2xl p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold flex items-center gap-2 text-[#041E49] dark:text-[#D3E3FD]">
                      <GitCompare className="w-4 h-4 text-[#0B57D0] dark:text-[#A8C7FA]" />
                      Changes Since Previous Scan
                      {activeScan.scanDiff.isNewFileVersion && (
                        <span className="text-[11px] font-normal text-[#0B57D0] dark:text-[#A8C7FA]">
                          (New document version)
                        </span>
                      )}
                    </h3>
                    <span className="text-[11px] text-[#5F6368] tabular-nums">
                      vs {formatRelativeDate(activeScan.scanDiff.previousScanDate)} ·{' '}
                      {activeScan.scanDiff.unchangedCount} unchanged
                    </span>
                  </div>

                  {activeScan.scanDiff.added.length === 0 &&
                  activeScan.scanDiff.removed.length === 0 &&
                  activeScan.scanDiff.dateChanged.length === 0 ? (
                    <p className="text-xs text-[#5F6368]">
                      No task or deadline changes detected compared to the previous scan.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                      <div className="p-3 rounded-xl bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] space-y-1.5">
                        <p className="font-semibold text-[#188038] dark:text-[#81C995]">
                          Added ({activeScan.scanDiff.added.length})
                        </p>
                        {activeScan.scanDiff.added.length === 0 ? (
                          <p className="text-[11px] text-[#5F6368]">None</p>
                        ) : (
                          activeScan.scanDiff.added.map((a, i) => (
                            <p key={i} className="text-[11px]">
                              + {a.title}
                              {a.dueDate ? ` (${a.dueDate})` : ''}
                            </p>
                          ))
                        )}
                      </div>

                      <div className="p-3 rounded-xl bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] space-y-1.5">
                        <p className="font-semibold text-[#B06000] dark:text-[#FDD663]">
                          Moved Dates ({activeScan.scanDiff.dateChanged.length})
                        </p>
                        {activeScan.scanDiff.dateChanged.length === 0 ? (
                          <p className="text-[11px] text-[#5F6368]">None</p>
                        ) : (
                          activeScan.scanDiff.dateChanged.map((c, i) => (
                            <p key={i} className="text-[11px] tabular-nums">
                              {c.title}:{' '}
                              <span className="line-through text-[#5F6368]">
                                {c.oldDueDate ?? 'Undated'}
                              </span>{' '}
                              → <span className="font-medium">{c.newDueDate ?? 'Undated'}</span>
                            </p>
                          ))
                        )}
                      </div>

                      <div className="p-3 rounded-xl bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] space-y-1.5">
                        <p className="font-semibold text-[#B3261E] dark:text-[#F2B8B5]">
                          Removed ({activeScan.scanDiff.removed.length})
                        </p>
                        {activeScan.scanDiff.removed.length === 0 ? (
                          <p className="text-[11px] text-[#5F6368]">None</p>
                        ) : (
                          activeScan.scanDiff.removed.map((r, i) => (
                            <p key={i} className="text-[11px]">
                              − {r.title}
                              {r.dueDate ? ` (${r.dueDate})` : ''}
                            </p>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Candidate Tasks requiring confirmation */}
              <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold">
                      Review & Confirm Tasks ({editableCandidates.filter((c) => c.selected).length} selected)
                    </h3>
                    <p className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6]">
                      Nothing is saved until you confirm. Duplicate items are unchecked automatically.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        setActiveScan(null);
                        setEditableCandidates([]);
                      }}
                      className="px-4 py-2 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043]"
                    >
                      Discard
                    </button>
                    <button
                      onClick={() => void handleConfirmSelected()}
                      disabled={confirming || editableCandidates.filter((c) => c.selected).length === 0}
                      className="px-5 py-2 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white disabled:opacity-50"
                    >
                      {confirming ? 'Saving...' : 'Confirm & Save Selected'}
                    </button>
                  </div>
                </div>

                {editableCandidates.length === 0 ? (
                  <p className="text-xs text-[#5F6368] py-6 text-center">
                    No actionable tasks were explicitly found in this document.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {editableCandidates.map((c, idx) => (
                      <div
                        key={c.tempId}
                        className={`p-4 rounded-xl border transition-colors space-y-2.5 ${
                          c.selected
                            ? 'bg-[#F8FAFD] dark:bg-[#131314] border-[#0B57D0]/40'
                            : 'bg-white dark:bg-[#1E1F20] border-[#E1E5EA] dark:border-[#3C4043] opacity-75'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <button
                            type="button"
                            onClick={() =>
                              setEditableCandidates((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, selected: !item.selected } : item,
                                ),
                              )
                            }
                            className="mt-1 text-[#0B57D0] dark:text-[#A8C7FA] shrink-0"
                            aria-label="Select task"
                          >
                            {c.selected ? (
                              <CheckSquare className="w-4 h-4" />
                            ) : (
                              <Square className="w-4 h-4 text-[#5F6368]" />
                            )}
                          </button>

                          <div className="flex-1 min-w-0 space-y-2">
                            <div className="flex flex-wrap items-center gap-2 text-[11px]">
                              <span className="font-semibold text-[#1F1F1F] dark:text-[#E3E3E3]">
                                {c.origin === 'DOCUMENT_FACT'
                                  ? 'Document Fact'
                                  : 'AI Suggestion'}
                              </span>
                              <span className="text-[#5F6368]">·</span>
                              <span style={{ color: CATEGORY_COLORS[c.category] }} className="font-medium">
                                {CATEGORY_LABELS[c.category]}
                              </span>
                              <span className="text-[#5F6368]">·</span>
                              <span className="text-[#5F6368]">{c.priority} priority</span>
                              {c.isDuplicate && (
                                <span className="inline-flex items-center gap-1 text-[#C26401] font-medium">
                                  <AlertTriangle className="w-3 h-3" />
                                  Possible duplicate already saved
                                </span>
                              )}
                            </div>

                            <input
                              type="text"
                              value={c.title}
                              onChange={(e) =>
                                setEditableCandidates((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, title: e.target.value } : item,
                                  ),
                                )
                              }
                              className="w-full px-3 py-1.5 text-sm font-medium rounded-lg border border-[#E1E5EA] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20]"
                            />

                            <textarea
                              rows={2}
                              value={c.description}
                              onChange={(e) =>
                                setEditableCandidates((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, description: e.target.value } : item,
                                  ),
                                )
                              }
                              className="w-full px-3 py-1.5 text-xs rounded-lg border border-[#E1E5EA] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20]"
                            />

                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5F6368] dark:text-[#9AA0A6]">
                              <div className="flex flex-wrap items-center gap-3">
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="w-3 h-3" />
                                  {formatDateDisplay(
                                    c.dueDate,
                                    c.dueDateLabel,
                                    c.dateConfidence,
                                  )}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenSource({
                                      fileId: activeScan.fileId,
                                      fileName: activeScan.fileName,
                                      pageNumber: c.sourcePageNumber,
                                      quote: c.sourceQuote,
                                    })
                                  }
                                  className="text-[#0B57D0] dark:text-[#A8C7FA] hover:underline"
                                >
                                  {activeScan.fileName}
                                  {c.sourcePageNumber ? ` · Page ${c.sourcePageNumber}` : ''}
                                </button>
                              </div>
                            </div>

                            {c.sourceQuote && (
                              <p className="text-[11px] italic text-[#444746] dark:text-[#C4C7C5] border-l-2 border-[#0B57D0]/40 pl-2.5">
                                “{c.sourceQuote}”
                              </p>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Meetings & Requirements side by side */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-medium flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#188038]" />
                    Meetings Found ({activeScan.meetings.length})
                  </h3>
                  {activeScan.meetings.length === 0 ? (
                    <p className="text-xs text-[#5F6368]">No meetings explicitly mentioned.</p>
                  ) : (
                    <ul className="space-y-2.5 text-xs">
                      {activeScan.meetings.map((m, i) => (
                        <li
                          key={i}
                          className="p-3 rounded-xl bg-[#F8FAFD] dark:bg-[#131314] border border-[#E1E5EA] dark:border-[#3C4043] space-y-1"
                        >
                          <p className="font-medium">{m.title}</p>
                          <p className="text-[#5F6368] tabular-nums">{m.dateLabel}</p>
                          {m.participants.length > 0 && (
                            <p className="text-[11px] text-[#5F6368]">
                              Participants: {m.participants.join(', ')}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-medium flex items-center gap-2">
                    <ClipboardList className="w-4 h-4 text-[#EA8600]" />
                    Project Requirements ({activeScan.requirements.length})
                  </h3>
                  {activeScan.requirements.length === 0 ? (
                    <p className="text-xs text-[#5F6368]">No project requirements found.</p>
                  ) : (
                    <ul className="space-y-2.5 text-xs">
                      {activeScan.requirements.map((r, i) => (
                        <li
                          key={i}
                          className="p-3 rounded-xl bg-[#F8FAFD] dark:bg-[#131314] border border-[#E1E5EA] dark:border-[#3C4043] space-y-1"
                        >
                          <p className="font-medium">{r.requirement}</p>
                          <p className="text-[11px] text-[#5F6368]">
                            {r.origin === 'DOCUMENT_FACT' ? 'Document Fact' : 'AI Suggestion'} ·{' '}
                            {r.priority}
                            {r.pageNumber ? ` · Page ${r.pageNumber}` : ''}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 3: SMART TIMELINE ==================== */}
      {overview && tab === 'timeline' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['ALL', 'TASK', 'ASSIGNMENT', 'DEADLINE', 'MEETING', 'REQUIREMENT'] as const).map(
              (cat) => (
                <button
                  key={cat}
                  onClick={() => setTimelineCategory(cat)}
                  className={`px-3.5 py-1.5 text-xs font-medium rounded-full border transition-colors ${
                    timelineCategory === cat
                      ? 'bg-[#C2E7FF] dark:bg-[#004A77] border-[#0B57D0]/40 text-[#041E49] dark:text-[#C2E7FF]'
                      : 'border-[#DADCE0] dark:border-[#3C4043] text-[#444746] dark:text-[#C4C7C5] hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]'
                  }`}
                >
                  {cat === 'ALL' ? 'All Categories' : CATEGORY_LABELS[cat]}
                </button>
              ),
            )}
          </div>

          {[
            {
              key: 'overdue',
              title: 'Overdue',
              accent: '#D93025',
              items: timelineGroups.overdue,
            },
            {
              key: 'dueSoon',
              title: 'Due Within 7 Days',
              accent: '#EA8600',
              items: timelineGroups.dueSoon,
            },
            {
              key: 'upcoming',
              title: 'Upcoming',
              accent: '#0B57D0',
              items: timelineGroups.upcoming,
            },
            {
              key: 'undated',
              title: 'Unclear / No Deadline Specified',
              accent: '#5F6368',
              items: timelineGroups.undated,
            },
          ].map((group) => (
            <section key={group.key} className="space-y-2.5">
              <h2 className="text-sm font-medium flex items-center gap-2">
                <span
                  className="w-2.5 h-2.5 rounded-full"
                  style={{ backgroundColor: group.accent }}
                />
                {group.title} ({group.items.length})
              </h2>
              {group.items.length === 0 ? (
                <p className="text-xs text-[#5F6368] pl-5">None in this window.</p>
              ) : (
                <div className="border-l-2 border-[#E1E5EA] dark:border-[#3C4043] ml-1 pl-5 space-y-3">
                  {group.items.map((task) => (
                    <div
                      key={task.id}
                      className="relative bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-4 flex items-start justify-between gap-4"
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full absolute -left-[26px] top-5 ring-4 ring-white dark:ring-[#1E1F20]"
                        style={{ backgroundColor: group.accent }}
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="font-mono tabular-nums font-semibold" style={{ color: group.accent }}>
                            {formatDateDisplay(
                              task.dueDate,
                              task.dueDateLabel,
                              task.dateConfidence,
                            )}
                          </span>
                          <span className="text-[#5F6368]">·</span>
                          <span>{CATEGORY_LABELS[task.category]}</span>
                          <span className="text-[#5F6368]">·</span>
                          <span>
                            {task.origin === 'DOCUMENT_FACT'
                              ? 'Document Fact'
                              : 'AI Suggestion'}
                          </span>
                        </div>
                        <h3 className="text-sm font-medium">{task.title}</h3>
                        {task.description && (
                          <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6]">
                            {task.description}
                          </p>
                        )}
                        {task.fileId && (
                          <button
                            onClick={() =>
                              onOpenSource({
                                fileId: task.fileId!,
                                fileName: task.sourceFileName,
                                pageNumber: task.sourcePageNumber,
                                quote: task.sourceQuote,
                              })
                            }
                            className="inline-flex items-center gap-1 text-xs text-[#0B57D0] dark:text-[#A8C7FA] hover:underline pt-0.5"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            {task.sourceFileName}
                            {task.sourcePageNumber ? ` · Page ${task.sourcePageNumber}` : ''}
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {task.dueDate && (
                          task.calendarHtmlLink ? (
                            <a
                              href={task.calendarHtmlLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-full text-[#188038] dark:text-[#81C995] hover:bg-[#E6F4EA] dark:hover:bg-[#188038]/20"
                              title="Open event in Google Calendar"
                            >
                              <Calendar className="w-3.5 h-3.5" />
                              Synced
                            </a>
                          ) : (
                            <button
                              type="button"
                              onClick={() => requestCalendarSync([task])}
                              className="p-2 rounded-full hover:bg-[#E9EEF6] dark:hover:bg-[#28292A] text-[#0B57D0] dark:text-[#A8C7FA]"
                              aria-label="Sync to Google Calendar"
                              title="Add to Google Calendar"
                            >
                              <CalendarPlus className="w-4 h-4" />
                            </button>
                          )
                        )}
                        <button
                          onClick={() => void handleToggleComplete(task)}
                          className="p-2 rounded-full hover:bg-[#E9EEF6] dark:hover:bg-[#28292A] text-[#5F6368] hover:text-[#188038]"
                          aria-label="Mark completed"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => openEditModal(task)}
                          className="p-2 rounded-full hover:bg-[#E9EEF6] dark:hover:bg-[#28292A] text-[#5F6368]"
                          aria-label="Edit task"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      )}

      {/* ==================== TAB 4: TASK MANAGER ==================== */}
      {overview && tab === 'tasks' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-[#5F6368] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={taskSearch}
                onChange={(e) => setTaskSearch(e.target.value)}
                placeholder="Search extracted tasks or source files..."
                className="w-full pl-10 pr-4 py-2 text-xs rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-[#F8FAFD] dark:bg-[#131314]"
              />
            </div>
            <select
              value={taskStatusFilter}
              onChange={(e) => setTaskStatusFilter(e.target.value as 'ALL' | 'PENDING' | 'COMPLETED')}
              className="px-3 py-2 text-xs rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20]"
            >
              <option value="ALL">All Status</option>
              <option value="PENDING">Pending</option>
              <option value="COMPLETED">Completed</option>
            </select>
            <select
              value={taskCategoryFilter}
              onChange={(e) =>
                setTaskCategoryFilter(e.target.value as 'ALL' | ActionTaskCategory)
              }
              className="px-3 py-2 text-xs rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20]"
            >
              <option value="ALL">All Categories</option>
              {(['TASK', 'ASSIGNMENT', 'DEADLINE', 'MEETING', 'REQUIREMENT'] as const).map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
            <select
              value={taskOriginFilter}
              onChange={(e) =>
                setTaskOriginFilter(e.target.value as 'ALL' | ExtractionOrigin)
              }
              className="px-3 py-2 text-xs rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20]"
            >
              <option value="ALL">All Origins</option>
              <option value="DOCUMENT_FACT">Document Facts</option>
              <option value="AI_SUGGESTION">AI Suggestions</option>
            </select>
          </div>

          {filteredTasks.length === 0 ? (
            <div className="bg-[#F8FAFD] dark:bg-[#131314] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-8 text-center text-xs text-[#5F6368]">
              No tasks match the current filter.
            </div>
          ) : (
            <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#E1E5EA] dark:border-[#3C4043] text-[#5F6368] dark:text-[#9AA0A6]">
                  <tr>
                    <th className="py-3 px-4 font-medium w-8">Done</th>
                    <th className="py-3 px-4 font-medium">Task</th>
                    <th className="py-3 px-4 font-medium">Type & Origin</th>
                    <th className="py-3 px-4 font-medium">Deadline</th>
                    <th className="py-3 px-4 font-medium">Source</th>
                    <th className="py-3 px-4 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043]">
                  {filteredTasks.map((task) => (
                    <tr
                      key={task.id}
                      className={task.status === 'COMPLETED' ? 'opacity-65' : ''}
                    >
                      <td className="py-3 px-4">
                        <button
                          onClick={() => void handleToggleComplete(task)}
                          aria-label="Toggle task status"
                        >
                          {task.status === 'COMPLETED' ? (
                            <CheckCircle2 className="w-4 h-4 text-[#188038]" />
                          ) : (
                            <Circle className="w-4 h-4 text-[#5F6368]" />
                          )}
                        </button>
                      </td>
                      <td className="py-3 px-4 min-w-[220px]">
                        <p
                          className={`font-medium ${
                            task.status === 'COMPLETED' ? 'line-through' : ''
                          }`}
                        >
                          {task.title}
                        </p>
                        {task.description && (
                          <p className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6] line-clamp-1">
                            {task.description}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap text-[11px]">
                        <span
                          className="font-medium"
                          style={{ color: CATEGORY_COLORS[task.category] }}
                        >
                          {CATEGORY_LABELS[task.category]}
                        </span>
                        <span className="text-[#5F6368] block">
                          {task.origin === 'DOCUMENT_FACT' ? 'Document Fact' : 'AI Suggestion'}
                        </span>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap tabular-nums text-[11px]">
                        {formatDateDisplay(
                          task.dueDate,
                          task.dueDateLabel,
                          task.dateConfidence,
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {task.fileId ? (
                          <button
                            onClick={() =>
                              onOpenSource({
                                fileId: task.fileId!,
                                fileName: task.sourceFileName,
                                pageNumber: task.sourcePageNumber,
                                quote: task.sourceQuote,
                              })
                            }
                            className="text-[#0B57D0] dark:text-[#A8C7FA] hover:underline"
                          >
                            {task.sourceFileName}
                            {task.sourcePageNumber ? ` (p.${task.sourcePageNumber})` : ''}
                          </button>
                        ) : (
                          <span>{task.sourceFileName}</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {task.dueDate && (
                            task.calendarHtmlLink ? (
                              <a
                                href={task.calendarHtmlLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-1.5 rounded-full hover:bg-[#E6F4EA] dark:hover:bg-[#188038]/20 text-[#188038] dark:text-[#81C995]"
                                title="Open synced Google Calendar event"
                                aria-label="Open synced Google Calendar event"
                              >
                                <Calendar className="w-3.5 h-3.5" />
                              </a>
                            ) : (
                              <button
                                type="button"
                                onClick={() => requestCalendarSync([task])}
                                className="p-1.5 rounded-full hover:bg-[#E9EEF6] dark:hover:bg-[#28292A] text-[#0B57D0] dark:text-[#A8C7FA]"
                                title="Sync to Google Calendar"
                                aria-label="Sync to Google Calendar"
                              >
                                <CalendarPlus className="w-3.5 h-3.5" />
                              </button>
                            )
                          )}
                          <button
                            onClick={() => openEditModal(task)}
                            className="p-1.5 rounded-full hover:bg-[#E9EEF6] dark:hover:bg-[#28292A]"
                            aria-label="Edit task"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => void handleDeleteTask(task)}
                            className="p-1.5 rounded-full hover:bg-red-50 dark:hover:bg-red-950/30 text-[#B3261E]"
                            aria-label="Delete task"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== EDIT TASK MODAL ==================== */}
      {editingTask && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setEditingTask(null)}
        >
          <form
            onSubmit={handleSaveEdit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-medium">Edit Action Task</h2>
              <button
                type="button"
                onClick={() => setEditingTask(null)}
                className="p-1 rounded-full hover:bg-[#E9EEF6] dark:hover:bg-[#28292A]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-[#5F6368] mb-1">Title</label>
                <input
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                />
              </div>
              <div>
                <label className="block text-[#5F6368] mb-1">Description</label>
                <textarea
                  rows={3}
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[#5F6368] mb-1">Category</label>
                  <select
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value as ActionTaskCategory)}
                    className="w-full px-3 py-2 rounded-xl border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                  >
                    {(['TASK', 'ASSIGNMENT', 'DEADLINE', 'MEETING', 'REQUIREMENT'] as const).map(
                      (c) => (
                        <option key={c} value={c}>
                          {CATEGORY_LABELS[c]}
                        </option>
                      ),
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-[#5F6368] mb-1">Priority</label>
                  <select
                    value={editPriority}
                    onChange={(e) => setEditPriority(e.target.value as ActionTaskPriority)}
                    className="w-full px-3 py-2 rounded-xl border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                  >
                    <option value="LOW">Low</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="HIGH">High</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[#5F6368] mb-1">Due Date (YYYY-MM-DD)</label>
                  <input
                    type="date"
                    value={editDueDate}
                    onChange={(e) => setEditDueDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                  />
                </div>
                <div>
                  <label className="block text-[#5F6368] mb-1">Date Note (optional)</label>
                  <input
                    type="text"
                    value={editDueLabel}
                    onChange={(e) => setEditDueLabel(e.target.value)}
                    placeholder="e.g. End of Week"
                    className="w-full px-3 py-2 rounded-xl border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                  />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingTask(null)}
                className="px-4 py-2 text-xs font-medium rounded-full hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-5 py-2 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white disabled:opacity-50"
              >
                {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== GOOGLE CALENDAR SYNC CONFIRMATION MODAL ==================== */}
      {pendingCalendarTasks && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => !syncingCalendar && setPendingCalendarTasks(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <CalendarPlus className="w-5 h-5 text-[#0B57D0] dark:text-[#A8C7FA] shrink-0" />
                <div>
                  <h2 className="text-base font-medium">
                    Sync {pendingCalendarTasks.length} event
                    {pendingCalendarTasks.length === 1 ? '' : 's'} to Google Calendar?
                  </h2>
                  <p className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6]">
                    This will create or update all-day events on your primary Google Calendar.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={syncingCalendar}
                onClick={() => setPendingCalendarTasks(null)}
                className="p-1 rounded-full hover:bg-[#E9EEF6] dark:hover:bg-[#28292A]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <ul className="max-h-60 overflow-y-auto divide-y divide-[#E1E5EA] dark:divide-[#3C4043] border border-[#E1E5EA] dark:border-[#3C4043] rounded-xl">
              {pendingCalendarTasks.map((t) => (
                <li key={t.id} className="px-3.5 py-2.5 text-xs flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium truncate">{t.title}</p>
                    <p className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6]">
                      {t.calendarEventId ? 'Update existing event' : 'Create new event'} ·{' '}
                      {CATEGORY_LABELS[t.category]}
                    </p>
                  </div>
                  <span className="font-mono tabular-nums text-[11px] whitespace-nowrap text-[#0B57D0] dark:text-[#A8C7FA]">
                    {t.dueDate?.slice(0, 10)}
                  </span>
                </li>
              ))}
            </ul>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={syncingCalendar}
                onClick={() => setPendingCalendarTasks(null)}
                className="px-4 py-2 text-xs font-medium rounded-full hover:bg-[#F1F3F4] dark:hover:bg-[#28292A]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={syncingCalendar}
                onClick={() => void handleConfirmCalendarSync()}
                className="px-5 py-2 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white disabled:opacity-50"
              >
                {syncingCalendar ? 'Syncing...' : 'Confirm & Sync'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
