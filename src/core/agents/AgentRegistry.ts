/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { REASONING_EFFORTS } from '../../types.js';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { AUTOHAND_PATHS } from '../../constants.js';
import { resolveEmbeddedBuiltinAssetDirectory } from '../../skills/embeddedBuiltinAssets.js';
import type { ExternalAgentsConfig, InlineAgentDefinition } from '../../types.js';
import type { ExtensionAgentContribution, ExtensionScope } from '../../extensions/types.js';
import { BUILTIN_AGENT_HANDOFF } from './builtinAgentContract.js';
import { isValidSubagentIterationLimit, MAX_SUBAGENT_ITERATIONS } from './subagentIterations.js';
import {
    isCatalogManagedContent,
    readCatalogProvenance,
    type CatalogProvenanceManifest,
} from './catalogProvenance.js';

export const BUILTIN_AGENT_NAMES = [
    'autohand-review',
    'code-cleaner',
    'debugger',
    'docs-writer',
    'implementer',
    'planner',
    'product-interviewer',
    'release-readiness',
    'requirements-translator',
    'researcher',
    'reviewer',
    'security-auditor',
    'software-architect',
    'tester',
    'todo-resolver',
] as const;

// Schema for Agent Configuration
export const AGENT_REASONING_LEVELS = REASONING_EFFORTS;

export const AgentConfigSchema = z.object({
    description: z.string(),
    systemPrompt: z.string(),
    tools: z.array(z.string()),
    model: z.string().optional(),
    maxIterations: z.number().int().min(1).max(MAX_SUBAGENT_ITERATIONS).optional(),
    /** Reasoning depth the agent wants; providers with a reasoning tier route it there. */
    reasoning: z.enum(AGENT_REASONING_LEVELS).optional(),
    /** Skills whose instructions are active for this agent from the first request. */
    skills: z.array(z.string()).optional(),
});

export function parseAgentReasoning(value: string | undefined): AgentConfig['reasoning'] {
    const normalized = value?.trim().toLowerCase();
    return (AGENT_REASONING_LEVELS as readonly string[]).includes(normalized ?? '')
        ? normalized as AgentConfig['reasoning']
        : undefined;
}

export type AgentConfig = z.infer<typeof AgentConfigSchema>;

/**
 * Input schema for agents injected inline via `--agents <json>`.
 * Matches the Claude Code format: a map of agent name to definition, where each
 * definition uses `prompt` (mapped to the registry's `systemPrompt`).
 */
export const InlineAgentInputSchema = z.object({
    description: z.string().min(1, 'agent "description" is required'),
    prompt: z.string().min(1, 'agent "prompt" is required'),
    tools: z.union([z.array(z.string()), z.string()]).optional(),
    model: z.string().optional(),
    maxIterations: z.number().int().min(1).max(MAX_SUBAGENT_ITERATIONS).optional(),
    reasoning: z.enum(AGENT_REASONING_LEVELS).optional(),
    skills: z.union([z.array(z.string()), z.string()]).optional(),
});

export const InlineAgentsInputSchema = z
    .record(z.string().min(1, 'agent name is required'), InlineAgentInputSchema)
    .refine((value) => Object.keys(value).length > 0, { message: 'no agents defined' });

/**
 * Detect whether a `--agents` value is inline JSON (Claude Code style) rather
 * than a filesystem path to an external agents directory.
 */
export function looksLikeInlineAgents(value: string): boolean {
    return value.trim().startsWith('{');
}

