/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import chalk from 'chalk';
import { UnattendedApprovalError } from '../../permissions/unattended.js';
import { getProviderConfig } from '../../config.js';
import { resolveProviderContextWindow } from '../context/contextWindowResolver.js';
import { formatToolObservation } from '../agent/AgentToolOutputRuntime.js';
import { randomUUID } from 'node:crypto';
import { SubAgentSkills, type SubAgentSkillsRegistry } from './subAgentSkills.js';
import type { RunBudgetGate } from '../agent/RunBudget.js';
import { AgentRegistry, type AgentDefinition } from './AgentRegistry.js';
import { formatAgentRoster } from './agentRoster.js';
import { buildWorkerProjectMemoryContext } from './workerProjectMemory.js';
import { areMemoriesUsed, isMemoryReadToolWithheld } from '../../memory/memoryUse.js';
import type { LLMProvider } from '../../providers/LLMProvider.js';
import { ConversationManager } from '../conversationManager.js';
import { ToolImageStore } from '../ToolImageStore.js';
import {
    ToolManager,
    DEFAULT_TOOL_DEFINITIONS,
    GOAL_TOOL_DEFINITIONS,
    searchToolDefinitions,
    codeModeArgumentHints,
    type ToolAuthorizationOptions,
    type ToolDefinition,
    type ToolManagerOptions,
} from '../toolManager.js';
import { ToolFilter, limitToolSelection } from '../toolFilter.js';
import { ActionExecutor } from '../actionExecutor.js';
import {
    AgentDelegator,
    type SubagentAssignmentResolver,
    type SubagentProviderFactory,
    type DelegatorOptions,
} from './AgentDelegator.js';
import type { ThreadBudget } from './SessionThreadBudget.js';
import type { ClientContext, LLMMessage, LLMResponse, LLMUsage, LoadedConfig, PromptCacheDirective, ProviderName, ToolActionOutcome, ToolCallRequest } from '../../types.js';
import { isGoalFeatureEnabled } from '../../goals/feature.js';
import { ReactionParser } from '../agent/ReactionParser.js';
import type { PeerClient, PeerEvent } from '../../session/peers/PeerMessaging.js';
import type { ResourceCoordinatorClient } from '../../session/peers/ResourceCoordinator.js';
import { PeerCommunicationRuntime, formatPeerContext, type PeerContextEnvelope } from '../agent/PeerCommunicationRuntime.js';
import { peerToolAvailable } from '../peerTools.js';
import {
    resolveAssistantToolCalls,
    ToolLoopGuard,
    ToolReflectionGuard,
} from '../agent/ToolLoopPolicy.js';
import { evaluateAssistantTurn } from '../agent/TurnOutcomeEvaluator.js';
import { TruncationRecoveryTracker } from '../agent/TruncationRecovery.js';
import { getSessionPromptCacheDirective, isPromptCachingEnabled } from '../agent/PromptCache.js';
import { CODE_MODE_TOOL_NAME, codeModeToolDefinitions, runCodeModeScript, selectCodeModeTools, isScriptCallableTool } from '../agent/CodeModeRunner.js';
import { normalizePromptRoles, toTextOnlyContent } from '../../providers/messagePayload.js';
import { ApiError } from '../../providers/errors.js';
import { calculateContextUsage, getContextWindow } from '../context/tokenizer.js';
import { RESEARCH_WORKER_INSTRUCTIONS, RESEARCH_WORKER_TOOLS } from '../agent/AutohandOrchestration.js';
import { resolveSubagentIterationLimit } from './subagentIterations.js';

/**
 * Options for creating a SubAgent with context inheritance
 */
