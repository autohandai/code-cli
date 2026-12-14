import type { AgentReactLoopHost } from './ReactLoopRunner.js';
import type { TurnAdvisor, AdvisorCheckpoint, AdvisorReview } from './CheckpointAdvisor.js';
import { WorkspaceChangeCapture, WorkspaceChangeCaptureBudgetError, type WorkspaceChangeCheckpoint } from './WorkspaceChangeCapture.js';

type ReviewHost = Pick<AgentReactLoopHost, 'runtime' | 'workspaceChangeCaptureDisabled' | 'writeDebugLine'
  | 'captureAdvisorDiff' | 'setSpinnerStatus' | 'conversation'>;

export function createTurnReviewEvidence(
  host: ReviewHost, workspaceChangeCapture: WorkspaceChangeCapture | null, signal: AbortSignal, debugMode: boolean,
) {
  // What the workspace looked like before this turn's first tool ran, so a completion review
  // can tell uncommitted work that was already there from work this turn did.
  let turnChangeCapture: WorkspaceChangeCapture | null = null;
  let turnBaseline: WorkspaceChangeCheckpoint | undefined;
  const recordTurnBaseline = async (): Promise<void> => {
    if (host.workspaceChangeCaptureDisabled || turnChangeCapture) return;
    try {
      turnChangeCapture = workspaceChangeCapture ?? await WorkspaceChangeCapture.create(host.runtime.workspaceRoot);
      turnBaseline = await turnChangeCapture.begin();
    } catch (error) {
      signal.throwIfAborted();
      if (debugMode) host.writeDebugLine(`[DEBUG] Turn baseline unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const consultAdvisor = async (advisor: TurnAdvisor, checkpoint: AdvisorCheckpoint, evidence: string): Promise<AdvisorReview> => {
    host.setSpinnerStatus(`Moa reviewing ${checkpoint.replaceAll('_', ' ')}... (esc to interrupt)`);
    let context = evidence;
    if (checkpoint === 'commit' || checkpoint === 'completion') {
      let unavailableDiffReason: string | undefined;
      if (checkpoint === 'completion' && (host.workspaceChangeCaptureDisabled || workspaceChangeCapture?.hasExceededBudget())) {
        host.workspaceChangeCaptureDisabled = true;
        unavailableDiffReason = 'Workspace change capture exceeded its time budget earlier in this session';
      } else {
        try {
          if (host.captureAdvisorDiff) context += `\n${await host.captureAdvisorDiff()}`;
          else {
            const changes = checkpoint === 'commit'
              ? await WorkspaceChangeCapture.pending(host.runtime.workspaceRoot)
              : turnChangeCapture && turnBaseline ? await turnChangeCapture.changesSince(turnBaseline) : null;
            if (changes?.omittedFiles || changes?.files.some(file => file.patch.includes('[diff truncated]'))) {
              return { verdict: 'unavailable', feedback: 'The workspace diff exceeds the review limit. Review a smaller change before completing.' };
            }
            if (!changes) unavailableDiffReason = checkpoint === 'commit' ? 'This workspace is not a Git repository' : 'No reliable turn baseline';
            else if (checkpoint === 'commit') context += `\nWorkspace diff against HEAD (includes staged and untracked files): ${JSON.stringify(changes)}`;
            else if (changes.files.length) context += `\nWorkspace changes since this turn began: ${JSON.stringify(changes)}`;
            else context += '\nNo workspace changes since this turn began. Pre-existing work is outside this turn unless explicitly requested.';
          }
        } catch (error) {
          signal.throwIfAborted();
          if (checkpoint !== 'completion' || !(error instanceof WorkspaceChangeCaptureBudgetError)) {
            return { verdict: 'unavailable', feedback: `Cannot capture the workspace diff: ${error instanceof Error ? error.message : String(error)}` };
          }
          host.workspaceChangeCaptureDisabled = true;
          unavailableDiffReason = error.message;
        }
      }
      if (unavailableDiffReason) {
        context += `\nWorkspace diff unavailable: ${unavailableDiffReason}. Review the available session evidence and disclose this limitation. Do not assume the workspace has no changes.`;
      }
    }
    signal.throwIfAborted();
    const reviewContext = { history: host.conversation.history(), context, signal };
    let review = await advisor.review(checkpoint, reviewContext);
    if (review.verdict === 'unavailable') {
      signal.throwIfAborted();
      host.setSpinnerStatus('Moa review unavailable; retrying review... (esc to interrupt)');
      review = await advisor.review(checkpoint, reviewContext);
    }
    signal.throwIfAborted();
    const scope = checkpoint === 'completion' && review.verdict === 'changes_requested'
      ? ' Feedback cannot expand the user request or authorize new work.' : '';
    host.conversation.addSystemNote(`[Moa ${checkpoint} review: ${review.verdict}] ${review.feedback}${scope}`);
    return review;
  };

  async function dispose(): Promise<void> {
    if (turnChangeCapture && turnChangeCapture !== workspaceChangeCapture) await turnChangeCapture.dispose().catch(() => {});
  }
  return { recordTurnBaseline, consultAdvisor, dispose };
}
