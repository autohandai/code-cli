/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 *
 * InkUIManager - UIManager implementation that wraps InkRenderer.
 * Provides the unified UIManager interface for the Ink-based TUI.
 */

import { BaseUIManager, type UIManager } from './UIManager.js';
import { InkRenderer, type InkRendererOptions } from './ink/InkRenderer.js';
import type { SlashCommand } from '../core/slashCommandTypes.js';
import type { SkillMentionInfo } from './mentionFilter.js';
import type { MessageTarget } from './messageTargets.js';
import type { ExtensionKeybinding } from '../extensions/ExtensionRuntimeHost.js';
import type { ResolvedKeybindings } from '../keybindings/profiles.js';
import type { AgentUILineExtensions, TipLineState } from './ink/AgentUI.js';
import type { GoalEditRequest } from './ink/GoalPanel.js';
import type { InteractionMode } from '../core/agent/InteractionModeController.js';
import type { SwarmSnapshot } from '../core/swarm/types.js';
import type { DreamReviewEntry } from '../core/dream/types.js';
import type { SelectionContextAction } from './ink/SelectionContextMenu.js';
import type { TaskListPosition } from '../types.js';

export interface InkUIManagerOptions {
  fullScreenMode?: boolean;
  onSteer?: (text: string) => void;
  onSteerQueuedMessage?: InkRendererOptions['onSteerQueuedMessage'];
  onWorkingSpinnerFrame?: (frame: number) => void;
  enterWhileWorking?: 'select' | 'steer' | 'queue';
  onInstruction: InkRendererOptions['onInstruction'];
  peerScopes?: InkRendererOptions['peerScopes'];
  peersProvider?: InkRendererOptions['peersProvider'];
  onPeersRefresh?: InkRendererOptions['onPeersRefresh'];
  onPeerMessage?: InkRendererOptions['onPeerMessage'];
  onEscape: () => void;
  onCtrlC: () => void;
  onDismissAnnouncement?: (id: string) => void;
  onFeedbackSurveyAnswer?: InkRendererOptions['onFeedbackSurveyAnswer'];
  enableQueueInput?: boolean;
  getAttachedImage?: InkRendererOptions['getAttachedImage'];
  onImageDetected?: (data: Buffer, mimeType: string, filename?: string) => number;
  filesProvider?: () => string[];
  slashCommands?: SlashCommand[];
  skillsProvider?: () => SkillMentionInfo[];
  messageTargetsProvider?: () => MessageTarget[];
  workspaceRoot?: string;
  suggestionProvider?: () => string | undefined;
  resolveShellSuggestion?: (input: string) => Promise<string | null>;
  /** Answers `~axo <question>` with one small model call. */
  askAxo?: (question: string, signal: AbortSignal) => Promise<string | null>;
  extensionKeybindings?: ExtensionKeybinding[];
  runtimeLineExtensions?: AgentUILineExtensions;
  getInteractionMode?: () => InteractionMode;
  onCycleInteractionMode?: () => InteractionMode;
  mouseComposerCursor?: boolean;
  keybindings?: ResolvedKeybindings;
  taskListPositionProvider?: () => TaskListPosition;
  onEditGoalObjective?: (request: GoalEditRequest) => void | Promise<void>;
  onToggleSwarmPanel?: () => void;
  onSwarmCommand?: (command: string) => void;
  onDreamReviewAct?: (entry: DreamReviewEntry) => void;
  onDreamReviewKeep?: (entry: DreamReviewEntry) => void;
  onDreamReviewDismiss?: (entry: DreamReviewEntry) => void;
  onCloseDreamReview?: () => void;
  onDreamDialogReview?: () => void;
  onDreamDialogRunAgain?: () => void;
  onCloseDreamDialog?: () => void;
  onCloseReplInspector?: () => void;
  onOpenEditor?: (currentText: string, onApply: (editedText: string) => void) => void;
  onSelectionAction?: (action: SelectionContextAction) => void;
  onUserActivity?: () => void;
  onCancelAgentRun?: (id: string) => void | Promise<unknown>;
  onMessageAgentRun?: (id: string, text: string) => Promise<boolean>;
  onSelectLane?: (id: string | null) => void;
  onCancelLane?: (id: string) => void;
  tipProvider?: (accept: (tip: string) => boolean) => string | undefined;
  rendererFactory?: (options: InkRendererOptions) => InkRenderer;
}

export class InkUIManager extends BaseUIManager implements UIManager {
  private inkRenderer: InkRenderer | null = null;
  private readonly options: InkUIManagerOptions;
  private inputWaiter: ((input: string) => void) | null = null;
  private providerModel: { provider: string; model: string } | null = null;
  private planLabel: string | undefined;
  private usageLabel: string | undefined;

  constructor(options: InkUIManagerOptions) {
    super();
    this.options = options;
  }