function normalizeInlineTools(tools?: string[] | string): string[] {
    const values = Array.isArray(tools)
        ? tools
        : typeof tools === 'string'
            ? tools.split(',')
            : [];
    const cleaned = values.map((tool) => tool.trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : ['*'];
}

/**
 * Parse and validate inline agent definitions supplied via `--agents <json>`.
 * Accepts a JSON string or an already-parsed object and throws an Error with a
 * human-readable message when the payload is malformed or fails validation.
 */
export function parseInlineAgents(input: string | Record<string, unknown>): InlineAgentDefinition[] {
    let raw: unknown = input;
    if (typeof input === 'string') {
        try {
            raw = JSON.parse(input);
        } catch (error) {
            throw new Error(`invalid JSON (${(error as Error).message})`);
        }
    }

    const result = InlineAgentsInputSchema.safeParse(raw);
    if (!result.success) {
        const issue = result.error.issues[0];
        const location = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
        throw new Error(`${location}${issue?.message ?? 'invalid agents definition'}`);
    }

    return Object.entries(result.data).map(([name, def]) => ({
        name,
        description: def.description,
        systemPrompt: def.prompt,
        tools: normalizeInlineTools(def.tools),
        model: def.model,
        ...(def.maxIterations === undefined ? {} : { maxIterations: def.maxIterations }),
        ...(def.reasoning ? { reasoning: def.reasoning } : {}),
        ...(normalizeInlineTools(def.skills).length ? { skills: normalizeInlineTools(def.skills) } : {}),
    }));
}

/** Source of an agent definition */
export type AgentSource = 'builtin' | 'user' | 'catalog' | 'external' | 'extension' | 'auto-generated' | 'session';

export interface AgentDefinition extends AgentConfig {
    name: string; // Derived from filename
    path: string;
    /** Where this agent was loaded from */
    source: AgentSource;
    extensionId?: string;
    extensionVersion?: string;
    extensionScope?: ExtensionScope;
}

function extractMarkdownTitle(content: string): string | null {
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('#')) {
            return trimmed.replace(/^#+\s*/, '').trim() || null;
        }
        return trimmed;
    }
    return null;
}

function parseMarkdownAgent(content: string): {
    description: string | null;
    systemPrompt: string;
    tools: string[];
    model?: string;
    maxIterations?: number;
    reasoning?: AgentConfig['reasoning'];
    skills?: string[];
} {
    const frontmatterMatch = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
    if (!frontmatterMatch) {
        return {
            description: extractMarkdownTitle(content),
            systemPrompt: content,
            tools: [],
        };
    }

    const [, frontmatter, body] = frontmatterMatch;
    const meta: Record<string, string> = {};
    for (const line of frontmatter.split('\n')) {
        const match = line.match(/^(\w+):\s*(.+)$/);
        if (match) {
            meta[match[1]] = match[2].trim();
        }
    }

    const maxIterations = meta.maxIterations === undefined ? undefined : Number(meta.maxIterations);
    if (maxIterations !== undefined && !isValidSubagentIterationLimit(maxIterations)) {
        throw new Error(`maxIterations must be an integer between 1 and ${MAX_SUBAGENT_ITERATIONS}.`);
    }

    return {
        description: meta.description || extractMarkdownTitle(body),
        systemPrompt: body.trim(),
        tools: meta.tools ? meta.tools.split(',').map((t) => t.trim()).filter(Boolean) : [],
        model: meta.model,
        ...(maxIterations === undefined ? {} : { maxIterations }),
        reasoning: parseAgentReasoning(meta.reasoning),
        ...(meta.skills ? { skills: meta.skills.split(',').map((name) => name.trim()).filter(Boolean) } : {}),
    };
}

async function isDuplicateBuiltin(filePath: string): Promise<boolean> {
    // Folder sync can restore a previous build as e.g. "planner 2.md".
    const original = filePath.replace(/ (?:[2-9]|[1-9]\d+)(\.(?:md|markdown|json))$/u, '$1');
    if (original === filePath) return false;

    try {
        const [canonical, candidate] = await Promise.all([fs.readFile(original), fs.readFile(filePath)]);
        return canonical.equals(candidate);
    } catch {
        return false;
    }
}

export class AgentRegistry {
    private static instance: AgentRegistry;
    private agents: Map<string, AgentDefinition> = new Map();
    /**
     * Session-scoped agents injected via `--agents <json>`. Kept separate from
     * file-loaded agents so they survive `loadAgents()` (which clears `agents`)
     * and take precedence over agents with the same name.
     */
    private sessionAgents: Map<string, AgentDefinition> = new Map();
    private extensionAgents: Map<string, AgentDefinition> = new Map();
    private agentsDir: string;
    private externalPaths: string[] = [];
    private catalogProvenance: CatalogProvenanceManifest = { schemaVersion: 1, entries: {} };

    private builtinAgentDirectories: string[] | undefined;
    private embeddedBuiltinAssetsRoot: string | undefined;

    private constructor() {
        this.agentsDir = AUTOHAND_PATHS.agents;
    }

    public static getInstance(): AgentRegistry {
        if (!AgentRegistry.instance) {
            AgentRegistry.instance = new AgentRegistry();
        }
        return AgentRegistry.instance;
    }

