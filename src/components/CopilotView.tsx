import { useEffect, useState } from 'react';
import { Send, ShieldCheck, FileText, CheckCircle2, XCircle } from 'lucide-react';
import {
  apiCancelProposal,
  apiConfirmProposal,
  apiListProposals,
  apiQueryCopilot,
  type CopilotCitation,
  type CopilotProposal,
} from '../lib/api.ts';

interface CopilotTurn {
  prompt: string;
  answer: string;
  citations: CopilotCitation[];
  proposal: CopilotProposal | null;
  policyContext: { accessibleFilesScanned: number; encryptedFilesExcluded: number };
}

export function CopilotView({
  currentFolderId,
  onOpenFile,
  onWorkspaceChanged,
}: {
  currentFolderId: number | null;
  onOpenFile: (fileId: number) => void;
  onWorkspaceChanged: (msg: string) => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [turns, setTurns] = useState<CopilotTurn[]>([]);
  const [recentProposals, setRecentProposals] = useState<CopilotProposal[]>([]);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);

  const loadProposals = async () => {
    try {
      const res = await apiListProposals();
      setRecentProposals(res.proposals);
    } catch {
      // Ignore silent history load failure
    }
  };

  useEffect(() => {
    void loadProposals();
  }, []);

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || loading) return;
    setError(null);
    setLoading(true);
    const submitted = prompt.trim();
    try {
      const res = await apiQueryCopilot(submitted, currentFolderId);
      setTurns((prev) => [
        {
          prompt: submitted,
          answer: res.answer,
          citations: res.citations,
          proposal: res.proposal,
          policyContext: res.policyContext,
        },
        ...prev,
      ]);
      setPrompt('');
      await loadProposals();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'AI Copilot query failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleConfirm = async (proposalId: string) => {
    setBusyProposalId(proposalId);
    setError(null);
    try {
      const res = await apiConfirmProposal(proposalId);
      setTurns((prev) =>
        prev.map((t) =>
          t.proposal?.id === proposalId
            ? { ...t, proposal: { ...t.proposal, status: 'EXECUTED' } }
            : t,
        ),
      );
      await loadProposals();
      onWorkspaceChanged(`Executed Copilot action: ${res.actionType}`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to execute proposal.');
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleCancel = async (proposalId: string) => {
    setBusyProposalId(proposalId);
    try {
      await apiCancelProposal(proposalId);
      setTurns((prev) =>
        prev.map((t) =>
          t.proposal?.id === proposalId
            ? { ...t, proposal: { ...t.proposal, status: 'CANCELLED' } }
            : t,
        ),
      );
      await loadProposals();
    } finally {
      setBusyProposalId(null);
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-6">
      <div className="space-y-1">
        <h1 className="text-[22px] font-normal tracking-tight text-[#1F1F1F] dark:text-[#E3E3E3]">
          AI File Copilot
        </h1>
        <p className="text-sm text-[#444746] dark:text-[#C4C7C5]">
          Policy-gated workspace assistant. Answers strictly use files permitted by your ACL, exclude client-side encrypted payloads, cite exact sources, log every action, and require dry-run confirmation before any mutation.
        </p>
      </div>

      <form onSubmit={handleAsk} className="space-y-3">
        <div className="flex gap-2">
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Ask about your documents or request an action (e.g. 'Summarize our architecture spec' or 'Star system-architecture.md')"
            className="flex-1 px-4 py-2.5 text-sm rounded-full border border-[#E1E5EA] dark:border-[#3C4043] bg-[#E9EEF6]/60 dark:bg-[#2A2D31] focus:outline-none focus:ring-2 focus:ring-[#0B57D0] focus:bg-white dark:focus:bg-[#1E1F20]"
          />
          <button
            type="submit"
            disabled={loading || !prompt.trim()}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            <Send className="w-4 h-4" />
            {loading ? 'Analyzing...' : 'Ask Copilot'}
          </button>
        </div>

        <div className="flex flex-wrap gap-3 text-xs text-[#5F6368] dark:text-[#9AA0A6] px-1">
          <span>Try:</span>
          {[
            'Summarize the security features in system-architecture.md',
            'What roles are defined in acl-matrix-policy.json?',
            'Create a folder named Q4 Reviews',
          ].map((sample) => (
            <button
              key={sample}
              type="button"
              onClick={() => setPrompt(sample)}
              className="text-[#0B57D0] dark:text-[#A8C7FA] hover:underline text-left"
            >
              {sample}
            </button>
          ))}
        </div>
      </form>

      {error && (
        <div className="p-3.5 rounded-xl bg-[#FCE8E6] dark:bg-[#601410]/40 border border-[#F2B8B5] dark:border-[#8C1D18] text-sm text-[#B3261E] dark:text-[#F2B8B5]">
          {error}
        </div>
      )}

      <div className="space-y-4">
        {turns.map((turn, idx) => (
          <div
            key={idx}
            className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-4 border-b border-[#E1E5EA] dark:border-[#3C4043] pb-3">
              <p className="text-sm font-medium">{turn.prompt}</p>
              <span className="text-[11px] text-[#5F6368] dark:text-[#9AA0A6] whitespace-nowrap tabular-nums shrink-0">
                ACL-filtered · {turn.policyContext.accessibleFilesScanned} files · {turn.policyContext.encryptedFilesExcluded} encrypted excluded
              </span>
            </div>

            <p className="text-sm text-[#1F1F1F] dark:text-[#E3E3E3] whitespace-pre-wrap leading-relaxed">
              {turn.answer}
            </p>

            {turn.citations.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-[#E1E5EA] dark:border-[#3C4043]">
                <p className="text-xs font-medium text-[#5F6368] dark:text-[#9AA0A6]">
                  Source Citations
                </p>
                <ul className="space-y-1.5">
                  {turn.citations.map((c, cIdx) => (
                    <li
                      key={cIdx}
                      className="text-xs flex items-start gap-2 text-[#444746] dark:text-[#C4C7C5]"
                    >
                      <FileText className="w-3.5 h-3.5 text-[#5F6368] mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <button
                          onClick={() => onOpenFile(c.fileId)}
                          className="font-medium text-[#0B57D0] dark:text-[#A8C7FA] hover:underline"
                        >
                          {c.fileName} (v{c.versionNumber})
                        </button>
                        <span className="text-[#5F6368] dark:text-[#9AA0A6]"> — “{c.snippet}”</span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {turn.proposal && (
              <div className="p-4 rounded-xl bg-[#F8FAFD] dark:bg-[#131314] border border-[#E1E5EA] dark:border-[#3C4043] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <ShieldCheck className="w-4 h-4 text-[#0B57D0] dark:text-[#A8C7FA]" />
                    Dry-Run Confirmation · {turn.proposal.actionType}
                  </div>
                  <span className="text-xs font-mono text-[#5F6368]">{turn.proposal.status}</span>
                </div>
                <p className="text-sm font-medium">{turn.proposal.summary}</p>
                <p className="text-xs text-[#444746] dark:text-[#C4C7C5]">
                  {turn.proposal.impactPreview}
                </p>

                {turn.proposal.status === 'PENDING' && (
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      onClick={() => void handleConfirm(turn.proposal!.id)}
                      disabled={busyProposalId === turn.proposal.id}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Confirm & Execute
                    </button>
                    <button
                      onClick={() => void handleCancel(turn.proposal!.id)}
                      disabled={busyProposalId === turn.proposal.id}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-full border border-[#C4C7C5] dark:border-[#5F6368] hover:bg-[#E9EEF6] dark:hover:bg-[#2A2D31]"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {recentProposals.length > 0 && (
        <section className="pt-4 border-t border-[#E1E5EA] dark:border-[#3C4043] space-y-2">
          <h2 className="text-sm font-medium">Recent Dry-Run Proposals</h2>
          <div className="bg-white dark:bg-[#1E1F20] border border-[#E1E5EA] dark:border-[#3C4043] rounded-2xl overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#E1E5EA] dark:border-[#3C4043] text-[#5F6368] dark:text-[#9AA0A6]">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Action</th>
                  <th className="py-2.5 px-4 font-medium">Summary</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Control</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E1E5EA] dark:divide-[#3C4043]">
                {recentProposals.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 px-4 font-mono whitespace-nowrap">{p.actionType}</td>
                    <td className="py-2.5 px-4">{p.summary}</td>
                    <td className="py-2.5 px-4 font-mono whitespace-nowrap">{p.status}</td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      {p.status === 'PENDING' ? (
                        <button
                          onClick={() => void handleConfirm(p.id)}
                          disabled={busyProposalId === p.id}
                          className="text-[#0B57D0] dark:text-[#A8C7FA] font-medium hover:underline"
                        >
                          Execute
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
        </section>
      )}
    </div>
  );
}
