import { useRef, useState } from 'react';
import { Upload, X, Lock, AlertTriangle, CheckCircle2 } from 'lucide-react';
import {
  apiCheckDuplicates,
  apiUploadFileChunked,
  type DuplicateMatch,
} from '../lib/api.ts';
import { formatBytes, formatShortSha } from '../lib/format.ts';

export interface UploadedFileInfo {
  id: number;
  name: string;
  mimeType: string;
  isEncrypted: boolean;
  versionNumber: number;
  isNewVersion: boolean;
}

interface UploadModalProps {
  open: boolean;
  folderId: number | null;
  targetFile?: { id: number; name: string } | null;
  onClose: () => void;
  onUploaded: (summary: string, uploaded?: UploadedFileInfo) => void;
}

export function UploadModal({
  open,
  folderId,
  targetFile,
  onClose,
  onUploaded,
}: UploadModalProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [encrypt, setEncrypt] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [note, setNote] = useState('');
  const [checking, setChecking] = useState(false);
  const [sha256, setSha256] = useState<string | null>(null);
  const [exactMatches, setExactMatches] = useState<DuplicateMatch[]>([]);
  const [nearDuplicates, setNearDuplicates] = useState<DuplicateMatch[]>([]);
  const [uploading, setUploading] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressLabel, setProgressLabel] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const resetAndClose = () => {
    setFile(null);
    setEncrypt(false);
    setPassphrase('');
    setNote('');
    setSha256(null);
    setExactMatches([]);
    setNearDuplicates([]);
    setProgressPct(0);
    setProgressLabel('');
    setError(null);
    onClose();
  };

  const handleSelectFile = async (selected: File) => {
    setFile(selected);
    setError(null);
    setExactMatches([]);
    setNearDuplicates([]);
    setSha256(null);
    setChecking(true);
    try {
      const check = await apiCheckDuplicates(selected);
      setSha256(check.sha256);
      setExactMatches(check.exactMatches);
      setNearDuplicates(check.nearDuplicates);
    } catch {
      // Non-fatal: proceed without pre-flight warning
    } finally {
      setChecking(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setError(null);
    setUploading(true);
    try {
      const result = await apiUploadFileChunked({
        file,
        folderId: targetFile ? null : folderId,
        targetFileId: targetFile?.id ?? null,
        encrypt,
        passphrase: encrypt ? passphrase : undefined,
        note: note.trim() || undefined,
        onProgress: (pct, label) => {
          setProgressPct(pct);
          setProgressLabel(label);
        },
      });
      const dedupMsg = result.deduplicated
        ? ' (SHA-256 deduplicated — zero extra storage used)'
        : '';
      const nearMsg =
        result.nearDuplicates.length > 0
          ? ` · ${result.nearDuplicates.length} near-duplicate warning(s)`
          : '';
      const riskMsg =
        result.file.riskLevel && result.file.riskLevel !== 'CLEAN'
          ? ` · Security Guard flagged ${result.file.riskLevel} risk`
          : '';
      onUploaded(
        `Uploaded ${result.file.name} v${result.versionNumber}${dedupMsg}${nearMsg}${riskMsg}`,
        {
          id: result.file.id,
          name: result.file.name,
          mimeType: result.file.mimeType,
          isEncrypted: result.file.isEncrypted,
          versionNumber: result.versionNumber,
          isNewVersion: Boolean(targetFile),
        },
      );
      resetAndClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
      <div className="w-full max-w-lg bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl shadow-xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E1E5EA] dark:border-[#3C4043]">
          <h2 className="text-base font-medium">
            {targetFile ? `Upload New Version · ${targetFile.name}` : 'Upload to Google Drive'}
          </h2>
          <button
            onClick={resetAndClose}
            aria-label="Close upload dialog"
            className="p-1.5 rounded-full hover:bg-[#E9EEF6] dark:hover:bg-[#2A2D31] text-[#5F6368]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const dropped = e.dataTransfer.files?.[0];
              if (dropped) void handleSelectFile(dropped);
            }}
            onClick={() => inputRef.current?.click()}
            className="border border-dashed border-[#C4C7C5] dark:border-[#5F6368] rounded-xl p-6 text-center cursor-pointer hover:border-[#0B57D0] dark:hover:border-[#A8C7FA] hover:bg-[#F8FAFD] dark:hover:bg-[#2A2D31]/40 transition-colors"
          >
            <input
              ref={inputRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const picked = e.target.files?.[0];
                if (picked) void handleSelectFile(picked);
              }}
            />
            <Upload className="w-6 h-6 mx-auto text-[#0B57D0] dark:text-[#A8C7FA] mb-2" />
            {file ? (
              <div className="space-y-1">
                <p className="text-sm font-medium truncate">{file.name}</p>
                <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6] tabular-nums">
                  {formatBytes(file.size)} · {file.type || 'application/octet-stream'}
                  {sha256 ? ` · SHA-256 ${formatShortSha(sha256)}` : ''}
                </p>
              </div>
            ) : (
              <p className="text-sm text-[#444746] dark:text-[#C4C7C5]">
                Drop a file here or click to select (verified 256 KB chunks + automatic PII scan)
              </p>
            )}
          </div>

          {checking && (
            <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6]">
              Checking SHA-256 exact matches and SimHash text similarity...
            </p>
          )}

          {exactMatches.length > 0 && (
            <div className="p-3 rounded-xl bg-[#D3E3FD]/55 dark:bg-[#0B57D0]/20 border border-[#A8C7FA] dark:border-[#0B57D0]/50 text-xs text-[#041E49] dark:text-[#D3E3FD] flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#0B57D0] dark:text-[#A8C7FA]" />
              <div>
                <p className="font-medium">Exact SHA-256 match found</p>
                <p className="mt-0.5 opacity-90">
                  Matches {exactMatches.map((m) => m.fileName).join(', ')}. Uploading reuses the existing stored object (0 extra physical bytes).
                </p>
              </div>
            </div>
          )}

          {nearDuplicates.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Near-duplicate content warning</p>
                <p className="mt-0.5 text-amber-800 dark:text-amber-300 tabular-nums">
                  {nearDuplicates
                    .map((n) => `${n.fileName} (${n.similarityPercent}% similar)`)
                    .join(' · ')}
                </p>
              </div>
            </div>
          )}

          <div className="space-y-2 border-t border-[#E1E5EA] dark:border-[#3C4043] pt-3">
            <label className="flex items-center gap-2 text-sm font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={encrypt}
                onChange={(e) => setEncrypt(e.target.checked)}
                className="rounded border-[#C4C7C5] dark:border-[#5F6368] accent-[#0B57D0]"
              />
              <Lock className="w-3.5 h-3.5 text-[#5F6368]" />
              Encrypt client-side with AES-256-GCM before upload
            </label>
            {encrypt && (
              <div className="space-y-1.5 pl-6">
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Enter passphrase (min 6 characters — never sent to server)"
                  className="w-full px-3.5 py-2 text-sm rounded-xl border border-[#C4C7C5] dark:border-[#5F6368] bg-white dark:bg-[#131314]"
                  required
                  minLength={6}
                />
                <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6]">
                  Zero-knowledge mode: AI Copilot, PII scan, and server-side diffs are automatically excluded for encrypted files.
                </p>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-[#444746] dark:text-[#C4C7C5] mb-1">
              Version note (optional)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Updated database indexing strategy"
              className="w-full px-3.5 py-2 text-sm rounded-xl border border-[#C4C7C5] dark:border-[#5F6368] bg-white dark:bg-[#131314]"
              maxLength={300}
            />
          </div>

          {uploading && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-[#444746] dark:text-[#C4C7C5] tabular-nums">
                <span>{progressLabel}</span>
                <span>{progressPct}%</span>
              </div>
              <div className="h-1.5 bg-[#E9EEF6] dark:bg-[#2A2D31] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#0B57D0] dark:bg-[#A8C7FA] transition-all duration-150"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {error && (
            <p className="text-xs text-[#B3261E] dark:text-[#F2B8B5]">{error}</p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={resetAndClose}
              className="px-4 py-2 text-sm font-medium rounded-full text-[#0B57D0] dark:text-[#A8C7FA] hover:bg-[#E9EEF6] dark:hover:bg-[#2A2D31] whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!file || uploading || (encrypt && passphrase.length < 6)}
              className="px-5 py-2 text-sm font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white disabled:opacity-50 whitespace-nowrap transition-colors"
            >
              {uploading ? 'Uploading...' : 'Start Upload'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