    /**
     * Set external agent paths from config
     * Supports tilde (~) expansion for home directory
     */
    public setExternalPaths(paths: string[]): void {
        this.externalPaths = paths.map(p =>
            p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p
        );
    }

    /**
     * Apply external agent settings from the loaded Autohand config.
     */
    public configureExternalAgents(config?: ExternalAgentsConfig): void {
        if (config?.enabled !== true) {
            this.setExternalPaths([]);
            return;
        }
        this.setExternalPaths(config.paths ?? []);
    }

    /**
     * Get configured external paths
     */
    public getExternalPaths(): string[] {
        return [...this.externalPaths];
    }

    /**
     * Scans the agents directory and all external paths for agent configurations.
     */
    public async loadAgents(): Promise<void> {
        this.agents.clear();
        this.catalogProvenance = await readCatalogProvenance(this.agentsDir);

        // Load from main autohand agents directory
        await this.loadAgentsFromDir(this.agentsDir, 'user');

        // Load from external paths
        for (const extPath of this.externalPaths) {
            await this.loadAgentsFromDir(extPath, 'external');
        }

        // Built-ins loaded last so user agents take priority (first-loaded-wins)
        await this.loadBuiltinAgents();
    }

    /**
     * Load agents from a specific directory
     */
    private async loadAgentsFromDir(dir: string, source: AgentSource): Promise<void> {
        try {
            // Only create the main agents dir, not external or builtin ones
            if (source !== 'builtin' && source !== 'external') {
                await fs.mkdir(dir, { recursive: true });
            }

            const exists = await fs.access(dir).then(() => true).catch(() => false);
            if (!exists) {
                return;
            }

            const files = await fs.readdir(dir);

            for (const file of files) {
                const filePath = path.join(dir, file);

                // Check if it's a file, not a directory
                const stat = await fs.stat(filePath).catch(() => null);
                if (!stat?.isFile()) {
                    continue;
                }
                if (source === 'builtin' && await isDuplicateBuiltin(filePath)) {
                    continue;
                }

                if (file.endsWith('.json')) {
                    await this.loadJsonAgent(filePath, source);
                    continue;
                }
                if (file.endsWith('.md') || file.endsWith('.markdown')) {
                    await this.loadMarkdownAgent(filePath, source);
                }
            }
        } catch (error) {
            // Only warn for main directory errors, not missing external paths
            if (source === 'user') {
                console.error(`Error loading agents from ${dir}:`, error);
            }
        }
    }

    public getAgent(name: string): AgentDefinition | undefined {
        return this.sessionAgents.get(name) ?? this.agents.get(name) ?? this.extensionAgents.get(name);
    }

    public getAllAgents(): AgentDefinition[] {
        const merged = new Map<string, AgentDefinition>();
        for (const agent of this.extensionAgents.values()) {
            merged.set(agent.name, agent);
        }
        for (const agent of this.agents.values()) {
            merged.set(agent.name, agent);
        }
        // Session agents override file-based agents with the same name.
        for (const agent of this.sessionAgents.values()) {
            merged.set(agent.name, agent);
        }
        return Array.from(merged.values());
    }

    public setExtensionAgents(definitions: ExtensionAgentContribution[]): void {
        const nextAgents = new Map<string, AgentDefinition>();
        for (const definition of definitions) {
            nextAgents.set(definition.name, {
                name: definition.name,
                path: definition.provenance.file,
                source: 'extension',
                description: definition.description,
                systemPrompt: definition.systemPrompt,
                tools: definition.tools.length > 0 ? definition.tools : ['*'],
                model: definition.model,
                extensionId: definition.provenance.extensionId,
                extensionVersion: definition.provenance.extensionVersion,
                extensionScope: definition.provenance.scope,
            });
        }
        this.extensionAgents = nextAgents;
    }

    /**
     * Replace the set of session-scoped agents (injected via `--agents <json>`).
     * Passing an empty array clears any previously registered session agents.
     */
    public setSessionAgents(defs: InlineAgentDefinition[]): void {
        this.sessionAgents.clear();
        for (const def of defs) {
            this.sessionAgents.set(def.name, {
                name: def.name,
                path: `<inline:${def.name}>`,
                source: 'session',
                description: def.description,
                systemPrompt: def.systemPrompt,
                tools: def.tools.length > 0 ? def.tools : ['*'],
                model: def.model,
                ...(def.maxIterations === undefined ? {} : { maxIterations: def.maxIterations }),
                ...(def.reasoning ? { reasoning: def.reasoning } : {}),
                ...(def.skills?.length ? { skills: def.skills } : {}),
            });
        }
    }

