/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { memo } from 'react';
import { Box, Text, useInput } from 'ink';
import type { AgentRunsSnapshot, AgentRunSource } from '../../core/agents/AgentRunStore.js';
import type { DreamLiveInsight, DreamReviewEntry, DreamState } from '../../core/dream/types.js';
import type { SwarmSnapshot } from '../../core/swarm/types.js';
import type { TeamActivitySnapshot } from '../../core/teams/types.js';
import type { ExtensionRuntimeView } from '../../extensions/ExtensionRuntimeHost.js';
import type { ResolvedKeybindings } from '../../keybindings/profiles.js';
import { AgentRunsPanel } from './AgentRunsPanel.js';
import { isModalCancelInput } from './components/Modal.js';
import { DreamReviewPanel } from './DreamReviewPanel.js';
import { DreamScreensaver } from './DreamScreensaver.js';
import { HistorySearchPanel } from './HistorySearchPanel.js';
import { ReplInspectorPanel, type ReplInspectorSnapshot } from './ReplInspectorPanel.js';
import { SwarmPanel, type SwarmPanelTab } from './SwarmPanel.js';
import { TeamPanel } from './TeamPanel.js';

export interface ActiveExtensionViewState {
  view: ExtensionRuntimeView;
  workspaceRoot: string;
  args: string[];
  props?: Record<string, unknown>;
  resolve: (value: string | null) => void;
}

export interface FullScreenPanelFlags {
  agentRunsPanelVisible: boolean;
  teamViewVisible: boolean;
  swarmViewVisible: boolean;
  dreamReviewOpen: boolean;
  dreamDialogOpen: boolean;
  showDreamScreensaver: boolean;
  historySearchOpen: boolean;
  replInspectorOpen: boolean;
  extensionViewOpen: boolean;
}

/** True when any full-screen overlay replaces the main FullScreenFrame transcript. */
export function hasActiveFullScreenPanel(flags: FullScreenPanelFlags): boolean {
  return (
    flags.agentRunsPanelVisible
    || flags.teamViewVisible
    || flags.swarmViewVisible
    || flags.dreamReviewOpen
    || flags.dreamDialogOpen
    || flags.showDreamScreensaver
    || flags.historySearchOpen
    || flags.replInspectorOpen
    || flags.extensionViewOpen
  );
}

/** True when a modal full-screen overlay owns keyboard focus (excludes passive idle DreamScreensaver). */
export function hasInputOwningFullScreenPanel(flags: FullScreenPanelFlags): boolean {
  return (
    flags.agentRunsPanelVisible
    || flags.teamViewVisible
    || flags.swarmViewVisible
    || flags.dreamReviewOpen
    || flags.dreamDialogOpen
    || flags.historySearchOpen
    || flags.replInspectorOpen
    || flags.extensionViewOpen
  );
}

const NativeExtensionViewHost = memo(({
  activeView,
  onClose,
}: {
  activeView: ActiveExtensionViewState;
  onClose: (value?: string) => void;
}) => {
  useInput((input, key) => {
    if (isModalCancelInput(input, key)) {
      onClose();
    }
  });
  const Component = activeView.view.component;
  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold>{activeView.view.title}</Text>
      <Component
        {...activeView.props}
        close={onClose}
        workspaceRoot={activeView.workspaceRoot}
        args={activeView.args}
      />
    </Box>
  );
});
NativeExtensionViewHost.displayName = 'NativeExtensionViewHost';

export interface FullScreenPanelRouterProps {
  flags: FullScreenPanelFlags;
  terminalRows?: number;
  panelColumns?: number;
  keybindings: ResolvedKeybindings;
  agentRuns?: AgentRunsSnapshot;
  agentRunsSource?: AgentRunSource;
  teamActivity?: TeamActivitySnapshot | null;
  swarmActivity?: SwarmSnapshot | null;
  swarmPanelTab?: SwarmPanelTab;
  dreamReviewEntries?: DreamReviewEntry[];
  dreamLenses?: string[];
  dreamDigestCount?: number;
  dreamState?: DreamState;
  dreamActive?: boolean;
  dreamActivityLog?: string[];
  dreamLiveInsights?: DreamLiveInsight[];
  historyEntries: readonly string[];
  replInspectorSnapshot?: ReplInspectorSnapshot | null;
  activeExtensionView?: ActiveExtensionViewState | null;
  onCloseAgentRunsPanel?: () => void;
  onCancelAgentRun?: (id: string) => void | Promise<unknown>;
  onMessageAgentRun?: (id: string, text: string) => Promise<boolean>;
  onToggleTeamPanel?: () => void;
  onTeamCommand: (command: string) => void;
  onCloseSwarmPanel?: () => void;
  onSwarmCommand?: (command: string) => void;
  onDreamReviewAct?: (entry: DreamReviewEntry) => void;
  onDreamReviewKeep?: (entry: DreamReviewEntry) => void;
  onDreamReviewDismiss?: (entry: DreamReviewEntry) => void;
  onCloseDreamReview?: () => void;
  onDreamDialogReview?: () => void;
  onDreamDialogRunAgain?: () => void;
  onCloseDreamDialog?: () => void;
  onHistorySelect: (text: string) => void;
  onCloseHistorySearch: () => void;
  onCloseReplInspector?: () => void;
  onCloseExtensionView?: (value?: string) => void;
  onCtrlC?: () => void;
}