export interface SubAgentOptions {
    researchOnly?: boolean;
    bindPeerRun?: DelegatorOptions['bindPeerRun'];
    peerAutomatic?: boolean;
    peerMessaging?: PeerClient;
    resourceCoordinator?: ResourceCoordinatorClient;
    onPeerEvent?: (event: PeerEvent) => void;
    recordPeerContext?: (messages: PeerContextEnvelope[]) => Promise<void>;
    workspaceRoot?: string;
    projectMemoryEnabled?: boolean;
    userRequest?: string;
    allowedToolNames?: ReadonlySet<string>;
    getPendingInstructions?: () => string[];
    onProgress?: (progress: SubAgentProgress) => void | Promise<void>;
    threadBudget?: ThreadBudget;
    parentId?: string;
    onSubagentStart?: DelegatorOptions['onSubagentStart'];
    onSubagentStop?: DelegatorOptions['onSubagentStop'];
    onSubagentProgress?: DelegatorOptions['onSubagentProgress'];
    /** Client context for tool filtering */
    clientContext: ClientContext;
    /** Current depth in the delegation hierarchy */
    depth: number;
    /** Maximum delegation depth */
    maxDepth: number;
    /** Max concurrent tool executions (passed from parent agent) */
    maxConcurrency?: number;
    /** Active CLI config for feature-gated tools inherited by sub-agents. */
    featureConfig?: LoadedConfig;
    /** The lead session's prompt caching gate, including its remote kill switch; config alone otherwise. */
    isPromptCachingEnabled?: (provider: ProviderName | undefined) => boolean;
    /** Parent authorization policy and hooks for nested tool calls. */
    authorization?: ToolAuthorizationOptions;
    /** Parent confirmation seam for nested permission prompts. */
    confirmApproval?: ToolManagerOptions['confirmApproval'];
    /** Resolve the current runtime tool set, including extension-owned tools. */
    getToolDefinitions?: () => ToolDefinition[];
    /** Skills the delegated agent may read and activate for itself. */
    skillsRegistry?: SubAgentSkillsRegistry;
    /** The lead's run budget; every sub-agent request counts against it. */
    runBudget?: RunBudgetGate;
    /** Model selected by the parent delegation policy for this execution. */
    model?: string;
    /** Propagate provider/model resolution through nested delegation. */
    resolveSubagentAssignment?: SubagentAssignmentResolver;
    /** Propagate isolated provider creation through nested delegation. */
    createSubagentProvider?: SubagentProviderFactory;
    /** Tools that exist for this run alone, such as a lane's `message_main`; not inherited by nested runs. */
    runTools?: readonly RunScopedTool[];
}

/** A tool advertised to one run and handled by its owner instead of the shared executor. */
export interface RunScopedTool {
    definition: ToolDefinition;
    handle: (args: Record<string, unknown>) => Promise<ToolActionOutcome>;
}

export interface SubAgentProgress {
    /** `assistant` carries what the model said; `instruction` a steering message the run just read. */
    status: 'thinking' | 'tool' | 'assistant' | 'instruction';
    tool?: string;
    output?: string;
    text?: string;
    usage?: LLMUsage;
}

export interface SubAgentRunOptions {
    signal?: AbortSignal;
    maxIterations?: number;
}

export type SubAgentCompletionState = { status: 'completed' } | { status: 'partial'; reason: 'iteration_limit' };

export class SubAgentExecutionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SubAgentExecutionError';
    }
}

/** Tool definitions for delegation (added only if sub-agent can delegate further) */
const DELEGATION_TOOL_NAMES = new Set(['delegate_task', 'delegate_parallel']);
const DELEGATION_TOOL_DEFINITIONS = DEFAULT_TOOL_DEFINITIONS.filter(definition => DELEGATION_TOOL_NAMES.has(definition.name));
const LEAD_ONLY_TOOL_NAMES = new Set([
    'create_team', 'compose_team', 'add_teammate', 'create_task', 'task_get', 'task_list',
    'task_update', 'task_stop', 'task_output', 'team_status', 'send_team_message',
    'orchestrate_specialists', 'install_specialist_roster', 'sleep',
    'enter_worktree', 'exit_worktree', 'cron_create', 'cron_delete', 'list_schedules',
    'cancel_schedule', 'exit_plan_mode', 'find_mcp_servers', 'install_mcp_server', 'install_agent_skill',
]);

function uniqueToolDefinitions(definitions: ToolDefinition[]): ToolDefinition[] {
    const names = new Set<string>();
    return definitions.filter((definition) => {
        if (names.has(definition.name)) {
            return false;
        }
        names.add(definition.name);
        return true;
    });
}

export class SubAgent {
    private conversation: ConversationManager;
    private readonly toolImages: ToolImageStore;
    private toolManager: ToolManager;
    private delegator: AgentDelegator | null = null;
    private name: string;
    private options: SubAgentOptions;
    private readonly supportsNativeToolCalling: boolean;
    private readonly reactionParser = new ReactionParser();
    private readonly usage: LLMUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    private readonly skills: SubAgentSkills | null;
    private readonly sessionId = randomUUID();
    private readonly promptCache: PromptCacheDirective | undefined;
    private lastSkillsPrompt?: string;
    private completionState?: SubAgentCompletionState;

