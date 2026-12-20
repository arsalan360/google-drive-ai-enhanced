import { useEffect, useState } from 'react';
import {
  X,
  Download,
  Lock,
  Star,
  Trash2,
  RotateCcw,
  Upload,
  Copy,
  Check,
  Link2,
  Users,
  GitCompare,
  ShieldCheck,
  ShieldAlert,
  Eraser,
  Flame,
  Radar,
} from 'lucide-react';
import {
  apiCreateShareLink,
  apiDiffVersions,
  apiDownloadFileBytes,
  apiGetFileDetail,
  apiGrantShare,
  apiListShares,
  apiRedactFile,
  apiRestoreFile,
  apiRestoreVersion,
  apiRevokeShare,
  apiRevokeShareLink,
  apiScanFile,
  apiTrashFile,
  apiUpdateFile,
  apiVerifyFileIntegrity,
  type FileItem,
  type IntegrityResult,
  type ShareLinkRecord,
  type ShareRecord,
  type VersionRecord,
} from '../lib/api.ts';
import { decryptBufferClientSide } from '../lib/crypto.ts';
import {
  fileTypeLabel,
  formatBytes,
  formatRelativeDate,
  formatShortSha,
} from '../lib/format.ts';

interface InspectorPanelProps {
  fileId: number | null;
  moveTargets: Array<{ id: number; name: string }>;
  onClose: () => void;
  onMutated: (msg?: string) => void;
  onUploadNewVersion: (target: { id: number; name: string }) => void;
  onAnalyzeWithRadar?: (fileId: number) => void;
}