export const FullScreenPanelRouter = memo((props: FullScreenPanelRouterProps): React.ReactElement | null => {
  const { flags, terminalRows, panelColumns } = props;

  if (flags.agentRunsPanelVisible) {
    return (
      <AgentRunsPanel
        snapshot={props.agentRuns ?? { runs: [], updatedAt: 0 }}
        source={props.agentRunsSource}
        terminalRows={terminalRows}
        terminalColumns={panelColumns}
        onClose={() => props.onCloseAgentRunsPanel?.()}
        onCancel={props.onCancelAgentRun}
        onMessage={props.onMessageAgentRun}
        onCtrlC={props.onCtrlC ?? (() => {})}
      />
    );
  }

  if (flags.teamViewVisible && props.teamActivity?.team) {
    return (
      <TeamPanel
        key={`${props.teamActivity.team.name}:${props.teamActivity.team.createdAt}`}
        team={props.teamActivity.team}
        tasks={props.teamActivity.tasks}
        keybindings={props.keybindings}
        terminalRows={terminalRows}
        terminalColumns={panelColumns}
        onHide={() => props.onToggleTeamPanel?.()}
        onCommand={props.onTeamCommand}
        onCtrlC={props.onCtrlC}
      />
    );
  }

  if (flags.swarmViewVisible && props.swarmActivity) {
    return (
      <SwarmPanel
        snapshot={props.swarmActivity}
        interactive={true}
        initialTab={props.swarmPanelTab}
        onClose={props.onCloseSwarmPanel}
        onCommand={props.onSwarmCommand}
        onCtrlC={props.onCtrlC}
        terminalRows={terminalRows}
        terminalColumns={panelColumns}
      />
    );
  }

  if (flags.dreamReviewOpen) {
    return (
      <DreamReviewPanel
        entries={props.dreamReviewEntries ?? []}
        interactive={true}
        onAct={props.onDreamReviewAct}
        onKeep={props.onDreamReviewKeep}
        onDismiss={props.onDreamReviewDismiss}
        onClose={props.onCloseDreamReview}
        onCtrlC={props.onCtrlC}
        terminalRows={terminalRows}
        terminalColumns={panelColumns}
      />
    );
  }

  if (flags.dreamDialogOpen || flags.showDreamScreensaver) {
    return (
      <DreamScreensaver
        activeLenses={props.dreamLenses}
        savedCount={props.dreamDigestCount ?? 0}
        terminalColumns={panelColumns}
        terminalRows={terminalRows}
        fullScreen={true}
        dialogMode={flags.dreamDialogOpen}
        dreamState={props.dreamState}
        isDreaming={Boolean(props.dreamActive)}
        activityLog={props.dreamActivityLog}
        liveInsights={props.dreamLiveInsights}
        onReview={props.onDreamDialogReview}
        onDreamAgain={props.onDreamDialogRunAgain}
        onClose={props.onCloseDreamDialog}
        onCtrlC={props.onCtrlC}
      />
    );
  }

  if (flags.historySearchOpen) {
    return (
      <HistorySearchPanel
        entries={props.historyEntries}
        interactive={true}
        terminalColumns={panelColumns}
        terminalRows={terminalRows}
        onSelect={props.onHistorySelect}
        onClose={props.onCloseHistorySearch}
        onCtrlC={props.onCtrlC}
      />
    );
  }

  if (flags.replInspectorOpen && props.replInspectorSnapshot) {
    return (
      <ReplInspectorPanel
        snapshot={props.replInspectorSnapshot}
        interactive={true}
        terminalColumns={panelColumns}
        terminalRows={terminalRows}
        onClose={props.onCloseReplInspector}
        onCtrlC={props.onCtrlC}
      />
    );
  }

  if (flags.extensionViewOpen && props.activeExtensionView) {
    return (
      <NativeExtensionViewHost
        activeView={props.activeExtensionView}
        onClose={(value) => props.onCloseExtensionView?.(value)}
      />
    );
  }

  return null;
});
FullScreenPanelRouter.displayName = 'FullScreenPanelRouter';