    constructor(
        private readonly config: AgentDefinition,
        private readonly llm: LLMProvider,
        private readonly actionExecutor: ActionExecutor,
        options: SubAgentOptions
    ) {
        this.name = config.name;
        this.options = options;
        this.toolImages = new ToolImageStore(options.workspaceRoot ?? process.cwd());
        this.supportsNativeToolCalling = this.llm.getCapabilities?.().nativeToolCalling === true;
        this.promptCache = this.resolvePromptCache();

        // Determine if this sub-agent can delegate further
        const canDelegate = options.depth < options.maxDepth;

        // Build tool definitions:
        // 1. Start with tools allowed by config
        // 2. Apply context filtering
        // 3. Add delegation tools if depth allows
        const allowedTools = new Set(config.tools);
        const baseDefinitions = isGoalFeatureEnabled(options.featureConfig)
            ? [...DEFAULT_TOOL_DEFINITIONS, ...GOAL_TOOL_DEFINITIONS]
            : DEFAULT_TOOL_DEFINITIONS;
        const availableDefinitions = uniqueToolDefinitions([
            ...baseDefinitions,
            ...(options.getToolDefinitions?.() ?? []),
        ]);
        let definitions = allowedTools.has('*')
            ? availableDefinitions
            : availableDefinitions.filter(def => allowedTools.has(def.name));
        this.skills = options.skillsRegistry ? new SubAgentSkills(options.skillsRegistry, config.skills ?? []) : null;
        definitions = definitions.filter(definition => !LEAD_ONLY_TOOL_NAMES.has(definition.name)
            && peerToolAvailable(definition.name, options.peerMessaging)
            && !definition.name.startsWith('mcp__')
            && (definition.name !== 'skill' || this.skills !== null)
            && (canDelegate || !DELEGATION_TOOL_NAMES.has(definition.name)));
        // The lead's run scope and exclusions apply to delegated agents too.
        const scopedDefinitions = options.authorization?.permissionManager?.filterAdvertisedTools(definitions);
        if (scopedDefinitions) definitions = scopedDefinitions;

        // Add delegation tools if sub-agent can delegate further
        if (canDelegate) {
            definitions = uniqueToolDefinitions([...definitions, ...DELEGATION_TOOL_DEFINITIONS]);
        }

        // Apply context filter (slack, api, restricted modes)
        const toolFilter = new ToolFilter(options.clientContext);
        definitions = toolFilter.filterDefinitions(definitions);
        if (options.allowedToolNames) {
            definitions = definitions.filter(definition => options.allowedToolNames?.has(definition.name));
        }
        if (options.researchOnly) {
            definitions = definitions.filter(definition => RESEARCH_WORKER_TOOLS.has(definition.name));
        }

        // Create delegator if sub-agent can delegate
        if (canDelegate) {
            this.delegator = new AgentDelegator(llm, actionExecutor, {
                bindPeerRun: options.bindPeerRun,
                workspaceRoot: options.workspaceRoot,
                projectMemoryEnabled: options.projectMemoryEnabled,
                getUserRequest: () => options.userRequest,
                clientContext: options.clientContext,
                currentDepth: options.depth,
                allowedToolNames: new Set(definitions.map(definition => definition.name)),
                maxDepth: options.maxDepth,
                featureConfig: options.featureConfig,
                isPromptCachingEnabled: options.isPromptCachingEnabled,
                authorization: options.authorization,
                confirmApproval: options.confirmApproval,
                getToolDefinitions: options.getToolDefinitions,
                getSkillsRegistry: () => options.skillsRegistry,
                runBudget: options.runBudget,
                resolveSubagentAssignment: options.resolveSubagentAssignment,
                createSubagentProvider: options.createSubagentProvider,
                threadBudget: options.threadBudget,
                parentId: options.parentId,
                onSubagentStart: options.onSubagentStart,
                onSubagentStop: options.onSubagentStop,
                onSubagentProgress: options.onSubagentProgress,
            });
        }

        // Scale down concurrency at deeper delegation levels to prevent cascading parallelism
        const scaledConcurrency = options.depth === 0
            ? (options.maxConcurrency ?? 5)
            : options.depth === 1
                ? Math.min(3, options.maxConcurrency ?? 5)
                : 1; // depth 2+ = sequential

        const scriptDefinitions = codeModeToolDefinitions(options.featureConfig);
        if (scriptDefinitions.length > 0) {
            const discovery = DEFAULT_TOOL_DEFINITIONS.filter(definition => definition.name === 'tool_search');
            let transport = toolFilter.filterDefinitions([...scriptDefinitions, ...discovery]);
            transport = options.authorization?.permissionManager?.filterAdvertisedTools(transport) ?? transport;
            definitions = uniqueToolDefinitions([...definitions, ...transport]);
        }
        // Run-scoped tools are the owner's own channel (a lane's line back to main), so no scope narrows them.
        const runTools = new Map((options.runTools ?? []).map(tool => [tool.definition.name, tool]));
        if (runTools.size > 0) {
            definitions = uniqueToolDefinitions([...definitions, ...[...runTools.values()].map(tool => tool.definition)]);
        }

        this.toolManager = new ToolManager({
            isToolWithheld: toolName => isMemoryReadToolWithheld(toolName, options.featureConfig),
            executor: async (action, context) => {
                const runTool = runTools.get(action.type);
                if (runTool) {
                    return runTool.handle(action as unknown as Record<string, unknown>);
                }
                if (action.type === CODE_MODE_TOOL_NAME) {
                    return runCodeModeScript(this.toolManager, {
                        script: action.script, timeoutMs: action.timeout_ms,
                        toolCallId: context?.toolCallId ?? `script-${randomUUID()}`,
                        signal: context?.signal, context,
                    });
                }
                if (action.type === 'tool_search') {
                    const query = action.query?.trim();
                    if (!query) return { success: false, kind: 'validation', error: 'tool_search requires a non-empty query.' };
                    const matches = searchToolDefinitions(this.toolManager.listDefinitions(), query, action.limit);
                    return { success: true, output: JSON.stringify(matches.map(tool => ({
                        name: tool.name, description: tool.description,
                        parameters: tool.parameters ?? { type: 'object', properties: {} },
                    }))) };
                }
                // Handle delegation actions
                if (action.type === 'delegate_task' && this.delegator) {
                    return this.delegator.delegateTaskForTool(
                        action.agent_name,
                        action.task,
                        { signal: context?.signal, maxIterations: action.maxIterations, researchOnly: action.research_only },
                    );
                }
                if (action.type === 'delegate_parallel' && this.delegator) {
                    return this.delegator.delegateParallelForTool(action.tasks, { signal: context?.signal, maxIterations: action.maxIterations, researchOnly: action.research_only });
                }
                if (action.type === 'skill' && this.skills) {
                    return this.skills.handle(action);
                }
                return this.actionExecutor.executeForTool(action, { ...context, peerMessaging: options.peerMessaging, resourceCoordinator: options.resourceCoordinator, peerAutomatic: options.peerAutomatic });
            },
            confirmApproval: options.confirmApproval ?? (async () => false),
            definitions,
            clientContext: options.clientContext,
            maxConcurrency: scaledConcurrency,
            authorization: options.authorization,
        });

        // Build enhanced system prompt with tool signatures
        const enhancedSystemPrompt = [
            this.buildSystemPrompt(config.systemPrompt, this.toolManager.listDefinitions()),
            options.researchOnly ? RESEARCH_WORKER_INSTRUCTIONS : '',
            options.workspaceRoot ? `## Execution workspace\nYour tools execute in: ${JSON.stringify(options.workspaceRoot)}\nUse this selected repository, not the terminal launch directory. Read applicable repository instructions before making changes. If the request refers to another repository or the scope is ambiguous, report the mismatch to the lead instead of guessing or switching repositories.` : '',
            'The delegated task is a bounded part of the original user request. Preserve the user\'s constraints; a review or diagnosis does not authorize edits. Report conflicts between the delegated task and the original request to the lead.',
            formatAgentRoster(AgentRegistry.getInstance().getAllAgents(), new Set(definitions.map(definition => definition.name))),
        ].filter(Boolean).join('\n\n');
        this.conversation = new ConversationManager();
        this.conversation.reset(enhancedSystemPrompt);
        this.refreshSkillsPrompt();
    }

