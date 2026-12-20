import { useEffect, useState } from 'react';
import { apiGetTelemetry, type TelemetryData } from '../lib/api.ts';
import { formatBytes, formatShortSha } from '../lib/format.ts';

export function TelemetryView() {
  const [data, setData] = useState<TelemetryData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiGetTelemetry()
      .then(setData)
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : 'Unable to load storage telemetry.'),
      );
  }, []);

  if (error) {
    return <div className="p-6 text-sm text-[#B3261E] dark:text-[#F2B8B5]">{error}</div>;
  }

  if (!data) {
    return <div className="p-6 text-sm text-[#5F6368] dark:text-[#9AA0A6]">Loading storage telemetry...</div>;
  }

  const metrics = [
    { label: 'Logical Size (All Versions)', value: formatBytes(data.logicalBytes) },
    { label: 'Physical Storage (Unique Blobs)', value: formatBytes(data.physicalBytes) },
    {
      label: 'Deduplication Savings',
      value: `${formatBytes(data.savedBytes)} (${data.dedupRatioPercent}%)`,
    },
    { label: 'Client-Side Encrypted Files', value: String(data.encryptedCount) },
    { label: 'Accessible Files / Versions', value: `${data.totalFiles} / ${data.totalVersions}` },
    { label: 'Active Share Links', value: String(data.activeShareLinks) },
  ];

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-6">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-[22px] font-normal tracking-tight text-[#1F1F1F] dark:text-[#E3E3E3]">
            Storage Telemetry
          </h1>
          <p className="text-sm text-[#444746] dark:text-[#C4C7C5] mt-1">
            Live PostgreSQL metrics comparing logical version volume against SHA-256 deduplicated object storage. Active driver: <span className="font-mono">{data.storageDriver === 's3' ? 'S3 / MinIO' : 'Local Path-Confined Store'}</span>.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {metrics.map((m) => (
          <div
            key={m.label}
            className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-4 space-y-1"
          >
            <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6]">{m.label}</p>
            <p className="text-xl font-medium font-mono tabular-nums">{m.value}</p>
          </div>
        ))}
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-medium">Logical vs. Physical Utilization</h2>
        <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 space-y-3">
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs tabular-nums">
              <span>Logical bytes ({data.totalVersions} versions)</span>
              <span className="font-mono">{formatBytes(data.logicalBytes)}</span>
            </div>
            <div className="h-2.5 bg-[#E9EEF6] dark:bg-[#2A2D31] rounded-full overflow-hidden">
              <div className="h-full bg-[#9AA0A6] dark:bg-[#5F6368] w-full" />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs tabular-nums">
              <span>Physical bytes ({data.uniqueBlobs} unique SHA-256 blobs)</span>
              <span className="font-mono">{formatBytes(data.physicalBytes)}</span>
            </div>
            <div className="h-2.5 bg-[#E9EEF6] dark:bg-[#2A2D31] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#0B57D0] dark:bg-[#A8C7FA]"
                style={{
                  width: `${
                    data.logicalBytes > 0
                      ? Math.min(100, Math.round((data.physicalBytes / data.logicalBytes) * 100))
                      : 0
                  }%`,
                }}
              />
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium">Deduplicated Content Groups</h2>
        {data.dedupGroups.length === 0 ? (
          <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-6 text-sm text-[#5F6368] dark:text-[#9AA0A6]">
            No duplicate files detected yet. Uploading the same file twice will automatically reuse its existing SHA-256 object blob and appear here.
          </div>
        ) : (
          <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#E1E5EA] dark:border-[#3C4043] text-[#5F6368] dark:text-[#9AA0A6]">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Sample File</th>
                  <th className="py-2.5 px-4 font-medium">SHA-256</th>
                  <th className="py-2.5 px-4 font-medium text-right">References</th>
                  <th className="py-2.5 px-4 font-medium text-right">Saved</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043]">
                {data.dedupGroups.map((g) => (
                  <tr key={g.sha256}>
                    <td className="py-2.5 px-4 font-medium">{g.sampleName}</td>
                    <td className="py-2.5 px-4 font-mono tabular-nums">{formatShortSha(g.sha256)}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">{g.fileCount}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {formatBytes(g.savedBytes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
