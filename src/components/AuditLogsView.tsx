import { useEffect, useState } from 'react';
import { ShieldCheck, ShieldAlert } from 'lucide-react';
import {
  apiGetAuditLogs,
  apiVerifyAuditChain,
  type AuditLogRow,
  type AuditVerifyResult,
} from '../lib/api.ts';
import { formatShortSha } from '../lib/format.ts';

export function AuditLogsView() {
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [filterOutcome, setFilterOutcome] = useState<string>('ALL');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<AuditVerifyResult | null>(null);

  useEffect(() => {
    apiGetAuditLogs(150)
      .then(setLogs)
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : 'Unable to load audit logs.'),
      )
      .finally(() => setLoading(false));
  }, []);

  const handleVerify = async () => {
    setVerifying(true);
    setError(null);
    try {
      const res = await apiVerifyAuditChain();
      setVerifyResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Chain verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  const filtered =
    filterOutcome === 'ALL'
      ? logs
      : logs.filter((l) => l.outcome === filterOutcome);

  const outcomeClass = (outcome: AuditLogRow['outcome']) => {
    if (outcome === 'DENIED' || outcome === 'FAILED') return 'text-[#B3261E] dark:text-[#F2B8B5]';
    if (outcome === 'DRY_RUN') return 'text-[#C26401] dark:text-[#FDD663]';
    if (outcome === 'EXECUTED' || outcome === 'ALLOWED') return 'text-[#188038] dark:text-[#81C995]';
    return 'text-[#5F6368] dark:text-[#9AA0A6]';
  };

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Audit Logs & Hash Chain</h1>
          <p className="text-sm text-[#5F6368] dark:text-[#9AA0A6] mt-1">
            Append-only tamper-evident ledger where every new event links to the previous SHA-256 entry hash.
          </p>
        </div>

        <button
          onClick={() => void handleVerify()}
          disabled={verifying}
          className="inline-flex items-center gap-2 px-5 py-2 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white disabled:opacity-50 whitespace-nowrap"
        >
          <ShieldCheck className="w-4 h-4" />
          {verifying ? 'Verifying Chain...' : 'Verify Audit Chain'}
        </button>
      </div>

      {verifyResult && (
        <div
          className={`p-4 rounded-2xl border flex items-start gap-3 text-xs ${
            verifyResult.valid
              ? 'bg-[#E6F4EA] dark:bg-[#137333]/25 border-[#CEEAD6] dark:border-[#1E8E3E]/40 text-[#137333] dark:text-[#81C995]'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-[#B3261E] dark:text-[#F2B8B5]'
          }`}
        >
          {verifyResult.valid ? (
            <ShieldCheck className="w-5 h-5 shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
          )}
          <div className="space-y-1">
            <p className="font-semibold text-sm">
              {verifyResult.valid ? 'Cryptographic Chain Verified' : 'Chain Integrity Break Detected'}
            </p>
            <p>{verifyResult.reason}</p>
            <p className="font-mono tabular-nums opacity-90">
              Verified {verifyResult.verifiedEntries} / {verifyResult.hashedEntries} chained entries
              {verifyResult.headHash ? ` · Head ${formatShortSha(verifyResult.headHash)}` : ''}
            </p>
          </div>
        </div>
      )}

      <div className="flex items-center gap-1 p-1 bg-[#E9EEF6] dark:bg-[#28292A] rounded-full w-fit">
        {['ALL', 'ALLOWED', 'DRY_RUN', 'EXECUTED', 'DENIED'].map((opt) => (
          <button
            key={opt}
            onClick={() => setFilterOutcome(opt)}
            className={`px-3 py-1.5 text-xs font-medium rounded-full whitespace-nowrap transition-colors ${
              filterOutcome === opt
                ? 'bg-white dark:bg-[#1E1F20] text-[#1F1F1F] dark:text-[#E3E3E3] shadow-xs'
                : 'text-[#5F6368] dark:text-[#9AA0A6] hover:text-[#1F1F1F] dark:hover:text-[#E3E3E3]'
            }`}
          >
            {opt === 'ALL' ? 'All' : opt.replace('_', ' ')}
          </button>
        ))}
      </div>

      {error && <p className="text-sm text-[#B3261E] dark:text-[#F2B8B5]">{error}</p>}

      <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#E1E5EA] dark:border-[#3C4043] text-[#5F6368] dark:text-[#9AA0A6]">
            <tr>
              <th className="py-3 px-4 font-medium">Timestamp</th>
              <th className="py-3 px-4 font-medium">Actor</th>
              <th className="py-3 px-4 font-medium">Action</th>
              <th className="py-3 px-4 font-medium">Resource</th>
              <th className="py-3 px-4 font-medium">Chain Hash</th>
              <th className="py-3 px-4 font-medium">Outcome</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043]">
            {loading && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-[#5F6368]">
                  Loading audit logs...
                </td>
              </tr>
            )}
            {!loading && filtered.length === 0 && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-[#5F6368]">
                  No audit events match this filter yet.
                </td>
              </tr>
            )}
            {filtered.map((row) => (
              <tr key={row.id} className="hover:bg-[#F8FAFD] dark:hover:bg-[#28292A]/60">
                <td className="py-2.5 px-4 font-mono tabular-nums whitespace-nowrap text-[#5F6368] dark:text-[#9AA0A6]">
                  {new Date(row.createdAt).toLocaleString()}
                </td>
                <td className="py-2.5 px-4 whitespace-nowrap">{row.actorEmail}</td>
                <td className="py-2.5 px-4 font-mono whitespace-nowrap">{row.action}</td>
                <td className="py-2.5 px-4 truncate max-w-[200px]">
                  {row.resourceName || `${row.resourceType}${row.resourceId ? ` #${row.resourceId}` : ''}`}
                </td>
                <td className="py-2.5 px-4 font-mono tabular-nums text-[#5F6368] dark:text-[#9AA0A6] whitespace-nowrap">
                  {row.entryHash ? formatShortSha(row.entryHash) : 'legacy'}
                </td>
                <td className={`py-2.5 px-4 font-medium whitespace-nowrap ${outcomeClass(row.outcome)}`}>
                  {row.outcome}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