    public clearSessionAgents(): void {
        this.sessionAgents.clear();
    }

    public getSessionAgents(): AgentDefinition[] {
        return Array.from(this.sessionAgents.values());
    }

    public getAgentsDirectory(): string {
        return this.agentsDir;
    }

    /**
     * Get agents filtered by source
     */
    public getAgentsBySource(source: AgentSource): AgentDefinition[] {
        return this.getAllAgents().filter(a => a.source === source);
    }

    private async loadJsonAgent(filePath: string, source: AgentSource): Promise<void> {
        const name = path.basename(filePath, '.json');
        try {
            const content = await fs.readFile(filePath, 'utf-8');
            const json = JSON.parse(content);
            const config = AgentConfigSchema.parse(json);
            const resolvedSource = source === 'user' && isCatalogManagedContent(
                name,
                path.basename(filePath),
                content,
                this.catalogProvenance,
            ) ? 'catalog' : source;
            // Don't overwrite existing agents (first loaded wins)
            if (!this.agents.has(name)) {
                this.agents.set(name, { name, path: filePath, source: resolvedSource, ...config });
            }
        } catch (error) {
            console.warn(`Failed to load agent '${name}': ${(error as Error).message}`);
        }
    }

    private async loadMarkdownAgent(filePath: string, source: AgentSource): Promise<void> {
        const name = path.basename(filePath, path.extname(filePath));
        try {
            const content = await fs.readFile(filePath, 'utf-8');
            const parsed = parseMarkdownAgent(content);
            const resolvedSource = source === 'user' && isCatalogManagedContent(
                name,
                path.basename(filePath),
                content,
                this.catalogProvenance,
            ) ? 'catalog' : source;
            const definition: AgentDefinition = {
                name,
                path: filePath,
                source: resolvedSource,
                description: parsed.description || `Agent ${name}`,
                systemPrompt: source === 'builtin'
                    ? `${parsed.systemPrompt}\n\n${BUILTIN_AGENT_HANDOFF}`
                    : parsed.systemPrompt,
                tools: parsed.tools.length > 0 ? parsed.tools : ['*'],
                model: parsed.model,
                ...(parsed.maxIterations === undefined ? {} : { maxIterations: parsed.maxIterations }),
                ...(parsed.reasoning ? { reasoning: parsed.reasoning } : {}),
                ...(parsed.skills?.length ? { skills: parsed.skills } : {}),
            };
            if (!this.agents.has(name)) {
                this.agents.set(name, definition);
            }
        } catch (error) {
            console.warn(`Failed to load agent '${name}': ${(error as Error).message}`);
        }
    }

    /**
     * Load built-in agent definitions bundled with the package.
     * These have `source: 'builtin'` and lower priority than user agents
     * (loaded after user agents, so first-loaded-wins applies).
     */
    public async loadBuiltinAgents(): Promise<void> {
        for (const builtinDir of this.getBuiltinAgentDirectories()) {
            const exists = await fs.access(builtinDir).then(() => true).catch(() => false);
            if (exists) {
                await this.loadAgentsFromDir(builtinDir, 'builtin');
                return;
            }
        }

        // A compiled binary ships no agents/builtin directory; use the embedded copy.
        const embeddedDir = await resolveEmbeddedBuiltinAssetDirectory('agents', {
            root: this.embeddedBuiltinAssetsRoot,
        });
        await this.loadAgentsFromDir(embeddedDir, 'builtin');
    }

    /**
     * Point built-in lookups elsewhere; tests use this to simulate a compiled
     * binary that carries no agents/builtin directory beside the module.
     */
    public setBuiltinAgentDirectories(directories: string[] | undefined, embeddedAssetsRoot?: string): void {
        this.builtinAgentDirectories = directories;
        this.embeddedBuiltinAssetsRoot = embeddedAssetsRoot;
    }

    private getBuiltinAgentDirectories(): string[] {
        if (this.builtinAgentDirectories) {
            return this.builtinAgentDirectories;
        }
        const moduleDir = path.dirname(fileURLToPath(import.meta.url));
        return [
            path.join(moduleDir, '../../agents/builtin'),
            path.join(moduleDir, 'agents/builtin'),
        ];
    }
}
