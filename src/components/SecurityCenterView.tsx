import { useState } from 'react';
import {
  ShieldAlert,
  ShieldCheck,
  Wand2,
  FolderKanban,
  CheckCircle2,
  ArrowRight,
  Eraser,
} from 'lucide-react';
import {
  apiApplyOrganize,
  apiPlanOrganize,
  apiRedactFile,
  apiScanAllFiles,
  type FileScanReport,
  type OrganizeMovePlan,
} from '../lib/api.ts';

export function SecurityCenterView({
  onOpenFile,
  onWorkspaceChanged,
}: {
  onOpenFile: (fileId: number) => void;
  onWorkspaceChanged: (msg: string) => void;
}) {
  const [scanning, setScanning] = useState(false);
  const [scanSummary, setScanSummary] = useState<{
    scannedCount: number;
    flaggedCount: number;
    reports: FileScanReport[];
  } | null>(null);
  const [redactingId, setRedactingId] = useState<number | null>(null);

  const [planning, setPlanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [moves, setMoves] = useState<OrganizeMovePlan[] | null>(null);
  const [selectedMoveIds, setSelectedMoveIds] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const handleScanAll = async () => {
    setScanning(true);
    setError(null);
    try {
      const res = await apiScanAllFiles();
      setScanSummary(res);
      onWorkspaceChanged(
        `Scanned ${res.scannedCount} files — ${res.flaggedCount} flagged with secrets or PII`,
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Security scan failed.');
    } finally {
      setScanning(false);
    }
  };

  const handleRedact = async (fileId: number) => {
    setRedactingId(fileId);
    setError(null);
    try {
      const res = await apiRedactFile(fileId);
      onWorkspaceChanged(
        `Redacted ${res.replacementsCount} sensitive item(s) into new version v${res.versionNumber}`,
      );
      await handleScanAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Auto-redaction failed.');
    } finally {
      setRedactingId(null);
    }
  };

  const handlePlanOrganize = async () => {
    setPlanning(true);
    setError(null);
    try {
      const res = await apiPlanOrganize();
      setMoves(res.moves);
      setSelectedMoveIds(new Set(res.moves.map((m) => m.fileId)));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to generate organize plan.');
    } finally {
      setPlanning(false);
    }
  };

  const handleApplyOrganize = async () => {
    if (!moves) return;
    const chosen = moves
      .filter((m) => selectedMoveIds.has(m.fileId))
      .map((m) => ({ fileId: m.fileId, suggestedFolderName: m.suggestedFolderName }));
    if (chosen.length === 0) return;
    setApplying(true);
    setError(null);
    try {
      const res = await apiApplyOrganize(chosen);
      onWorkspaceChanged(`Organized ${res.movedCount} file(s) into topic folders`);
      setMoves(null);
      setSelectedMoveIds(new Set());
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to apply organization moves.');
    } finally {
      setApplying(false);
    }
  };

  const riskColor = (level: FileScanReport['riskLevel']) => {
    if (level === 'CRITICAL') return 'text-[#B3261E] dark:text-[#F2B8B5] font-semibold';
    if (level === 'HIGH') return 'text-[#C26401] dark:text-[#FDD663] font-semibold';
    if (level === 'LOW') return 'text-[#0B57D0] dark:text-[#A8C7FA] font-medium';
    return 'text-[#188038] dark:text-[#81C995] font-medium';
  };

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Security Guard & Auto-Organize</h1>
        <p className="text-sm text-[#5F6368] dark:text-[#9AA0A6] mt-1">
          Detect leaked API keys, private keys, JWTs, Luhn-verified payment cards, SSNs, and emails across unencrypted files, auto-redact into a clean version, or cluster files into topic folders with dry-run confirmation.
        </p>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Secret & PII Leak Scanner */}
      <section className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#D93025]" />
              Secret & PII Leak Scanner
            </h2>
            <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6]">
              Deterministic scanner using regex, Luhn card checksums, and Shannon entropy. Client-side encrypted files are skipped automatically.
            </p>
          </div>
          <button
            onClick={() => void handleScanAll()}
            disabled={scanning}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white disabled:opacity-50 whitespace-nowrap"
          >
            <ShieldCheck className="w-4 h-4" />
            {scanning ? 'Scanning Drive...' : 'Scan All Files'}
          </button>
        </div>

        {scanSummary && (
          <div className="space-y-3 pt-2 border-t border-[#E1E5EA] dark:border-[#3C4043]">
            <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6] tabular-nums">
              Scanned {scanSummary.scannedCount} files · {scanSummary.flaggedCount} flagged
            </p>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#E1E5EA] dark:border-[#3C4043] text-[#5F6368] dark:text-[#9AA0A6]">
                  <tr>
                    <th className="py-2 pr-4 font-medium">File</th>
                    <th className="py-2 px-4 font-medium">Risk</th>
                    <th className="py-2 px-4 font-medium">Findings</th>
                    <th className="py-2 pl-4 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043]">
                  {scanSummary.reports.map((rep) => (
                    <tr key={rep.fileId}>
                      <td className="py-3 pr-4">
                        <button
                          onClick={() => onOpenFile(rep.fileId)}
                          className="font-medium text-[#0B57D0] dark:text-[#A8C7FA] hover:underline"
                        >
                          {rep.fileName}
                        </button>
                      </td>
                      <td className={`py-3 px-4 whitespace-nowrap ${riskColor(rep.riskLevel)}`}>
                        {rep.riskLevel}
                      </td>
                      <td className="py-3 px-4 text-[#5F6368] dark:text-[#9AA0A6]">
                        {rep.skippedReason
                          ? rep.skippedReason
                          : rep.findings.length === 0
                            ? 'No secrets or PII detected'
                            : rep.findings
                                .map((f) => `${f.kind} ×${f.count} (L${f.line}: ${f.preview})`)
                                .join(' · ')}
                      </td>
                      <td className="py-3 pl-4 text-right whitespace-nowrap">
                        {rep.findings.length > 0 ? (
                          <button
                            onClick={() => void handleRedact(rep.fileId)}
                            disabled={redactingId === rep.fileId}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full border border-[#B3261E]/30 text-[#B3261E] dark:text-[#F2B8B5] hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
                          >
                            <Eraser className="w-3.5 h-3.5" />
                            {redactingId === rep.fileId ? 'Redacting...' : 'Auto-Redact Copy'}
                          </button>
                        ) : (
                          <span className="text-[#5F6368]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Smart Auto-Organize Engine */}
      <section className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <FolderKanban className="w-4 h-4 text-[#0B57D0] dark:text-[#A8C7FA]" />
              Smart Auto-Organize (Dry-Run Planner)
            </h2>
            <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6]">
              Analyzes filenames, MIME types, encryption flags, and document keywords to propose clean folders. Nothing moves until you approve.
            </p>
          </div>
          <button
            onClick={() => void handlePlanOrganize()}
            disabled={planning}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-medium rounded-full border border-[#0B57D0] text-[#0B57D0] dark:text-[#A8C7FA] dark:border-[#A8C7FA]/50 hover:bg-[#EDF2FC] dark:hover:bg-[#004A77]/40 disabled:opacity-50 whitespace-nowrap"
          >
            <Wand2 className="w-4 h-4" />
            {planning ? 'Analyzing...' : 'Preview Organize Plan'}
          </button>
        </div>

        {moves !== null && (
          <div className="space-y-4 pt-2 border-t border-[#E1E5EA] dark:border-[#3C4043]">
            {moves.length === 0 ? (
              <p className="text-sm text-[#188038] dark:text-[#81C995] flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4" />
                Every file in your Drive is already organized into its best matching folder.
              </p>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#E1E5EA] dark:border-[#3C4043] text-[#5F6368] dark:text-[#9AA0A6]">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Move</th>
                        <th className="py-2 pr-4 font-medium">File</th>
                        <th className="py-2 px-4 font-medium">Route</th>
                        <th className="py-2 pl-4 font-medium">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043]">
                      {moves.map((m) => (
                        <tr key={m.fileId}>
                          <td className="py-2.5 pr-3">
                            <input
                              type="checkbox"
                              checked={selectedMoveIds.has(m.fileId)}
                              onChange={() => {
                                setSelectedMoveIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(m.fileId)) next.delete(m.fileId);
                                  else next.add(m.fileId);
                                  return next;
                                });
                              }}
                            />
                          </td>
                          <td className="py-2.5 pr-4 font-medium">{m.fileName}</td>
                          <td className="py-2.5 px-4 whitespace-nowrap text-[#5F6368] dark:text-[#9AA0A6]">
                            <span className="inline-flex items-center gap-1.5">
                              {m.currentFolderName}
                              <ArrowRight className="w-3 h-3" />
                              <strong className="text-[#1F1F1F] dark:text-[#E3E3E3]">
                                {m.suggestedFolderName}
                              </strong>
                            </span>
                          </td>
                          <td className="py-2.5 pl-4 text-[#5F6368] dark:text-[#9AA0A6]">
                            {m.reason}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    onClick={() => setMoves(null)}
                    className="px-4 py-2 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043]"
                  >
                    Discard Plan
                  </button>
                  <button
                    onClick={() => void handleApplyOrganize()}
                    disabled={applying || selectedMoveIds.size === 0}
                    className="px-5 py-2 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white disabled:opacity-50"
                  >
                    {applying
                      ? 'Moving Files...'
                      : `Apply ${selectedMoveIds.size} Selected Move(s)`}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