  async start(): Promise<void> {
    if (this.inkRenderer) {
      return;
    }

    const { rendererFactory, onInstruction, ...rendererOptionBase } = this.options;
    const rendererOptions: InkRendererOptions = {
      ...rendererOptionBase,
      onInstruction: (text, metadata) => {
        if (this.inputWaiter) {
          const waiter = this.inputWaiter;
          this.inputWaiter = null;
          waiter(text);
          return;
        }
        onInstruction(text, metadata);
      },
    };

    this.inkRenderer = rendererFactory?.(rendererOptions) ?? new InkRenderer(rendererOptions);
    if (this.providerModel) {
      this.inkRenderer.setProviderModel(this.providerModel.provider, this.providerModel.model);
    }
    this.inkRenderer.setPlanLabel(this.planLabel);
    this.inkRenderer.setUsageLabel(this.usageLabel);
    this.inkRenderer.start();
  }

  async stop(): Promise<void> {
    if (this.inkRenderer) {
      const renderer = this.inkRenderer;
      this.inkRenderer = null;
      await renderer.stop();
    }
    this.inputWaiter = null;
  }

  async pause(): Promise<void> {
    this.inkRenderer?.pause();
  }

  async resume(): Promise<void> {
    await this.inkRenderer?.resume();
  }

  setStatus(status: string): void {
    this.inkRenderer?.setStatus(status);
  }

  setWorking(working: boolean, message?: string): void {
    this.inkRenderer?.setWorking(working, message ?? '');
    this.isWorking = working;
  }

  setProviderModel(provider: string, model: string): void {
    this.providerModel = { provider, model };
    this.inkRenderer?.setProviderModel(provider, model);
  }

  setPlanLabel(planLabel: string | undefined): void {
    this.planLabel = planLabel;
    this.inkRenderer?.setPlanLabel(planLabel);
  }

  setUsageLabel(usageLabel: string | undefined): void {
    this.usageLabel = usageLabel;
    this.inkRenderer?.setUsageLabel(usageLabel);
  }

  setTip(tip: TipLineState | undefined): void {
    this.inkRenderer?.setTip(tip);
  }

  setSwarmActivity(snapshot: SwarmSnapshot | null): void {
    this.inkRenderer?.setSwarmActivity(snapshot);
  }

  setSwarmPanelVisible(visible: boolean, initialTab?: 'roster' | 'board' | 'plan'): void {
    this.inkRenderer?.setSwarmPanelVisible(visible, initialTab);
  }

  toggleSwarmPanel(): void {
    this.inkRenderer?.toggleSwarmPanel();
  }

  setDreamActive(active: boolean, lenses?: string[], screensaverEnabled?: boolean): void {
    this.inkRenderer?.setDreamActive(active, lenses, screensaverEnabled);
  }

  setDreamDigestCount(count: number): void {
    this.inkRenderer?.setDreamDigestCount(count);
  }

  openDreamReview(entries: DreamReviewEntry[]): void {
    this.inkRenderer?.openDreamReview(entries);
  }

  setDreamReviewEntries(entries: DreamReviewEntry[]): void {
    this.inkRenderer?.setDreamReviewEntries(entries);
  }

  closeDreamReview(): void {
    this.inkRenderer?.closeDreamReview();
  }

  setFinalResponse(response: string): void {
    this.inkRenderer?.setFinalResponse(response);
    this.finalResponse = response;
  }

  addUserMessage(text: string): void {
    this.inkRenderer?.addUserMessage(text);
  }

  addToolOutput(tool: string, success: boolean, output: string): void {
    this.inkRenderer?.addToolOutput(tool, success, output);
  }

  getCurrentInput(): string {
    return this.inkRenderer?.getState().currentInput ?? '';
  }

  clearInput(): void {
    this.inkRenderer?.clearInput();
  }

  focusInput?(): void {}

  hasQueuedInstructions(): boolean {
    return this.inkRenderer?.hasQueuedInstructions() ?? this.queue.length > 0;
  }

  dequeueInstruction(): string | null {
    return this.inkRenderer?.dequeueInstruction() ?? super.dequeueInstruction();
  }

  getQueueCount(): number {
    return this.inkRenderer?.getQueueCount() ?? this.queue.length;
  }

  enqueueInstruction(instruction: string): void {
    if (this.inkRenderer) {
      this.inkRenderer.addQueuedInstruction(instruction);
    } else {
      super.enqueueInstruction(instruction);
    }
  }

  async waitForInput(): Promise<string> {
    if (this.inkRenderer?.hasQueuedInstructions()) {
      return this.inkRenderer.dequeueInstruction()!;
    }

    return new Promise((resolve) => {
      this.inputWaiter = resolve;
    });
  }

  isRunning(): boolean {
    return this.inkRenderer?.isRunning() ?? false;
  }

  getInkRenderer(): InkRenderer | null {
    return this.inkRenderer;
  }
}

export function createInkUIManager(options: InkUIManagerOptions): InkUIManager {
  return new InkUIManager(options);
}