    /**
     * Each sub-agent is its own conversation, so it gets its own key: sharing the
     * lead's would route unrelated prefixes to one backend and evict each other.
     */
    private resolvePromptCache(): PromptCacheDirective | undefined {
        const config = this.options.featureConfig;
        const provider = this.llm.getName?.() as ProviderName | undefined;
        if (!config) return undefined;
        const enabled = this.options.isPromptCachingEnabled?.(provider)
            ?? isPromptCachingEnabled(config, undefined, provider);
        return enabled ? getSessionPromptCacheDirective(`subagent:${this.sessionId}`) : undefined;
    }

    /** Keeps the skills section in step with this agent's activation state. */
    private refreshSkillsPrompt(): void {
        if (!this.skills) return;
        const canActivate = this.toolManager.listToolNames().includes('skill');
        const prompt = this.skills.buildPrompt({ canActivate });
        if (prompt !== this.lastSkillsPrompt) {
            this.conversation.addMessage({ role: 'user', content: prompt });
            this.lastSkillsPrompt = prompt;
        }
    }

    /**
     * Build system prompt with tool signatures for the LLM
     */
    private buildSystemPrompt(basePrompt: string, tools: ToolDefinition[]): string {
        const codeMode = tools.some(tool => tool.name === CODE_MODE_TOOL_NAME);
        if (codeMode) {
            basePrompt += '\nUse run_tool_script as the default dispatch path. Call tools.<name>(args) in plain JavaScript, await dependent work in order, and return concise evidence. tool_search returns exact schemas for only your allowed tools; discovery never expands your permissions or the native registry. Each nested call passes through the normal policy and hooks. If a result has images: true, return so you can inspect the attached evidence before proceeding.';
            basePrompt = [basePrompt, ...codeModeArgumentHints(tools)].join('\n');
            tools = tools.filter(tool => !isScriptCallableTool(tool.name) || tool.name === 'tool_search');
        }
        const toolSignatures = tools.map(def => this.formatToolSignature(def)).join('\n');

        if (this.supportsNativeToolCalling) {
            return [
                basePrompt,
                '',
                '## Available Tools',
                'Use the native tool interface to call the following tools when needed:',
                '',
                toolSignatures,
                '',
                '### Parallel Tool Calling',
                'Call multiple independent tools together through the native tool interface.',
                '',
                'After receiving tool results, analyze those observations before choosing another tool.',
                'When the task is complete, respond normally with the final answer.',
                '',
                `Depth: ${this.options.depth}/${this.options.maxDepth} ${this.delegator ? '(can delegate further)' : '(max depth reached)'}`
            ].join('\n');
        }

        return [
            basePrompt,
            '',
            '## Available Tools',
            'You have access to the following tools. Use them when needed:',
            '',
            toolSignatures,
            '',
            '### Parallel Tool Calling',
            'When performing multiple independent operations, include all tool calls in a single toolCalls array.',
            'They will execute in parallel for faster results.',
            '',
            '## Response Format',
            'Always respond with structured JSON:',
            '```json',
            '{',
            '  "thought": "Your reasoning about what to do next",',
            '  "reflection": "What the previous tool outputs established before another tool call",',
            '  "toolCalls": [{"tool": "tool_name", "args": {...}}],',
            '  "finalResponse": "Your final answer when done (omit toolCalls if providing this)"',
            '}',
            '```',
            '',
            `Depth: ${this.options.depth}/${this.options.maxDepth} ${this.delegator ? '(can delegate further)' : '(max depth reached)'}`
        ].join('\n');
    }

