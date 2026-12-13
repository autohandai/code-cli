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
    if (host.workspaceChangeCaptureDisabled) return;
    try {
      turnChangeCapture = workspaceChangeCapture ?? await WorkspaceChangeCapture.create(host.runtime.workspaceRoot);
      turnBaseline = await turnChangeCapture.begin();
    } catch (error) {
      signal.throwIfAborted();
      if (debugMode) host.writeDebugLine(`[DEBUG] Turn baseline unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const turnLeftWorkspaceUnchanged = async (): Promise<boolean> => {
    if (!turnChangeCapture || !turnBaseline) return false;
    return turnChangeCapture.isUnchangedSince(turnBaseline).catch(() => false);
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
            const changes = await WorkspaceChangeCapture.pending(host.runtime.workspaceRoot);
            if (changes?.omittedFiles || changes?.files.some(file => file.patch.includes('[diff truncated]'))) {
              // Uncommitted work that predates the turn is not this turn's to answer for.
              if (checkpoint !== 'completion' || !await turnLeftWorkspaceUnchanged()) {
                return { verdict: 'unavailable', feedback: 'The workspace diff exceeds the review limit. Review a smaller change before completing.' };
              }
              unavailableDiffReason = 'The uncommitted workspace diff exceeds the review limit, and all of it predates this turn: the workspace is exactly as it was before this turn ran its first tool';
            } else context += `\nWorkspace diff against HEAD (includes staged and untracked files): ${JSON.stringify(changes ?? { unavailable: 'This workspace is not a Git repository; use the session evidence and disclose this limit.' })}`;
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
    host.conversation.addSystemNote(`[Moa ${checkpoint} review: ${review.verdict}] ${review.feedback}`);
    return review;
  };

  async function dispose(): Promise<void> {
    if (turnChangeCapture && turnChangeCapture !== workspaceChangeCapture) await turnChangeCapture.dispose().catch(() => {});
  }
  return { recordTurnBaseline, consultAdvisor, dispose };
}
