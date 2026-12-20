import { useEffect, useMemo, useState } from 'react';
import { Lock, RefreshCw, ShieldAlert, ExternalLink } from 'lucide-react';
import { apiGetKnowledgeGraph, type GraphEdge, type GraphNode } from '../lib/api.ts';
import { formatBytes } from '../lib/format.ts';

interface PositionedNode extends GraphNode {
  x: number;
  y: number;
}

const EDGE_COLORS: Record<GraphEdge['kind'], string> = {
  EXACT_DUP: '#0B57D0',
  NEAR_DUP: '#D97706',
  TOPIC: '#1E8E3E',
  SAME_FOLDER: '#94A3B8',
};

const EDGE_LABELS: Record<GraphEdge['kind'], string> = {
  EXACT_DUP: 'Exact SHA-256 Match',
  NEAR_DUP: 'Near-Duplicate (SimHash)',
  TOPIC: 'Shared Concept Keywords',
  SAME_FOLDER: 'Same Folder',
};

export function KnowledgeGraphView({ onOpenFile }: { onOpenFile: (fileId: number) => void }) {
  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeEdgeKinds, setActiveEdgeKinds] = useState<Set<GraphEdge['kind']>>(
    new Set(['EXACT_DUP', 'NEAR_DUP', 'TOPIC', 'SAME_FOLDER']),
  );
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);

  const loadGraph = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiGetKnowledgeGraph();
      setNodes(data.nodes);
      setEdges(data.edges);
      if (data.nodes.length > 0 && selectedId === null) {
        setSelectedId(data.nodes[0].id);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to build knowledge graph.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadGraph();
  }, []);

  const toggleEdgeKind = (kind: GraphEdge['kind']) => {
    setActiveEdgeKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  };

  // Deterministic circular-cluster layout grouped by folder
  const positioned = useMemo<PositionedNode[]>(() => {
    const W = 840;
    const H = 500;
    const cx = W / 2;
    const cy = H / 2;
    const count = nodes.length;
    if (count === 0) return [];
    if (count === 1) return [{ ...nodes[0], x: cx, y: cy }];

    const sorted = [...nodes].sort((a, b) => a.folderName.localeCompare(b.folderName));
    const radius = Math.min(185, 95 + count * 12);

    return sorted.map((node, idx) => {
      const angle = (idx / count) * Math.PI * 2 - Math.PI / 2;
      const ringJitter = idx % 2 === 0 ? 1 : 0.78;
      return {
        ...node,
        x: cx + Math.cos(angle) * radius * (count > 5 ? ringJitter : 1),
        y: cy + Math.sin(angle) * radius * (count > 5 ? ringJitter : 1),
      };
    });
  }, [nodes]);

  const nodeMap = useMemo(() => new Map(positioned.map((n) => [n.id, n])), [positioned]);

  const visibleEdges = useMemo(
    () => edges.filter((e) => activeEdgeKinds.has(e.kind)),
    [edges, activeEdgeKinds],
  );

  const focusId = hoveredId ?? selectedId;
  const connectedIds = useMemo(() => {
    const s = new Set<number>();
    if (focusId === null) return s;
    s.add(focusId);
    for (const e of visibleEdges) {
      if (e.source === focusId) s.add(e.target);
      if (e.target === focusId) s.add(e.source);
    }
    return s;
  }, [focusId, visibleEdges]);

  const selectedNode = selectedId !== null ? nodeMap.get(selectedId) ?? null : null;
  const selectedEdges = useMemo(
    () =>
      selectedNode
        ? visibleEdges.filter((e) => e.source === selectedNode.id || e.target === selectedNode.id)
        : [],
    [selectedNode, visibleEdges],
  );

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Knowledge Graph</h1>
          <p className="text-sm text-[#5F6368] dark:text-[#9AA0A6] mt-1">
            Interactive relationship map connecting every ACL-accessible file by exact SHA-256 hash, SimHash similarity, shared content keywords, and folder hierarchy.
          </p>
        </div>

        <button
          onClick={() => void loadGraph()}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-full border border-[#DADCE0] dark:border-[#3C4043] bg-white dark:bg-[#1E1F20] hover:bg-[#F1F3F4] dark:hover:bg-[#28292A] whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Rebuild Graph
        </button>
      </div>

      {/* Edge filter toggles */}
      <div className="flex flex-wrap items-center gap-2">
        {(Object.keys(EDGE_LABELS) as GraphEdge['kind'][]).map((kind) => {
          const active = activeEdgeKinds.has(kind);
          return (
            <button
              key={kind}
              onClick={() => toggleEdgeKind(kind)}
              className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-full border transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[#C2E7FF]/70 dark:bg-[#004A77]/60 border-[#0B57D0]/30 text-[#041E49] dark:text-[#C2E7FF]'
                  : 'bg-white dark:bg-[#1E1F20] border-[#DADCE0] dark:border-[#3C4043] text-[#5F6368] dark:text-[#9AA0A6] opacity-70'
              }`}
            >
              <span
                className="w-2.5 h-0.5 rounded-full"
                style={{ backgroundColor: EDGE_COLORS[kind] }}
              />
              {EDGE_LABELS[kind]}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_300px] gap-4 items-stretch">
        <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl overflow-hidden min-h-[460px] flex items-center justify-center relative">
          {loading ? (
            <p className="text-sm text-[#5F6368] dark:text-[#9AA0A6]">Computing file relationships...</p>
          ) : positioned.length === 0 ? (
            <p className="text-sm text-[#5F6368] dark:text-[#9AA0A6]">Upload files to visualize relationships.</p>
          ) : (
            <svg viewBox="0 0 840 500" className="w-full h-full max-h-[520px]">
              {/* Edges */}
              {visibleEdges.map((edge, idx) => {
                const src = nodeMap.get(edge.source);
                const tgt = nodeMap.get(edge.target);
                if (!src || !tgt) return null;
                const dimmed =
                  focusId !== null && edge.source !== focusId && edge.target !== focusId;
                return (
                  <g key={idx} opacity={dimmed ? 0.14 : 0.9}>
                    <line
                      x1={src.x}
                      y1={src.y}
                      x2={tgt.x}
                      y2={tgt.y}
                      stroke={EDGE_COLORS[edge.kind]}
                      strokeWidth={edge.kind === 'EXACT_DUP' ? 3 : edge.kind === 'NEAR_DUP' ? 2.4 : 1.6}
                      strokeDasharray={edge.kind === 'NEAR_DUP' ? '6 4' : undefined}
                    />
                  </g>
                );
              })}

              {/* Nodes */}
              {positioned.map((node) => {
                const isSelected = node.id === selectedId;
                const dimmed = focusId !== null && !connectedIds.has(node.id);
                const fill = node.isEncrypted
                  ? '#7C3AED'
                  : node.riskLevel === 'CRITICAL' || node.riskLevel === 'HIGH'
                    ? '#D93025'
                    : node.mimeType.includes('json')
                      ? '#188038'
                      : '#0B57D0';

                const shortLabel =
                  node.name.length > 20 ? `${node.name.slice(0, 18)}…` : node.name;

                return (
                  <g
                    key={node.id}
                    transform={`translate(${node.x}, ${node.y})`}
                    opacity={dimmed ? 0.28 : 1}
                    className="cursor-pointer transition-opacity duration-150"
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={() => setSelectedId(node.id)}
                  >
                    <circle
                      r={isSelected ? 24 : 19}
                      fill={fill}
                      fillOpacity={0.14}
                      stroke={fill}
                      strokeWidth={isSelected ? 2.8 : 1.6}
                    />
                    <circle r={6} fill={fill} />
                    <text
                      y={36}
                      textAnchor="middle"
                      className="text-[11px] font-medium fill-[#1F1F1F] dark:fill-[#E3E3E3]"
                    >
                      {shortLabel}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>

        {/* Selected Node Details */}
        <aside className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 flex flex-col space-y-4">
          {selectedNode ? (
            <>
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  {selectedNode.isEncrypted && (
                    <Lock className="w-4 h-4 text-violet-600 shrink-0" />
                  )}
                  {(selectedNode.riskLevel === 'HIGH' || selectedNode.riskLevel === 'CRITICAL') && (
                    <ShieldAlert className="w-4 h-4 text-[#D93025] shrink-0" />
                  )}
                  <h2 className="text-sm font-semibold truncate">{selectedNode.name}</h2>
                </div>
                <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6] tabular-nums">
                  {selectedNode.folderName} · {formatBytes(selectedNode.sizeBytes)} · Risk: {selectedNode.riskLevel}
                </p>
              </div>

              <button
                onClick={() => onOpenFile(selectedNode.id)}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open in Inspector
              </button>

              {selectedNode.keywords.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-[#E1E5EA] dark:border-[#3C4043]">
                  <p className="text-xs font-medium text-[#5F6368] dark:text-[#9AA0A6]">
                    Extracted Concepts
                  </p>
                  <p className="text-xs font-mono text-[#1F1F1F] dark:text-[#E3E3E3] leading-relaxed">
                    {selectedNode.keywords.join(' · ')}
                  </p>
                </div>
              )}

              <div className="space-y-2 pt-2 border-t border-[#E1E5EA] dark:border-[#3C4043] flex-1 overflow-y-auto">
                <p className="text-xs font-medium text-[#5F6368] dark:text-[#9AA0A6] tabular-nums">
                  Connections ({selectedEdges.length})
                </p>
                {selectedEdges.length === 0 ? (
                  <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6]">
                    No connections match active filters.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {selectedEdges.map((edge, idx) => {
                      const otherId =
                        edge.source === selectedNode.id ? edge.target : edge.source;
                      const other = nodeMap.get(otherId);
                      if (!other) return null;
                      return (
                        <li key={idx} className="text-xs space-y-0.5">
                          <button
                            onClick={() => setSelectedId(other.id)}
                            className="font-medium text-[#0B57D0] dark:text-[#A8C7FA] hover:underline truncate block max-w-full text-left"
                          >
                            {other.name}
                          </button>
                          <p className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6]">
                            {edge.label}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </>
          ) : (
            <p className="text-xs text-[#5F6368] dark:text-[#9AA0A6]">
              Click any node in the graph to inspect its concepts and linked files.
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}