    /**
     * Format a tool definition as a signature string
     */
    private formatToolSignature(def: ToolDefinition): string {
        const params = def.parameters?.properties
            ? Object.entries(def.parameters.properties)
                .map(([name, prop]) => {
                    const required = def.parameters?.required?.includes(name) ? '' : '?';
                    return `${name}${required}: ${prop.type}`;
                })
                .join(', ')
            : '';

        return `- ${def.name}(${params}): ${def.description}`;
    }

    public async run(task: string, options: SubAgentRunOptions = {}): Promise<string> {
        const runtime = this.options.peerMessaging ? new PeerCommunicationRuntime({
            messaging: this.options.peerMessaging,
            notify: event => this.options.onPeerEvent?.(event),
            requestAutoTurn: async () => false,
            commitContext: async messages => {
                if (this.options.recordPeerContext) await this.options.recordPeerContext(messages);
                else await this.options.peerMessaging!.recordContext(messages);
                this.conversation.addMessage({ role: 'user', content: formatPeerContext(messages) });
            },
        }) : undefined;
        const aborted = () => runtime?.setPaused('cancelled', true);
        options.signal?.addEventListener('abort', aborted, { once: true });
        runtime?.beginTurn();
        try { return await this.runTask(task, options, runtime); }
        finally { options.signal?.removeEventListener('abort', aborted); await runtime?.close(); }
    }

    private throwIfUnattendedApprovalDenied(): void {
        const tools = this.toolManager.getUnattendedDenials();
        if (tools.length > 0) throw new UnattendedApprovalError(tools);
    }

