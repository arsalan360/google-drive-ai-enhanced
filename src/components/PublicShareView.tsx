import { useEffect, useState } from 'react';
import { Download, Lock, AlertCircle, FileText, ShieldCheck } from 'lucide-react';
import { decryptBufferClientSide, type ClientEncryptionMeta } from '../lib/crypto.ts';
import { formatBytes, formatShortSha } from '../lib/format.ts';
import { GoogleDriveLogo } from './GoogleDriveLogo.tsx';

interface PublicShareResponse {
  link: {
    id: number;
    label: string | null;
    expiresAt: string;
    maxViews: number;
    viewCount: number;
    allowDownload: boolean;
  };
  file: {
    id: number;
    name: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    isEncrypted: boolean;
    encryptionMeta: ClientEncryptionMeta | null;
    previewText: string | null;
    updatedAt: string;
  };
}

export function PublicShareView({ token, onBack }: { token: string; onBack: () => void }) {
  const [data, setData] = useState<PublicShareResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [passphrase, setPassphrase] = useState('');
  const [decryptedText, setDecryptedText] = useState<string | null>(null);
  const [decryptError, setDecryptError] = useState<string | null>(null);
  const [decrypting, setDecrypting] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch(`/api/public/share/${encodeURIComponent(token)}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error((body as { error?: string }).error || 'Share link is unavailable.');
        }
        return body as PublicShareResponse;
      })
      .then((body) => {
        if (active) setData(body);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load shared file.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleDecryptDownload = async (download: boolean) => {
    if (!data?.file.encryptionMeta || !passphrase) return;
    setDecryptError(null);
    setDecrypting(true);
    try {
      const res = await fetch(`/api/public/share/${encodeURIComponent(token)}/download`);
      if (!res.ok) throw new Error('Unable to fetch encrypted payload.');
      const cipher = new Uint8Array(await res.arrayBuffer());
      const plain = await decryptBufferClientSide(cipher, passphrase, data.file.encryptionMeta);
      const mime = data.file.encryptionMeta.originalMimeType || 'application/octet-stream';

      if (download) {
        const copy = new Uint8Array(plain.byteLength);
        copy.set(plain);
        const blob = new Blob([copy], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = data.file.name;
        a.click();
        URL.revokeObjectURL(url);
      } else if (mime.startsWith('text/') || mime === 'application/json') {
        setDecryptedText(new TextDecoder().decode(plain));
      } else {
        setDecryptedText(`Decrypted ${formatBytes(plain.byteLength)} (${mime}). Click Decrypt & Download to save.`);
      }
    } catch {
      setDecryptError('Decryption failed. Verify the passphrase is exact.');
    } finally {
      setDecrypting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFD] dark:bg-[#131314] text-[#1F1F1F] dark:text-[#E3E3E3] flex flex-col">
      <header className="h-16 border-b border-[#E1E5EA] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20] px-6 flex items-center justify-between">
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <GoogleDriveLogo className="w-7 h-7" />
          <span className="text-lg font-medium tracking-tight">Google Drive</span>
        </div>
        <button
          onClick={onBack}
          className="text-sm font-medium text-[#0B57D0] dark:text-[#A8C7FA] hover:underline whitespace-nowrap shrink-0"
        >
          Open Drive
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-2xl bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-6 shadow-sm">
          {loading && (
            <div className="space-y-3 animate-pulse">
              <div className="h-6 bg-[#E9EEF6] dark:bg-[#2A2D31] rounded w-1/2" />
              <div className="h-4 bg-[#E9EEF6] dark:bg-[#2A2D31] rounded w-2/3" />
              <div className="h-32 bg-[#F8FAFD] dark:bg-[#131314] rounded-xl" />
            </div>
          )}

          {!loading && error && (
            <div className="py-8 text-center space-y-3">
              <AlertCircle className="w-8 h-8 text-[#B3261E] dark:text-[#F2B8B5] mx-auto" />
              <h1 className="text-lg font-medium">Link Unavailable</h1>
              <p className="text-sm text-[#444746] dark:text-[#C4C7C5] max-w-md mx-auto">
                {error}
              </p>
            </div>
          )}

          {!loading && data && (
            <div className="space-y-5">
              <div className="flex items-start justify-between gap-4 border-b border-[#E1E5EA] dark:border-[#3C4043] pb-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {data.file.isEncrypted ? (
                      <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    ) : (
                      <FileText className="w-4 h-4 text-[#0B57D0] dark:text-[#A8C7FA] shrink-0" />
                    )}
                    <h1 className="text-lg font-medium truncate">{data.file.name}</h1>
                  </div>
                  <p className="mt-1 text-xs text-[#5F6368] dark:text-[#9AA0A6] tabular-nums">
                    {formatBytes(data.file.sizeBytes)} · SHA-256 {formatShortSha(data.file.sha256)} · Views {data.link.viewCount} / {data.link.maxViews} · Expires {new Date(data.link.expiresAt).toLocaleString()}
                  </p>
                </div>

                {data.link.allowDownload && !data.file.isEncrypted && (
                  <a
                    href={`/api/public/share/${encodeURIComponent(token)}/download`}
                    className="inline-flex items-center gap-2 px-5 py-2 text-sm font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white whitespace-nowrap shrink-0 transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    Download
                  </a>
                )}
              </div>

              {data.file.isEncrypted && (
                <div className="space-y-3 p-4 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60">
                  <div className="flex items-center gap-2 text-sm font-medium text-amber-900 dark:text-amber-200">
                    <ShieldCheck className="w-4 h-4" />
                    Client-Side Encrypted (AES-256-GCM)
                  </div>
                  <p className="text-xs text-amber-800 dark:text-amber-300">
                    This file is decrypted exclusively in your browser. Your passphrase is never sent to the server.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="password"
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder="Enter decryption passphrase"
                      className="flex-1 min-w-[200px] px-3.5 py-2 text-sm rounded-xl border border-[#C4C7C5] dark:border-[#5F6368] bg-white dark:bg-[#131314]"
                    />
                    <button
                      onClick={() => handleDecryptDownload(false)}
                      disabled={decrypting || !passphrase}
                      className="px-4 py-2 text-sm font-medium rounded-full border border-[#C4C7C5] dark:border-[#5F6368] hover:bg-[#E9EEF6] dark:hover:bg-[#2A2D31] disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {decrypting ? 'Decrypting...' : 'Preview'}
                    </button>
                    {data.link.allowDownload && (
                      <button
                        onClick={() => handleDecryptDownload(true)}
                        disabled={decrypting || !passphrase}
                        className="px-4 py-2 text-sm font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        Decrypt & Download
                      </button>
                    )}
                  </div>
                  {decryptError && (
                    <p className="text-xs text-[#B3261E] dark:text-[#F2B8B5]">{decryptError}</p>
                  )}
                </div>
              )}

              {(data.file.previewText || decryptedText) && (
                <pre className="p-4 rounded-xl bg-[#F8FAFD] dark:bg-[#131314] border border-[#E1E5EA] dark:border-[#3C4043] text-xs font-mono leading-relaxed overflow-auto max-h-96 whitespace-pre-wrap">
                  {decryptedText ?? data.file.previewText}
                </pre>
              )}

              {!data.file.isEncrypted && !data.file.previewText && (
                <p className="text-sm text-[#5F6368] dark:text-[#9AA0A6] py-6 text-center">
                  Inline preview is not available for this binary file type.
                </p>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
