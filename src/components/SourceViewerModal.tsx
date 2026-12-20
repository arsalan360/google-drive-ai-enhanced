import { useEffect, useState } from 'react';
import {
  X,
  Download,
  FileText,
  ChevronLeft,
  ChevronRight,
  Quote,
  AlertCircle,
} from 'lucide-react';
import { apiDownloadFileBytes, apiGetFileDetail } from '../lib/api.ts';
import { formatBytes } from '../lib/format.ts';

export interface SourceViewerTarget {
  fileId: number;
  fileName: string;
  pageNumber?: number | null;
  quote?: string | null;
}

export function SourceViewerModal({
  target,
  onClose,
}: {
  target: SourceViewerTarget | null;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState<string>('');
  const [sizeBytes, setSizeBytes] = useState<number>(0);
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [page, setPage] = useState<number>(1);
  const [isPdf, setIsPdf] = useState<boolean>(false);

  useEffect(() => {
    if (!target) return;
    let active = true;
    let createdUrl: string | null = null;

    setLoading(true);
    setError(null);
    setPdfBlobUrl(null);
    setTextContent(null);
    setPage(target.pageNumber && target.pageNumber >= 1 ? target.pageNumber : 1);

    (async () => {
      try {
        const detail = await apiGetFileDetail(target.fileId);
        if (!active) return;
        const mime = detail.file.mimeType || 'application/octet-stream';
        const pdfCheck = mime.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(detail.file.name);
        setMimeType(mime);
        setSizeBytes(detail.file.sizeBytes);
        setIsPdf(pdfCheck);

        if (detail.file.isEncrypted) {
          throw new Error('This file is client-side encrypted. Open it in Drive Inspector to decrypt.');
        }

        if (pdfCheck) {
          const bytes = await apiDownloadFileBytes(target.fileId);
          if (!active) return;
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const blob = new Blob([copy], { type: 'application/pdf' });
          createdUrl = URL.createObjectURL(blob);
          setPdfBlobUrl(createdUrl);
        } else {
          let text = detail.previewText ?? '';
          if (!text) {
            const bytes = await apiDownloadFileBytes(target.fileId);
            if (!active) return;
            text = new TextDecoder().decode(bytes);
          }
          setTextContent(text);
        }
      } catch (err: unknown) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to open source document.');
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [target]);

  if (!target) return null;

  const handleDownload = async () => {
    try {
      const bytes = await apiDownloadFileBytes(target.fileId);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: mimeType || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = target.fileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    }
  };

  // Safe React text highlighting for matched verbatim quote inside text documents
  const renderHighlightedText = (fullText: string, quote?: string | null) => {
    const cleanQuote = quote?.trim();
    if (!cleanQuote || cleanQuote.length < 6) {
      return <span>{fullText}</span>;
    }
    const lowerFull = fullText.toLowerCase();
    const lowerQuote = cleanQuote.toLowerCase();
    const idx = lowerFull.indexOf(lowerQuote);
    if (idx === -1) {
      return <span>{fullText}</span>;
    }
    const before = fullText.slice(0, idx);
    const match = fullText.slice(idx, idx + cleanQuote.length);
    const after = fullText.slice(idx + cleanQuote.length);
    return (
      <>
        <span>{before}</span>
        <mark className="bg-[#FFF2B2] dark:bg-[#665200] text-[#1F1F1F] dark:text-[#FFF2B2] rounded px-0.5">
          {match}
        </mark>
        <span>{after}</span>
      </>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 lg:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl h-[88vh] bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-5 py-3.5 border-b border-[#E1E5EA] dark:border-[#3C4043] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <FileText
              className={`w-5 h-5 shrink-0 ${
                isPdf ? 'text-[#D93025]' : 'text-[#0B57D0] dark:text-[#A8C7FA]'
              }`}
            />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">{target.fileName}</h2>
              <p className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6] tabular-nums">
                {isPdf ? `PDF Document · Page ${page}` : 'Source Document'}
                {sizeBytes > 0 ? ` · ${formatBytes(sizeBytes)}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isPdf && (
              <div className="inline-flex items-center gap-1 px-1.5 py-1 rounded-full bg-[#F0F4F9] dark:bg-[#28292A] border border-[#E1E5EA] dark:border-[#3C4043] text-xs">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10"
                  aria-label="Previous page"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="px-1.5 font-mono tabular-nums">p.{page}</span>
                <button
                  onClick={() => setPage((p) => p + 1)}
                  className="p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10"
                  aria-label="Next page"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <button
              onClick={() => void handleDownload()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043] hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Download
            </button>
            <button
              onClick={onClose}
              aria-label="Close document viewer"
              className="p-1.5 rounded-full hover:bg-[#E9EEF6] dark:hover:bg-[#28292A] text-[#5F6368]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {target.quote && (
          <div className="px-5 py-2.5 bg-[#EDF2FC] dark:bg-[#004A77]/35 border-b border-[#C2E7FF] dark:border-[#004A77] flex items-start gap-2 text-xs text-[#041E49] dark:text-[#C2E7FF] shrink-0">
            <Quote className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <div className="min-w-0">
              <span className="font-semibold">
                Extracted Reference{target.pageNumber ? ` (Page ${target.pageNumber})` : ''}:{' '}
              </span>
              <span className="italic">“{target.quote}”</span>
            </div>
          </div>
        )}

        <div className="flex-1 min-h-0 bg-[#F8FAFD] dark:bg-[#131314] overflow-auto">
          {loading && (
            <div className="h-full flex items-center justify-center text-sm text-[#5F6368]">
              Loading source document...
            </div>
          )}

          {!loading && error && (
            <div className="h-full flex flex-col items-center justify-center gap-2 p-8 text-center">
              <AlertCircle className="w-7 h-7 text-[#B3261E] dark:text-[#F2B8B5]" />
              <p className="text-sm font-medium">Could not open document</p>
              <p className="text-xs text-[#5F6368] max-w-md">{error}</p>
            </div>
          )}

          {!loading && !error && isPdf && pdfBlobUrl && (
            <iframe
              key={`${target.fileId}-${page}`}
              src={`${pdfBlobUrl}#page=${page}&view=FitH`}
              title={target.fileName}
              className="w-full h-full border-0"
            />
          )}

          {!loading && !error && !isPdf && textContent !== null && (
            <pre className="p-6 text-xs font-mono leading-relaxed whitespace-pre-wrap text-[#1F1F1F] dark:text-[#E3E3E3]">
              {renderHighlightedText(textContent, target.quote)}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