    private async runTask(task: string, options: SubAgentRunOptions, peerRuntime?: PeerCommunicationRuntime): Promise<string> {
        this.completionState = undefined;
        this.throwIfUnattendedApprovalDenied();
        options.signal?.throwIfAborted();
        console.log(chalk.cyan(`\nSub-agent '${this.name}' starting task... (depth ${this.options.depth}/${this.options.maxDepth})`));

        const projectMemory = await buildWorkerProjectMemoryContext({
            workspaceRoot: this.options.workspaceRoot,
            enabled: this.options.projectMemoryEnabled,
            canSaveMemory: this.toolManager.listDefinitions().some(tool => tool.name === 'save_memory'),
            autoMemory: this.options.featureConfig?.agent?.autoMemory,
            useMemories: areMemoriesUsed(this.options.featureConfig),
        });
        options.signal?.throwIfAborted();
        if (projectMemory) this.conversation.addMessage({ role: 'system', content: projectMemory });

        if (this.options.userRequest) {
            this.conversation.addMessage({ role: 'user', content: `Original user request:\n${this.options.userRequest}` });
        }
        this.conversation.addMessage({ role: 'user', content: task });

        // Get function definitions for LLM function calling
        const definitions = this.toolManager.toFunctionDefinitions();
        const providerSettings = this.options.featureConfig
            ? getProviderConfig(this.options.featureConfig, this.llm.getName?.() as ProviderName | undefined)
            : null;
        const model = this.options.model ?? providerSettings?.model ?? 'unconfigured';
        const contextWindow = getContextWindow(
            model,
            resolveProviderContextWindow(this.options.featureConfig, this.llm.getName?.() as ProviderName | undefined, model),
        );
        const maxTokens = Math.min(16000, Math.max(1, Math.floor(contextWindow * 0.25)));
        const loopGuard = new ToolLoopGuard();
        let latestPublicReply: string | undefined;
        const reflectionGuard = new ToolReflectionGuard();
        let withholdToolsNextRequest = false;
        let consecutiveRepairCount = 0;
        const truncationRecovery = new TruncationRecoveryTracker();
        const maxIterations = resolveSubagentIterationLimit(this.config.maxIterations, this.options.featureConfig?.agent?.subagentMaxIterations, options.maxIterations);
        for (let i = 0; i < maxIterations; i++) {
            options.signal?.throwIfAborted();
            this.consumePendingInstructions();
            await this.options.onProgress?.({ status: 'thinking', usage: this.getUsage() });
            options.signal?.throwIfAborted();
            this.consumePendingInstructions();
            this.refreshSkillsPrompt();
            await peerRuntime?.safeBoundary();
            const finalIteration = i === maxIterations - 1;
            if (finalIteration) {
                this.conversation.addSystemNote('[Iteration limit] This is the final allowed model request. Tools are unavailable. Return a concise final summary of findings, changes, verification, and work still remaining. Do not claim unfinished work is complete.');
            }
            const maxTools = this.llm.getCapabilities?.().maxTools;
            const tools = selectCodeModeTools(definitions, maxTools)
                ?? limitToolSelection(definitions, definitions, this.conversation.history(), maxTools);
            const withholdToolsForRequest = withholdToolsNextRequest;
            withholdToolsNextRequest = false;
            const requestTools = this.supportsNativeToolCalling
                && !loopGuard.isForcingFinalResponse()
                && !withholdToolsForRequest
                && !finalIteration
                && tools.length > 0
                ? tools
                : undefined;

            const requestMessages = normalizePromptRoles(this.toolImages.prepare(this.conversation.history()));
            const requestUsage = calculateContextUsage(
                requestMessages.map(message => ({ ...message, content: toTextOnlyContent(message.content) })),
                requestTools ?? [], model, maxTokens, contextWindow,
            );
            if (requestUsage.isExceeded) {
                throw new ApiError(`[${this.name}] The prepared request exceeds the configured context limit (${contextWindow} tokens). Reduce the delegated task or its tool output.`, 'context_overflow', 0, false);
            }
            this.options.runBudget?.assertRequestAllowed();
            this.options.runBudget?.recordRequest();
            this.throwIfUnattendedApprovalDenied();
            let completion: LLMResponse;
            try {
                completion = await this.llm.complete({
                    sessionId: this.sessionId,
                    messages: requestMessages,
                    // A definition's model is a suggestion resolved by the team policy; never send it raw.
                    model: this.options.model,
                    maxTokens,
                    temperature: 0.2,
                    signal: options.signal,
                    tools: requestTools,
                    toolChoice: requestTools ? 'auto' : undefined,
                    ...(this.promptCache ? { promptCache: this.promptCache } : {}),
                });
            } catch (error) {
                if (!finalIteration || options.signal?.aborted || error instanceof UnattendedApprovalError
                    || (error instanceof Error && error.name === 'AbortError')) throw error;
                return this.finishPartial(latestPublicReply, maxIterations, (error instanceof Error ? error.message : String(error)).slice(0, 1000));
            }
            this.options.runBudget?.recordUsage(completion.usage);
            if (completion.usage) {
                this.usage.promptTokens += completion.usage.promptTokens;
                this.usage.completionTokens += completion.usage.completionTokens;
                this.usage.totalTokens += completion.usage.totalTokens;
                for (const field of ['cacheReadTokens', 'cacheWriteTokens'] as const) {
                    if (completion.usage[field] !== undefined) {
                        this.usage[field] = (this.usage[field] ?? 0) + completion.usage[field];
                    }
                }
            }
            await this.options.onProgress?.({ status: 'thinking', usage: this.getUsage() });
            options.signal?.throwIfAborted();
            const said = completion.content?.trim();
            if (said) await this.options.onProgress?.({ status: 'assistant', text: said, usage: this.getUsage() });

            // Prefer native tool calls if available
            const payload = this.reactionParser.parseAssistantResponse(completion);
            const turnOutcome = evaluateAssistantTurn({
                completion,
                payload,
            });

            if (turnOutcome.type === 'refused') {
                return this.finishRecovery(turnOutcome.response ?? latestPublicReply, 'The provider declined the delegated request.');
            }
            if (turnOutcome.type === 'finish') latestPublicReply = turnOutcome.response;
            if (turnOutcome.type === 'repair' && turnOutcome.partialResponse) latestPublicReply = turnOutcome.partialResponse;

            if (finalIteration) {
                return this.finishPartial(latestPublicReply, maxIterations);
            }

            if (turnOutcome.type === 'repair') {
                if (turnOutcome.reason === 'truncated_response') {
                    consecutiveRepairCount = 0;
                    if (turnOutcome.partialResponse) {
                        this.conversation.addMessage({ role: 'assistant', content: turnOutcome.partialResponse });
                    }
                    const truncationDecision = truncationRecovery.observeTruncation(turnOutcome.instruction);
                    if (truncationDecision.type === 'exhausted') {
                        return this.finishRecovery(latestPublicReply, `Provider ${truncationDecision.summary}.`);
                    }
                    this.conversation.addSystemNote(truncationDecision.note);
                    continue;
                }

                truncationRecovery.observeCompleteResponse();
                consecutiveRepairCount += 1;
                if (consecutiveRepairCount >= 3) {
                    return this.finishRecovery(latestPublicReply, turnOutcome.reason === 'malformed_tool_call'
                        ? 'The provider returned malformed tool calls after three attempts.'
                        : 'The provider returned no user-visible result after three attempts.');
                }
                this.conversation.addSystemNote(turnOutcome.instruction);
                continue;
            }

            consecutiveRepairCount = 0;
            truncationRecovery.observeCompleteResponse();

            // Preserve native tool_calls on the assistant turn so Responses API
            // providers (xAI OAuth / Grok 4.5) can continue multi-turn tool use.
            const assistantToolCalls = resolveAssistantToolCalls(
                completion.toolCalls,
                payload.toolCalls,
                this.supportsNativeToolCalling,
            );
            const assistantMessage: LLMMessage = {
                role: 'assistant',
                content: completion.content || '',
            };
            if (assistantToolCalls.length) {
                assistantMessage.tool_calls = assistantToolCalls;
            }
            if (completion.reasoningBlocks?.length) {
                assistantMessage.reasoningBlocks = completion.reasoningBlocks;
            }
            this.conversation.addMessage(assistantMessage);

            if (payload.thought) {
                console.log(chalk.gray(`[${this.name}] ${payload.thought}`));
            }

            if (turnOutcome.type === 'continue_with_tools') {
                const toolCalls = turnOutcome.toolCalls;
                if (withholdToolsForRequest) {
                    this.recordRejectedNativeToolCalls(
                        toolCalls,
                        'Tool call not executed: tools were unavailable for the one-response integrity recovery.',
                    );
                    this.conversation.addSystemNote(
                        '[Tool Result Integrity] A tool call emitted during the tool-free recovery was not executed. '
                        + 'Tool access is restored for the next response; retry the required call once, or provide the final answer.',
                    );
                    continue;
                }
                const reflectionDecision = reflectionGuard.evaluate(payload, {
                    requireExplicitReflection: !this.supportsNativeToolCalling,
                });
                if (reflectionDecision.type === 'integrity_failure') {
                    withholdToolsNextRequest = true;
                    this.recordRejectedNativeToolCalls(
                        toolCalls,
                        'Tool call not executed: prior tool-result visibility was reported as unavailable.',
                    );
                    this.conversation.addSystemNote(
                        '[Tool Result Integrity] Prior tool results were reported as unavailable. '
                        + 'The proposed follow-up tools were not executed. '
                        + 'Use the results already in the conversation and provide the final answer.'
                    );
                    continue;
                }

                if (reflectionDecision.type === 'require_reflection') {
                    this.recordRejectedNativeToolCalls(
                        toolCalls,
                        'Tool call not executed: reflection on the previous tool results is required first.',
                    );
                    this.conversation.addSystemNote(
                        '[Reflection Required] Analyze the previous tool results before calling another tool. '
                        + 'Include a reflection explaining what the outputs established and why the next call is needed.'
                    );
                    continue;
                }

                const decision = loopGuard.observeCalls(toolCalls);
                if (decision.type !== 'allow') {
                    this.recordRejectedNativeToolCalls(
                        toolCalls,
                        'Tool call not executed: the loop guard requires a final response.',
                    );
                    this.conversation.addSystemNote(
                        '[Critical Loop Guard] Tool calls and outputs are repeating without progress. '
                        + 'Stop calling tools and provide the final answer using the existing results.'
                    );
                    if (decision.type === 'reject' && decision.exhausted) {
                        return this.finishRecovery(latestPublicReply, 'Repeated tool calls stopped without progress.');
                    }
                    continue;
                }

                // Execute tools
                await this.options.onProgress?.({
                    status: 'tool', tool: toolCalls.map(call => call.tool).join(', '), usage: this.getUsage(),
                });
                options.signal?.throwIfAborted();
                const results = await this.toolManager.execute(toolCalls, undefined, {
                    signal: options.signal,
                    registerToolImages: (images, signal) => this.toolImages.register(images, signal),
                });
                this.throwIfUnattendedApprovalDenied();
                options.signal?.throwIfAborted();

                for (let j = 0; j < results.length; j++) {
                    const result = results[j];
                    const toolCall = toolCalls[j];
                    const content = formatToolObservation(result);
                    await this.options.onProgress?.({ status: 'tool', tool: result.tool, output: content, usage: this.getUsage() });

                    const message: LLMMessage = {
                        role: 'tool',
                        name: result.tool,
                        content,
                        tool_call_id: toolCall?.id
                    };
                    const imageErrors: string[] = [];
                    if (result.imagePaths?.length) {
                        const attachment = await this.toolImages.attach(message, result.imagePaths, options.signal);
                        options.signal?.throwIfAborted();
                        if (attachment.error) imageErrors.push(attachment.error);
                    }
                    if (result.imageRefs?.length) {
                        const attachment = await this.toolImages.attachRegistered(message, result.imageRefs, options.signal);
                        options.signal?.throwIfAborted();
                        if (attachment.error) imageErrors.push(attachment.error);
                    }
                    if (imageErrors.length > 0) {
                        message.content += `\n[Visual inspection unavailable] ${imageErrors.join(' ').slice(0, 1_000)}`;
                    }
                    this.conversation.addMessage(message);

                    if (!result.success) {
                        console.log(chalk.red(`[${this.name}] Tool ${result.tool} failed: ${content}`));
                    }
                }
                if (loopGuard.observeResults(results).forcedFinalResponse) {
                    this.conversation.addSystemNote(
                        '[Critical Loop Guard] Tool calls and outputs are repeating without progress. '
                        + 'Do not call tools again. Provide the final answer using the current results.'
                    );
                }
                reflectionGuard.expectReflection();
                continue;
            }

            if (this.consumePendingInstructions()) continue;
            if ((await peerRuntime?.finishTurn())?.continueTurn) continue;

            // No tools, return final response
            console.log(chalk.cyan(`[${this.name}] Finished.`));
            this.completionState = { status: 'completed' };
            return turnOutcome.response;
        }

        return this.finishPartial(latestPublicReply, maxIterations);
    }