export function InspectorPanel({
  fileId,
  moveTargets,
  onClose,
  onMutated,
  onUploadNewVersion,
  onAnalyzeWithRadar,
}: InspectorPanelProps) {
  const [tab, setTab] = useState<'details' | 'versions' | 'sharing'>('details');
  const [loading, setLoading] = useState(false);
  const [file, setFile] = useState<FileItem | null>(null);
  const [access, setAccess] = useState<string>('VIEWER');
  const [versions, setVersions] = useState<VersionRecord[]>([]);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [shares, setShares] = useState<ShareRecord[]>([]);
  const [links, setLinks] = useState<ShareLinkRecord[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Rename / decrypt / diff / share / integrity / scan state
  const [renameValue, setRenameValue] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [decryptedText, setDecryptedText] = useState<string | null>(null);
  const [fromVer, setFromVer] = useState<number>(1);
  const [toVer, setToVer] = useState<number>(2);
  const [diffPatch, setDiffPatch] = useState<{ added: number; removed: number; patch: string } | null>(null);
  const [integrity, setIntegrity] = useState<IntegrityResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [redacting, setRedacting] = useState(false);

  const [shareEmail, setShareEmail] = useState('');
  const [sharePerm, setSharePerm] = useState<'VIEWER' | 'EDITOR'>('VIEWER');
  const [linkLabel, setLinkLabel] = useState('');
  const [linkHours, setLinkHours] = useState(24);
  const [linkMaxViews, setLinkMaxViews] = useState(5);
  const [linkAllowDownload, setLinkAllowDownload] = useState(true);
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const loadDetail = async (id: number) => {
    setLoading(true);
    setError(null);
    setDecryptedText(null);
    setDiffPatch(null);
    setCreatedUrl(null);
    setIntegrity(null);
    try {
      const detail = await apiGetFileDetail(id);
      setFile(detail.file);
      setAccess(detail.access);
      setVersions(detail.versions);
      setPreviewText(detail.previewText);
      setRenameValue(detail.file.name);
      if (detail.versions.length >= 2) {
        setToVer(detail.versions[0].versionNumber);
        setFromVer(detail.versions[1].versionNumber);
      }
      const shareData = await apiListShares('FILE', id).catch(() => ({ shares: [], links: [] }));
      setShares(shareData.shares);
      setLinks(shareData.links);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load file details.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (fileId !== null) {
      void loadDetail(fileId);
    }
  }, [fileId]);

  if (fileId === null) return null;

  const canWrite = access === 'OWNER' || access === 'ADMIN' || access === 'EDITOR';
  const canManage = access === 'OWNER' || access === 'ADMIN';

  const triggerDownload = async (versionNumber?: number) => {
    if (!file) return;
    try {
      const bytes = await apiDownloadFileBytes(file.id, versionNumber);
      let outputBytes = bytes;
      let mime = file.mimeType || 'application/octet-stream';
      if (file.isEncrypted && file.encryptionMeta && passphrase) {
        outputBytes = await decryptBufferClientSide(bytes, passphrase, file.encryptionMeta);
        mime = file.encryptionMeta.originalMimeType;
      }
      const copy = new Uint8Array(outputBytes.byteLength);
      copy.set(outputBytes);
      const blob = new Blob([copy], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.isEncrypted && !passphrase ? `${file.name}.enc` : file.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    }
  };

  const handleDecryptPreview = async () => {
    if (!file?.encryptionMeta || !passphrase) return;
    setError(null);
    try {
      const cipher = await apiDownloadFileBytes(file.id);
      const plain = await decryptBufferClientSide(cipher, passphrase, file.encryptionMeta);
      const mime = file.encryptionMeta.originalMimeType;
      if (mime.startsWith('text/') || mime === 'application/json') {
        setDecryptedText(new TextDecoder().decode(plain));
      } else {
        setDecryptedText(`Decrypted ${formatBytes(plain.byteLength)} (${mime}). Click Download to save plaintext.`);
      }
    } catch {
      setError('Invalid passphrase for AES-256-GCM decryption.');
    }
  };

  const handleVerifyIntegrity = async () => {
    if (!file) return;
    setVerifying(true);
    setError(null);
    try {
      const res = await apiVerifyFileIntegrity(file.id);
      setIntegrity(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Integrity verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  const handleScanNow = async () => {
    if (!file) return;
    setScanning(true);
    setError(null);
    try {
      const rep = await apiScanFile(file.id);
      setFile((prev) =>
        prev ? { ...prev, riskLevel: rep.riskLevel, scanFindings: rep.findings } : prev,
      );
      onMutated(
        rep.findings.length === 0
          ? `${file.name}: Clean — no secrets or PII found`
          : `${file.name}: ${rep.findings.length} finding(s) (${rep.riskLevel})`,
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Scan failed.');
    } finally {
      setScanning(false);
    }
  };

  const handleRedact = async () => {
    if (!file) return;
    setRedacting(true);
    setError(null);
    try {
      const res = await apiRedactFile(file.id);
      await loadDetail(file.id);
      onMutated(`Auto-redacted ${res.replacementsCount} item(s) into v${res.versionNumber}`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Redaction failed.');
    } finally {
      setRedacting(false);
    }
  };

  const handleRunDiff = async () => {
    if (!file) return;
    setError(null);
    try {
      const res = await apiDiffVersions(file.id, fromVer, toVer);
      setDiffPatch({ added: res.added, removed: res.removed, patch: res.patch });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not compute diff.');
    }
  };

  const handleGrantShare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || !shareEmail.trim()) return;
    try {
      await apiGrantShare({
        resourceType: 'FILE',
        resourceId: file.id,
        email: shareEmail.trim(),
        permission: sharePerm,
      });
      setShareEmail('');
      await loadDetail(file.id);
      onMutated('Access updated');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to share file.');
    }
  };

  const handleCreateLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    try {
      const res = await apiCreateShareLink({
        resourceType: 'FILE',
        resourceId: file.id,
        label: linkLabel.trim() || undefined,
        expiresInHours: linkHours,
        maxViews: linkMaxViews,
        allowDownload: linkAllowDownload,
      });
      setCreatedUrl(res.shareUrl);
      setLinkLabel('');
      await loadDetail(file.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create share link.');
    }
  };

  const handleBurnAfterReading = async () => {
    if (!file) return;
    try {
      const res = await apiCreateShareLink({
        resourceType: 'FILE',
        resourceId: file.id,
        label: 'Burn After Reading (1 View)',
        expiresInHours: 1,
        maxViews: 1,
        allowDownload: true,
      });
      setCreatedUrl(res.shareUrl);
      await loadDetail(file.id);
      onMutated('Created 1-view Burn After Reading link (expires in 1 hour)');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create link.');
    }
  };

  const findings = file?.scanFindings ?? [];

  return (
    <aside className="w-full lg:w-[400px] shrink-0 border-l border-[#E1E5EA] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20] flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#E1E5EA] dark:border-[#3C4043]">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold truncate">{file?.name ?? 'Loading...'}</h2>
          {file && (
            <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6] tabular-nums">
              {fileTypeLabel(file.mimeType, file.name, file.isEncrypted)} · {formatBytes(file.sizeBytes)} · {access}
            </p>
          )}
        </div>
        <button
          onClick={onClose}
          aria-label="Close inspector"
          className="p-1.5 rounded-full hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] text-[#5F6368]"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Google Drive style underline/pill tabs */}
      <div className="flex items-center gap-1 p-2 border-b border-[#E1E5EA] dark:border-[#3C4043] bg-[#F8FAFD] dark:bg-[#131314]">
        {(['details', 'versions', 'sharing'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-full transition-colors whitespace-nowrap ${
              tab === t
                ? 'bg-[#C2E7FF] dark:bg-[#004A77] text-[#041E49] dark:text-[#C2E7FF]'
                : 'text-[#5F6368] dark:text-[#9AA0A6] hover:bg-[#E9EEF6] dark:hover:bg-[#28292A]'
            }`}
          >
            {t === 'details' ? 'Details' : t === 'versions' ? `Versions (${versions.length})` : 'Sharing'}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {loading && <p className="text-xs text-[#5F6368]">Loading file metadata...</p>}
        {error && (
          <p className="text-xs text-[#B3261E] dark:text-[#F2B8B5] p-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900">
            {error}
          </p>
        )}

        {!loading && file && tab === 'details' && (
          <>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => void triggerDownload()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download
              </button>
              {canWrite && !file.isTrashed && (
                <button
                  onClick={() => onUploadNewVersion({ id: file.id, name: file.name })}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043] hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  New Version
                </button>
              )}
              {canWrite && (
                <button
                  onClick={async () => {
                    await apiUpdateFile(file.id, { isStarred: !file.isStarred });
                    await loadDetail(file.id);
                    onMutated();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043] hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] whitespace-nowrap"
                >
                  <Star className={`w-3.5 h-3.5 ${file.isStarred ? 'fill-amber-400 text-amber-500' : ''}`} />
                  {file.isStarred ? 'Starred' : 'Star'}
                </button>
              )}
              {canWrite && (
                <button
                  onClick={async () => {
                    if (file.isTrashed) {
                      await apiRestoreFile(file.id);
                      onMutated('Restored file');
                    } else {
                      await apiTrashFile(file.id);
                      onMutated('Moved to Trash');
                    }
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043] text-[#B3261E] dark:text-[#F2B8B5] hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap"
                >
                  {file.isTrashed ? <RotateCcw className="w-3.5 h-3.5" /> : <Trash2 className="w-3.5 h-3.5" />}
                  {file.isTrashed ? 'Restore' : 'Trash'}
                </button>
              )}
            </div>

            {/* Live Physical Storage Integrity & Secret Guard Actions */}
            <div className="p-3.5 rounded-xl bg-[#F8FAFD] dark:bg-[#131314] border border-[#E1E5EA] dark:border-[#3C4043] space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => void handleVerifyIntegrity()}
                  disabled={verifying}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full border border-[#0B57D0]/30 bg-white dark:bg-[#1E1F20] text-[#0B57D0] dark:text-[#A8C7FA] hover:bg-[#EDF2FC] dark:hover:bg-[#004A77]/40 disabled:opacity-50 whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {verifying ? 'Verifying...' : 'Verify Bit-Integrity'}
                </button>
                {!file.isEncrypted && (
                  <button
                    onClick={() => void handleScanNow()}
                    disabled={scanning}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20] hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] disabled:opacity-50 whitespace-nowrap"
                  >
                    <ShieldAlert className="w-3.5 h-3.5 text-[#C26401]" />
                    {scanning ? 'Scanning...' : 'Scan for PII'}
                  </button>
                )}
                {!file.isEncrypted &&
                  onAnalyzeWithRadar &&
                  !file.isTrashed &&
                  (file.mimeType === 'application/pdf' ||
                    file.mimeType.startsWith('text/') ||
                    file.mimeType === 'application/json' ||
                    /\.(pdf|txt|md|markdown|csv|json|ts|tsx|js|jsx|py|sql|yml|yaml|xml|html|css)$/i.test(
                      file.name,
                    )) && (
                    <button
                      onClick={() => onAnalyzeWithRadar(file.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full border border-[#0B57D0]/30 bg-[#EDF2FC] dark:bg-[#004A77]/40 text-[#0B57D0] dark:text-[#C2E7FF] hover:bg-[#D3E3FD] dark:hover:bg-[#004A77]/70 whitespace-nowrap"
                    >
                      <Radar className="w-3.5 h-3.5" />
                      Action Radar
                    </button>
                  )}
              </div>

              {integrity && (
                <div className="text-[11px] font-mono tabular-nums space-y-0.5 text-[#137333] dark:text-[#81C995]">
                  <p className="font-semibold">
                    {integrity.verified ? 'Bit-for-bit SHA-256 Verified' : 'Integrity Mismatch!'} ({integrity.storageDriver.toUpperCase()})
                  </p>
                  <p className="opacity-85">
                    {formatShortSha(integrity.recomputedSha256)} · {formatBytes(integrity.byteLength)}
                  </p>
                </div>
              )}

              {findings.length > 0 && (
                <div className="p-2.5 rounded-lg bg-red-50/80 dark:bg-red-950/30 border border-red-200 dark:border-red-900 space-y-1.5">
                  <p className="text-xs font-semibold text-[#B3261E] dark:text-[#F2B8B5]">
                    {findings.length} Sensitive Finding(s) · {file.riskLevel}
                  </p>
                  <p className="text-[11px] text-[#B3261E]/90 dark:text-[#F2B8B5]/90">
                    {findings.map((f) => `${f.kind} ×${f.count} (L${f.line})`).join(' · ')}
                  </p>
                  {canWrite && (
                    <button
                      onClick={() => void handleRedact()}
                      disabled={redacting}
                      className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-full bg-[#B3261E] text-white hover:bg-[#8C1D18] disabled:opacity-50"
                    >
                      <Eraser className="w-3 h-3" />
                      {redacting ? 'Redacting...' : 'Auto-Redact into New Version'}
                    </button>
                  )}
                </div>
              )}
            </div>

            {file.isEncrypted && (
              <div className="p-3.5 rounded-xl bg-violet-50/80 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-900 space-y-2">
                <p className="text-xs font-medium text-violet-900 dark:text-violet-200 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5" />
                  Client-Side Encrypted (AES-256-GCM)
                </p>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="Passphrase to decrypt in browser"
                    className="flex-1 px-3 py-1.5 text-xs rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                  />
                  <button
                    onClick={() => void handleDecryptPreview()}
                    disabled={!passphrase}
                    className="px-3.5 py-1.5 text-xs font-medium rounded-full bg-violet-700 hover:bg-violet-800 text-white disabled:opacity-50 whitespace-nowrap"
                  >
                    Decrypt
                  </button>
                </div>
              </div>
            )}

            {(previewText || decryptedText) && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-medium text-[#5F6368] dark:text-[#9AA0A6]">
                  Preview
                </h3>
                <pre className="p-3 rounded-xl bg-[#F8FAFD] dark:bg-[#131314] border border-[#E1E5EA] dark:border-[#3C4043] text-xs font-mono leading-relaxed overflow-auto max-h-60 whitespace-pre-wrap">
                  {decryptedText ?? previewText}
                </pre>
              </div>
            )}

            <dl className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043] text-xs border-t border-[#E1E5EA] dark:border-[#3C4043]">
              <div className="py-2.5 flex justify-between gap-2">
                <dt className="text-[#5F6368] dark:text-[#9AA0A6]">SHA-256 Digest</dt>
                <dd className="font-mono tabular-nums">{formatShortSha(file.sha256)}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-2">
                <dt className="text-[#5F6368] dark:text-[#9AA0A6]">Dedup Object Refs</dt>
                <dd className="font-mono tabular-nums">{file.blobRefCount ?? 1}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-2">
                <dt className="text-[#5F6368] dark:text-[#9AA0A6]">Modified</dt>
                <dd className="tabular-nums">{formatRelativeDate(file.updatedAt)}</dd>
              </div>
            </dl>

            {canWrite && !file.isTrashed && (
              <div className="space-y-3 pt-2 border-t border-[#E1E5EA] dark:border-[#3C4043]">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    className="flex-1 px-3 py-1.5 text-xs rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                  />
                  <button
                    onClick={async () => {
                      await apiUpdateFile(file.id, { name: renameValue });
                      await loadDetail(file.id);
                      onMutated('Renamed file');
                    }}
                    className="px-3.5 py-1.5 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043] hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] whitespace-nowrap"
                  >
                    Rename
                  </button>
                </div>

                <div>
                  <label className="block text-xs text-[#5F6368] dark:text-[#9AA0A6] mb-1">
                    Move to folder
                  </label>
                  <select
                    value={file.folderId ?? ''}
                    onChange={async (e) => {
                      const val = e.target.value ? Number(e.target.value) : null;
                      await apiUpdateFile(file.id, { folderId: val });
                      await loadDetail(file.id);
                      onMutated('Moved file');
                    }}
                    className="w-full px-3 py-1.5 text-xs rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                  >
                    <option value="">My Drive (Root)</option>
                    {moveTargets.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </>
        )}

        {!loading && file && tab === 'versions' && (
          <div className="space-y-4">
            {versions.length >= 2 && !file.isEncrypted && (
              <div className="p-3.5 rounded-xl bg-[#F8FAFD] dark:bg-[#131314] border border-[#E1E5EA] dark:border-[#3C4043] space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-medium">
                  <GitCompare className="w-3.5 h-3.5 text-[#0B57D0]" />
                  Compare Versions
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <select
                    value={fromVer}
                    onChange={(e) => setFromVer(Number(e.target.value))}
                    className="flex-1 px-2.5 py-1.5 rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20]"
                  >
                    {versions.map((v) => (
                      <option key={v.id} value={v.versionNumber}>
                        v{v.versionNumber}
                      </option>
                    ))}
                  </select>
                  <span className="text-[#5F6368]">to</span>
                  <select
                    value={toVer}
                    onChange={(e) => setToVer(Number(e.target.value))}
                    className="flex-1 px-2.5 py-1.5 rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20]"
                  >
                    {versions.map((v) => (
                      <option key={v.id} value={v.versionNumber}>
                        v{v.versionNumber}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() => void handleRunDiff()}
                    className="px-3.5 py-1.5 font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white whitespace-nowrap"
                  >
                    Diff
                  </button>
                </div>

                {diffPatch && (
                  <div className="space-y-1.5 pt-1">
                    <p className="text-xs font-mono tabular-nums text-[#5F6368] dark:text-[#9AA0A6]">
                      +{diffPatch.added} added · -{diffPatch.removed} removed
                    </p>
                    <pre className="p-2.5 rounded-xl border border-[#E1E5EA] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20] text-[11px] font-mono overflow-x-auto max-h-60 leading-snug">
                      {diffPatch.patch.split('\n').map((line, idx) => {
                        const cls =
                          line.startsWith('+') && !line.startsWith('+++')
                            ? 'text-[#137333] dark:text-[#81C995] bg-[#E6F4EA] dark:bg-[#137333]/30 block'
                            : line.startsWith('-') && !line.startsWith('---')
                              ? 'text-[#B3261E] dark:text-[#F2B8B5] bg-red-50 dark:bg-red-950/40 block'
                              : 'text-[#5F6368] dark:text-[#9AA0A6] block';
                        return (
                          <span key={idx} className={cls}>
                            {line || ' '}
                          </span>
                        );
                      })}
                    </pre>
                  </div>
                )}
              </div>
            )}

            <ul className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043] border-t border-[#E1E5EA] dark:border-[#3C4043]">
              {versions.map((v) => (
                <li key={v.id} className="py-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold font-mono tabular-nums">
                      Version {v.versionNumber}
                    </span>
                    <div className="flex items-center gap-2.5">
                      <button
                        onClick={() => void triggerDownload(v.versionNumber)}
                        className="text-xs text-[#0B57D0] dark:text-[#A8C7FA] hover:underline whitespace-nowrap"
                      >
                        Download
                      </button>
                      {canWrite && (
                        <button
                          onClick={async () => {
                            await apiRestoreVersion(file.id, v.versionNumber);
                            await loadDetail(file.id);
                            onMutated(`Restored v${v.versionNumber}`);
                          }}
                          className="text-xs text-[#5F6368] dark:text-[#E3E3E3] hover:underline whitespace-nowrap"
                        >
                          Restore
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6]">
                    {v.note || 'Uploaded version'}
                  </p>
                  <p className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6] font-mono tabular-nums">
                    {formatBytes(v.sizeBytes)} · {formatShortSha(v.sha256)} · {formatRelativeDate(v.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        )}

        {!loading && file && tab === 'sharing' && (
          <div className="space-y-5">
            {canManage ? (
              <form onSubmit={handleGrantShare} className="space-y-2.5">
                <h3 className="text-xs font-medium flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" />
                  Share with People
                </h3>
                <div className="flex gap-2">
                  <input
                    type="email"
                    required
                    value={shareEmail}
                    onChange={(e) => setShareEmail(e.target.value)}
                    placeholder="teammate@university.edu"
                    className="flex-1 min-w-0 px-3 py-1.5 text-xs rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                  />
                  <select
                    value={sharePerm}
                    onChange={(e) => setSharePerm(e.target.value as 'VIEWER' | 'EDITOR')}
                    className="px-2.5 py-1.5 text-xs rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                  >
                    <option value="VIEWER">Viewer</option>
                    <option value="EDITOR">Editor</option>
                  </select>
                </div>
                <button
                  type="submit"
                  className="px-4 py-1.5 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white"
                >
                  Grant Access
                </button>
              </form>
            ) : (
              <p className="text-xs text-[#5F6368]">Only owners and administrators can manage shares.</p>
            )}

            {shares.length > 0 && (
              <ul className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043] border-t border-[#E1E5EA] dark:border-[#3C4043] text-xs">
                {shares.map((s) => (
                  <li key={s.id} className="py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{s.sharedWithEmail}</p>
                      <p className="text-[#5F6368]">{s.permission}</p>
                    </div>
                    {canManage && (
                      <button
                        onClick={async () => {
                          await apiRevokeShare(s.id);
                          await loadDetail(file.id);
                        }}
                        className="text-[#B3261E] dark:text-[#F2B8B5] hover:underline whitespace-nowrap"
                      >
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {canManage && (
              <form
                onSubmit={handleCreateLink}
                className="space-y-3 pt-4 border-t border-[#E1E5EA] dark:border-[#3C4043]"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-medium flex items-center gap-1.5">
                    <Link2 className="w-3.5 h-3.5" />
                    Expiring View-Capped Link
                  </h3>
                  <button
                    type="button"
                    onClick={() => void handleBurnAfterReading()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/40 whitespace-nowrap"
                  >
                    <Flame className="w-3 h-3" />
                    Burn After Reading
                  </button>
                </div>
                <input
                  type="text"
                  value={linkLabel}
                  onChange={(e) => setLinkLabel(e.target.value)}
                  placeholder="Optional label (e.g. Professor Review)"
                  className="w-full px-3 py-1.5 text-xs rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                />
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <label className="block text-[#5F6368] mb-0.5">Expires (hours)</label>
                    <input
                      type="number"
                      min={1}
                      max={720}
                      value={linkHours}
                      onChange={(e) => setLinkHours(Number(e.target.value))}
                      className="w-full px-3 py-1.5 rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[#5F6368] mb-0.5">Max views</label>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={linkMaxViews}
                      onChange={(e) => setLinkMaxViews(Number(e.target.value))}
                      className="w-full px-3 py-1.5 rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#131314] tabular-nums"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={linkAllowDownload}
                    onChange={(e) => setLinkAllowDownload(e.target.checked)}
                  />
                  Allow file download
                </label>
                <button
                  type="submit"
                  className="px-4 py-1.5 text-xs font-medium rounded-full border border-[#0B57D0] text-[#0B57D0] dark:text-[#A8C7FA] hover:bg-[#EDF2FC] dark:hover:bg-[#004A77]/40"
                >
                  Create Share Link
                </button>

                {createdUrl && (
                  <div className="p-3 rounded-xl bg-[#EDF2FC] dark:bg-[#004A77]/40 border border-[#C2E7FF] dark:border-[#004A77] space-y-1.5">
                    <p className="text-[11px] font-medium text-[#041E49] dark:text-[#C2E7FF]">
                      Link ready (copy now — only SHA-256 hash is stored)
                    </p>
                    <div className="flex items-center gap-2">
                      <input
                        readOnly
                        value={createdUrl}
                        className="flex-1 px-2.5 py-1 text-[11px] font-mono rounded-full border border-[#C2E7FF] dark:border-[#3C4043] bg-white dark:bg-[#131314]"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(createdUrl);
                          setCopiedUrl(true);
                          setTimeout(() => setCopiedUrl(false), 1800);
                        }}
                        className="p-1.5 rounded-full bg-[#0B57D0] text-white"
                        aria-label="Copy share URL"
                      >
                        {copiedUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                )}
              </form>
            )}

            {links.length > 0 && (
              <ul className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043] border-t border-[#E1E5EA] dark:border-[#3C4043] text-xs">
                {links.map((l) => (
                  <li key={l.id} className="py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium truncate">
                        {l.label || `Link #${l.id}`}
                      </p>
                      <p className="text-[11px] text-[#5F6368] font-mono tabular-nums">
                        {l.viewCount}/{l.maxViews} views · {l.isRevoked ? 'Revoked' : `Exp ${new Date(l.expiresAt).toLocaleDateString()}`}
                      </p>
                    </div>
                    {!l.isRevoked && canManage && (
                      <button
                        onClick={async () => {
                          await apiRevokeShareLink(l.id);
                          await loadDetail(file.id);
                        }}
                        className="text-[#B3261E] dark:text-[#F2B8B5] hover:underline whitespace-nowrap"
                      >
                        Revoke
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