    private finishRecovery(reply: string | undefined, reason: string): never {
        throw new SubAgentExecutionError([reply, reason].filter(Boolean).join('\n\n'));
    }

    private finishPartial(summary: string | undefined, maxIterations: number, summaryError?: string): string {
        this.completionState = { status: 'partial', reason: 'iteration_limit' };
        const observations = this.conversation.history().filter(message => message.role === 'tool')
            .slice(-4).map(message => toTextOnlyContent(message.content).slice(0, 1500)).join('\n\n');
        const report = summary?.trim() || `No final summary was returned. Work remains unverified.${summaryError ? `\nFinal summary request failed: ${summaryError}` : ''}${observations ? `\nRecent observations:\n${observations}` : ''}`;
        return `[Partial result: iteration limit reached (${maxIterations} model requests).]\n${report}`;
    }

    public getCompletionState(): SubAgentCompletionState | undefined {
        return this.completionState ? { ...this.completionState } : undefined;
    }

    public getUsage(): LLMUsage {
        return { ...this.usage };
    }

    private consumePendingInstructions(): boolean {
        const instructions = (this.options.getPendingInstructions?.() ?? []).filter(instruction => instruction.trim());
        for (const content of instructions) {
            this.conversation.addMessage({ role: 'user', content });
            void Promise.resolve(this.options.onProgress?.({ status: 'instruction', text: content.trim() })).catch(() => {});
        }
        return instructions.length > 0;
    }

    private recordRejectedNativeToolCalls(calls: ToolCallRequest[], content: string): void {
        if (!this.supportsNativeToolCalling) return;

        for (const call of calls) {
            if (!call.id) continue;
            this.conversation.addMessage({
                role: 'tool',
                name: call.tool,
                content,
                tool_call_id: call.id,
            });
        }
    }
}
