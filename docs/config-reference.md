# Autohand Configuration Reference

Complete reference for all configuration options in `~/.autohand/config.json` (or `.toml`/`.yaml`/`.yml`).

> **Tip:** Most settings below can be changed interactively using the `/settings` command instead of editing the file manually.

Localized references:

- [English](./config-reference.md)
- [日本語](./config-reference_ja.md)
- [简体中文](./config-reference_zh.md)
- [繁體中文](./config-reference_zh-tw.md)
- [한국어](./config-reference_ko.md)
- [Deutsch](./config-reference_de.md)
- [Español](./config-reference_es.md)
- [Français](./config-reference_fr.md)
- [Italiano](./config-reference_it.md)
- [Polski](./config-reference_pl.md)
- [Русский](./config-reference_ru.md)
- [Português (Brasil)](./config-reference_ptBR.md)
- [Türkçe](./config-reference_tr.md)
- [Čeština](./config-reference_cs.md)
- [Magyar](./config-reference_hu.md)
- [हिन्दी](./config-reference_hi.md)
- [Bahasa Indonesia](./config-reference_id.md)

## Table of Contents

For local repository scanning and credential reuse during workflow uploads, see
[Repository discovery](./discovery.md).

- [Configuration File Location](#configuration-file-location)
- [Environment Variables](#environment-variables)
- [Bare Mode](#bare-mode)
- [Foreground Mode](#foreground-mode)
- [Provider Settings](#provider-settings)
- [Workspace Settings](#workspace-settings)
- [UI Settings](#ui-settings)
- [Agent Settings](#agent-settings)
- [Concurrent Session Awareness](#concurrent-session-awareness)
- [Local Peer Communication](#local-peer-communication)
- [Permissions Settings](#permissions-settings)
- [Patch Mode](#patch-mode)
- [Network Settings](#network-settings)
- [Required Ports and Agent Transports](#required-ports-and-agent-transports)
- [Telemetry Settings](#telemetry-settings)
- [Agent Trace Settings](#agent-trace-settings)
- [External Agents](#external-agents)
- [Skills System](#skills-system)
- [API Settings](#api-settings)
- [Authentication Settings](#authentication-settings)
- [Community Skills Settings](#community-skills-settings)
- [Share Settings](#share-settings)
- [Settings Sync](#settings-sync)
- [Hooks Settings](#hooks-settings)
- [MCP Settings](#mcp-settings)
- [Chrome Extension Settings](#chrome-extension-settings)
- [Dream Settings](#dream-settings)
- [Complete Example](#complete-example)

---

## Configuration File Location

Autohand looks for configuration in this order:

1. `AUTOHAND_CONFIG` environment variable (custom path)
2. `~/.autohand/config.toml`
3. `~/.autohand/config.yaml`
4. `~/.autohand/config.yml`
5. `~/.autohand/config.json` (default)

You can also override the base directory:

```bash
export AUTOHAND_HOME=/custom/path  # Changes ~/.autohand to /custom/path
```

### Profiles and One-Run Overrides

A profile is a partial config stored under `profiles.<name>` and selected with `--profile <name>`. `--set key=value` overrides one setting with a dotted path; repeat it for several. Values are parsed as JSON when they parse (`true`, `50`, `["a","b"]`) and kept as text otherwise.

```json
{
  "provider": "openrouter",
  "profiles": {
    "review": {
      "provider": "autohandai",
      "autohandai": { "model": "moa" },
      "permissions": { "mode": "restricted" },
      "ui": { "showThinking": true }
    }
  }
}
```

```bash
autohand --profile review
autohand --set ui.theme=aurora --set agent.maxIterations=50
autohand doctor --profile review --json
```

Precedence, lowest first: config file, workspace `.autohand` overlays, environment variables, profile, `--set`. Both layers exist for the run only: nothing is written to the config file, and a save triggered during the run (for example by `/model` or `/theme`) restores the file's own value under every layered path unless you changed that setting during the run, in which case your change is kept. Neither a profile nor `--set` can touch `auth` or `profiles`. An unknown profile name stops startup with the list of defined profiles.

---

## Environment Variables

| Variable                               | Description                                      | Example                          |
| -------------------------------------- | ------------------------------------------------ | -------------------------------- |
| `AUTOHAND_HOME`                        | Base directory for all Autohand data             | `/custom/path`                   |
| `AUTOHAND_CONFIG`                      | Custom config file path                          | `/path/to/config.toml`           |
| `AUTOHAND_PROVIDER`                    | Select provider for this process, overriding global and workspace selection | `autohandai` |
| `AUTOHAND_MODELS_CATALOG`              | Custom provider model catalog path               | `/path/to/models.json`           |
| `AUTOHAND_API_URL`                     | API endpoint (overrides config)                  | `https://api.autohand.ai`        |
| `AUTOHAND_AUTH_URL`                    | Sign-in and account-sync website origin (independent of `AUTOHAND_API_URL`) | `https://autohand.ai` |
| `AUTOHAND_AUTH_API_URL`                | Canonical CLI device-auth API base; normally leave unset | `https://api.autohand.ai/v1/auth` |
| `AUTOHAND_SECRET`                      | Company/team secret key                          | `sk-xxx`                         |
| `AUTOHAND_PERMISSION_CALLBACK_URL`     | URL for permission callback (experimental)       | `http://localhost:3000/callback` |
| `AUTOHAND_PERMISSION_CALLBACK_TIMEOUT` | Timeout for permission callback in ms            | `5000`                           |
| `AUTOHAND_NON_INTERACTIVE`             | Run in non-interactive mode                      | `1`                              |
| `AUTOHAND_YES`                         | Auto-confirm all prompts                         | `1`                              |
| `AUTOHAND_NO_BANNER`                   | Disable startup banner                           | `1`                              |
| `AUTOHAND_STREAM_TOOL_OUTPUT`          | Stream tool output in real-time                  | `1`                              |
| `AUTOHAND_MAX_COMMAND_OUTPUT_CHARS`    | Override the model-visible command-output limit; integer of at least `1024` | `30000` |
| `AUTOHAND_DEBUG`                       | Enable debug logging                             | `1`                              |
| `AUTOHAND_THINKING_LEVEL`              | Set reasoning depth level                        | `normal`                         |
| `AUTOHAND_CLIENT_NAME`                 | Client/editor identifier (set by ACP extensions) | `zed`                            |
| `AUTOHAND_CLIENT_VERSION`              | Client version (set by ACP extensions)           | `0.169.0`                        |
| `AUTOHAND_CODE`                        | Environment detection flag (set automatically)   | `1`                              |
| `AUTOHAND_CODE_SIMPLE`                 | Enable bare mode without passing `--bare`        | `1`                              |
| `AUTOHAND_DISABLE_STATEFUL_READ`       | Emergency opt-out for all stateful-read experiments | `1`                           |
| `AUTOHAND_COMPUTER_USE_GLIDE_MS`       | Initial managed cursor movement duration, 0–5000 ms; default 50, zero uses engine timing | `150` |

### Process provider selection

Set `AUTOHAND_PROVIDER=autohandai` to select Autohand AI for this process even
when the global configuration or `.autohand/settings.local.json` selects another
provider. Supply inference credentials through `AUTOHAND_AI_API_KEY`,
`AUTOHAND_AI_BASE_URL`, and `AUTOHAND_AI_PLAN`; normal account authentication
still applies. Existing feature gates remain in effect.

The override accepts the normal built-in, `custom:<id>`, and `extension:<id>`
provider names. An empty or unsupported explicit value fails startup. Omitting
the variable preserves normal saved-provider selection. Incidental settings
saves retain the saved provider selection and its configuration section,
including credentials, instead of writing process-only values to disk. For
custom or extension providers, their configuration map is retained from disk.

### Thinking Level

The `AUTOHAND_THINKING_LEVEL` environment variable controls the depth of reasoning the model uses:

| Value      | Description                                                           |
| ---------- | --------------------------------------------------------------------- |
| `none`     | Direct responses without visible reasoning                            |
| `normal`   | Standard reasoning depth (default)                                    |
| `extended` | Deep reasoning for complex tasks, shows more detailed thought process |

This is typically set by ACP client extensions (like Zed) through the config dropdown.

```bash
# Example: Use extended thinking for complex tasks
AUTOHAND_THINKING_LEVEL=extended autohand --prompt "refactor this module"
```

---

## Foreground Mode

Run `autohand --no-daemon` to disable automatic background services for this invocation. Normal foreground model requests, file tools, shell commands, Git, slash commands, and session history remain available.

The flag skips trace-daemon reconciliation, settings sync, pings, account polling, peer heartbeats, update/catalog/announcement prefetches, suggestions, automatic memory reflection, repository readiness, hooks, MCP and computer/browser helpers. Native search indexing and watchers are replaced by foreground search. Background shell tools, teammate processes, scheduled tasks and service-starting commands are blocked. Local-model setup can connect to an existing server and will not start one. Existing services started by another invocation are left alone. These overrides are never saved to your configuration. `--tmux` cannot be combined with `--no-daemon`.

`/clear` compacts the current session into a bounded handoff containing the user request, learned facts, changes and final answer. With a configured hosted Autohand AI provider it makes one Weka `/decisions` call to select useful evidence; Weka is a typed decision API, so the CLI assembles the handoff from that evidence. It falls back to local extraction when credentials are absent, Weka fails, or its ten-second deadline expires. Escape cancels without replacing the conversation. The original transcript stays on disk, and resume starts from the latest saved compaction checkpoint.

`/new` archives the current session and starts a new session ID with fresh conversation and accounting state. It does not wait for an inference or memory-extraction call.

## Project folders and Git

A workspace can be an ordinary folder. Starting Autohand does not initialize
Git or create `.gitignore`, including in empty folders. Existing repositories
are detected for branch information. Git is optional for chat and file work;
Git operations require Git to be installed and a repository chosen by you.
Initialize a repository only when you want version control, for example by
explicitly asking the agent to run `git init` or running it yourself.

## Bare Mode

Bare mode starts Autohand with only explicitly requested context and runtime integrations. Enable it with either:

```bash
autohand --bare
AUTOHAND_CODE_SIMPLE=1 autohand
```

When `--bare` is passed, Autohand also sets `AUTOHAND_CODE_SIMPLE=1` for the running process.

Bare mode disables automatic startup and interactive integrations:

- hooks and hook notifications
- LSP startup
- plugin sync, plugin auto-loading, and meta-tool auto-loading
- attribution, telemetry, session sync, auto-reporting, and background pings
- automatic memory/session bootstrap context
- background prompt suggestions, update checks, feature flag fetches, and model metadata prefetches
- keychain and browser OAuth authentication fallback
- automatic `AGENTS.md` and provider-instruction discovery
- all slash commands, including a bare `/` typed in the prompt

Slash-shaped absolute file paths, such as `/Users/alex/project/file.ts`, are still treated as normal prompt text. Command-shaped slash input, such as `/help`, `/model`, or `/mcp`, prints `Slash commands are disabled in bare mode.` and is not executed.

Authentication in bare mode is explicit only. Autohand reads `AUTOHAND_API_KEY` first, then `auth.apiKeyHelper` if configured. It does not read keychain credentials or start OAuth/browser login. Third-party providers continue to use their provider-specific API keys and configuration.

These explicit inputs remain available in bare mode:

| Input                         | Description                                                               |
| ----------------------------- | ------------------------------------------------------------------------- |
| `--system-prompt <value>`     | Replace the system prompt with inline text or a path-like value           |
| `--system-prompt-file <path>` | Replace the system prompt with file contents                              |
| `--append-system-prompt <value>` | Append inline text or a path-like value to the system prompt           |
| `--append-system-prompt-file <path>` | Append file contents to the system prompt                         |
| `--add-dir <path...>`         | Add explicit directories to workspace scope                               |
| `--mcp-config <path>`         | Load an explicit MCP config file                                          |
| `--settings`                  | Open settings directly from the CLI flag                                  |
| `--config <path>`             | Use an explicit Autohand config file                                      |
| `--agents <json\|path>`       | Load explicit inline agents JSON or an explicit agents directory          |
| `--plugin-dir <path>`         | Load an explicit plugin/meta-tool directory                               |

---

## Provider Settings

### `features.autohand_inference`

Autohand-hosted inference (the `autohandai` provider, Fantail/Moa) is enabled by default. Set this to `false` to hide it — for example, to keep a workspace pinned to a different provider without it appearing in `/model`.

Autohand AI Cloud also enables [orchestration](autohand-orchestration.md) by default:
Moa leads new account sessions and Fantail handles read-only research workers.
Known Free accounts retain Fantail. Set `autohandai.orchestration` to `false`, or
use `/agents orchestration off`, to restore ordinary worker behavior and disable
Moa checkpoint reviews. The default thread limit is four (lead plus three
workers); an explicit `features.multi_agent_v2.max_concurrent_threads_per_session`
overrides it. `/model` and `/agents provider` retain model selection controls.

```json
{
  "features": {
    "autohand_inference": false
  }
}
```

An environment override is also supported:

```bash
AUTOHAND_FEATURE_AUTOHAND_INFERENCE=0 autohand
```

When disabled, Autohand is hidden from setup and `/model`, Fantail/Moa are hidden from ACP and JSON-RPC model discovery, and `autohandai` provider config resolves as unavailable.

### `provider`

Active LLM provider to use.

| Value          | Description                  |
| -------------- | ---------------------------- |
| `"autohandai"` | Autohand AI Cloud or Local   |
| `"openrouter"` | OpenRouter API (default)     |
| `"anthropic"`  | Anthropic Messages API       |
| `"ollama"`     | Local Ollama instance        |
| `"llamacpp"`   | Local llama.cpp server       |
| `"openai"`     | OpenAI API directly          |
| `"mlx"`        | MLX on Apple Silicon (local) |
| `"llmgateway"` | LLM Gateway unified API      |
| `"deepseek"`   | DeepSeek API                 |
| `"zai"`        | Z.ai GLM API                 |
| `"sakana"`     | Sakana.AI Fugu API           |
| `"bedrock"`    | AWS Bedrock                  |
| `"custom:<id>"` | User-defined OpenAI-compatible provider from `customProviders` |
| `"extension:<id>"` | Provider registered by a trusted runtime extension and configured in `extensionProviders` |

### Provider model catalog

Autohand stores bundled provider model lists in `src/providers/models.json` and copies that file to `dist/providers/models.json` in packaged builds. Provider pickers, ACP/RPC model discovery, and static provider fallbacks read from this catalog instead of hardcoded TypeScript arrays. At normal startup the CLI also checks `https://code.autohand.ai/cli/models.json` for a validated Pi-compatible update when the last successful check is at least four hours old.

To add or update bundled model choices, edit the relevant provider entry in `models.json`:

```json
{
  "providers": {
    "nvidia": {
      "defaultModel": "z-ai/glm-5.1",
      "models": [
        "z-ai/glm-5.1",
        { "id": "nvidia/new-model", "displayName": "New Model" }
      ]
    }
  }
}
```

For a local override without changing the installed package, create `~/.autohand/models.json` or set `AUTOHAND_MODELS_CATALOG=/path/to/models.json`. Local override entries are merged ahead of the last valid downloaded catalog, which is merged ahead of bundled entries; all layers are deduplicated by model ID. OpenRouter and other providers with live model APIs still try live discovery first, then merge or fall back to catalog entries.

Use `autohand update --models` or `autohand upgrade --models` to force an immediate refresh. Use `autohand --offline` or `AUTOHAND_OFFLINE=1` to disable automatic startup checks. `AUTOHAND_MODELS_URL` can select another compatible endpoint for development. See [Model catalog updates](model-catalog.md) for the cache, validation, fallback, and publication contracts.

### `autohandai`

Autohand AI provider configuration. Cloud mode uses Autohand-hosted OpenAI-compatible inference at `https://inference.autohand.ai/v1` (a saved `https://api.autohand.ai/v1` is migrated automatically; private gateways are left alone). Completions stream, so the first tokens appear while the answer is still being generated. Local mode uses Apple Silicon MLX inference.

Requires `features.autohand_inference: true` or `AUTOHAND_FEATURE_AUTOHAND_INFERENCE=1`.

```json
{
  "autohandai": {
    "plan": "cloud",
    "authMode": "account",
    "baseUrl": "https://inference.autohand.ai/v1",
    "model": "moa",
    "contextWindow": 1000000,
    "reasoningEffort": "high"
  }
}
```

| Field            | Type                       | Required | Default                       | Description                                               |
| ---------------- | -------------------------- | -------- | ----------------------------- | --------------------------------------------------------- |
| `plan`           | `"cloud"` or `"local"`     | Yes      | `"cloud"`                     | Hosted Autohand AI or local MLX inference                 |
| `authMode`       | `"account"` or `"api-key"` | Cloud    | `"account"` in CLI when logged in | CLI can use account auth; SDK Cloud must use API key |
| `apiKey`         | string                     | SDK Cloud/API-key Cloud | -                   | Autohand AI API key                                       |
| `baseUrl`        | string                     | No       | `https://inference.autohand.ai/v1` | OpenAI-compatible API endpoint                       |
| `model`          | string                     | Yes      | `moa`                         | Any cataloged Autohand AI Cloud model ID (such as `moa`, `fantail`, `auto`, or other hosted models listed below) or a selected local MLX coding model |
| `contextWindow`  | number                     | No       | Catalog value for Cloud (`1000000` for Moa, `262144` for Fantail and Auto), `256000` for Local | Model context window |
| `reasoningEffort` | Model-specific string     | Autohand AI Cloud | Model catalog default | Reasoning depth for the selected model                   |
| `port`           | number                     | Local    | `8080`                        | Local MLX server port                                     |
| `localModelPath` | string                     | No       | -                             | Downloaded local coding model path                        |
| `serverCommand`  | string                     | No       | -                             | Local server start command                                |

Cloud model context and output limits come from the active `models.json` catalog. The catalog is authoritative over stale persisted `contextWindow` values, so existing Fantail configurations automatically adopt its 256k input window and 16k output ceiling without requiring users to rewrite `~/.autohand/config.json`.

Cloud configurations persisted with a retired model ID are automatically migrated to `fantail` before a request is sent. Cloud mode accepts the Autohand AI models defined in `src/providers/models.json` (availability depends on your plan tier):

| Model ID | Display Name | Context Window | Notes |
| -------- | ------------ | -------------- | ----- |
| `fantail` | Fantail | `262144` | Ultra-fast coding model with tool calls and 256k input context |
| `moa` | Moa (Thinking) | `1000000` | Default Cloud model. Pro and above; reasoning model (`medium`, `high`, `xhigh`) |
| `auto` | Auto | `262144` | Autohand router for text, coding, reasoning, tools, and screenshots |
| `gpt-5.6-luna` | GPT-5.6 Luna | `1050000` | Lite and above |
| `deepseek-v4-flash` | DeepSeek V4 Flash | `1048576` | Lite and above (`none`, `low`, `high`, `max` reasoning effort) |
| `gpt-6-sol` | GPT-6 Sol | `1050000` | Pro, Pro+, Max, Team, and Enterprise |
| `grok-4.7` | Grok 4.7 | `500000` | Pro+, Max, Team, and Enterprise |
| `qwen3.8-27b` | qwen3.8-27b | `262144` | Pro+, Max, Team, and Enterprise |
| `muse-wonder-1.0` | Muse Wonder 1.0 | `262144` | Lite and above |
| `qwen3.8-max` | Qwen 3.8 Max | `262144` | Lite and above |
| `gemini-4-argon` | Gemini 4 Argon | `1048576` | Max, Team, and Enterprise |
| `gemini-4-hydrogen` | Gemini 4 Hydrogen | `1048576` | Pro+, Max, Team, and Enterprise |
| `gemini-4-carbon` | Gemini 4 Carbon | `1048576` | Pro+, Max, Team, and Enterprise |
| `gemini-4-neon` | Gemini 4 Neon | `1048576` | Pro+, Max, Team, and Enterprise |

### `openrouter`

OpenRouter provider configuration.

```json
{
  "openrouter": {
    "apiKey": "sk-or-v1-xxx",
    "baseUrl": "https://openrouter.ai/api/v1",
    "model": "your-modelcard-id-here",
    "contextWindow": 262144
  }
}
```

| Field           | Type   | Required | Default                        | Description                                                                 |
| --------------- | ------ | -------- | ------------------------------ | --------------------------------------------------------------------------- |
| `apiKey`        | string | Yes      | -                              | Your OpenRouter API key                                                     |
| `baseUrl`       | string | No       | `https://openrouter.ai/api/v1` | API endpoint                                                                |
| `model`         | string | Yes      | -                              | Model identifier (e.g., `your-modelcard-id-here`)                           |
| `contextWindow` | number | No       | Auto                           | Exact model context window. Autohand fills this from OpenRouter when known. |

### `anthropic`

Native Anthropic Messages API configuration. Autohand sends system prompts, tool definitions, tool uses, and tool results using Anthropic's native request format.

```json
{
  "anthropic": {
    "apiKey": "sk-ant-xxx",
    "baseUrl": "https://api.anthropic.com",
    "model": "claude-sonnet-5",
    "contextWindow": 1000000
  }
}
```

| Field           | Type   | Required | Default                     | Description                                      |
| --------------- | ------ | -------- | --------------------------- | ------------------------------------------------ |
| `apiKey`        | string | Yes      | -                           | Your Anthropic Console API key                   |
| `baseUrl`       | string | No       | `https://api.anthropic.com` | Anthropic API origin; `/v1/messages` is appended |
| `model`         | string | Yes      | `claude-sonnet-5`           | Native Anthropic model identifier                |
| `contextWindow` | number | No       | Catalog value               | Model context window used by Autohand accounting |
| `reasoningEffort` | string | No     | Provider default            | Native output effort (`low` through `xhigh`)      |

### `zai`

Z.ai provider configuration.

```json
{
  "zai": {
    "apiKey": "your-zai-api-key",
    "baseUrl": "https://api.z.ai/api/paas/v4",
    "model": "glm-5.2",
    "contextWindow": 1000000
  }
}
```

| Field           | Type   | Required | Default                        | Description                                                                      |
| --------------- | ------ | -------- | ------------------------------ | -------------------------------------------------------------------------------- |
| `apiKey`        | string | Yes      | -                              | Your Z.ai API key                                                                |
| `baseUrl`       | string | No       | `https://api.z.ai/api/paas/v4` | API endpoint                                                                     |
| `model`         | string | Yes      | `glm-5.2`                     | Model identifier, for example `glm-5.2`, `glm-5.1`, or `glm-4.5`                 |
| `contextWindow` | number | No       | Auto                           | Exact model context window. Autohand infers 1M for GLM-5.2 and 200K for GLM-5.1. |

### `sakana`

Sakana.AI provider configuration. The API is OpenAI-compatible and uses `https://api.sakana.ai/v1` as its base URL.

```json
{
  "sakana": {
    "apiKey": "your-sakana-api-key",
    "baseUrl": "https://api.sakana.ai/v1",
    "model": "fugu",
    "contextWindow": 1000000
  }
}
```

| Field           | Type   | Required | Default                       | Description                                                       |
| --------------- | ------ | -------- | ----------------------------- | ----------------------------------------------------------------- |
| `apiKey`        | string | Yes      | -                             | Your Sakana API key                                               |
| `baseUrl`       | string | No       | `https://api.sakana.ai/v1`    | API endpoint                                                      |
| `model`         | string | Yes      | `fugu`                        | Model identifier, for example `fugu` or `fugu-ultra`              |
| `contextWindow` | number | No       | Auto                          | Exact model context window. Autohand infers 1M for Fugu models.   |

### `customProviders`

Autohand sign-in is required with every provider. Autohand rate limits and account quotas apply only to hosted Autohand AI inference. Third-party, custom, and local providers do not consume that allowance or inherit those limits. Your provider can still enforce its own limits; explicitly configured run budgets also remain in effect.

Custom providers let users bring an OpenAI-compatible endpoint without a code change or a new bundled provider. Add the provider under `customProviders`, then select it with `provider: "custom:<id>"`. The same flow is available from `/model` with **New provider...**. During setup, Autohand verifies the base URL, authentication, and selected model through the OpenAI-compatible `/models` endpoint before saving the provider.

```json
{
  "provider": "custom:acme",
  "customProviders": {
    "acme": {
      "id": "acme",
      "displayName": "Acme AI",
      "apiFormat": "openai-compatible",
      "baseUrl": "https://api.acme.example/v1",
      "apiKey": "acme-api-key",
      "apiKeyRequired": true,
      "model": "acme-code-1",
      "contextWindow": 256000,
      "reasoningEffort": "high",
      "models": [
        {
          "id": "acme-code-1",
          "label": "Acme Code 1",
          "contextWindow": 256000,
          "reasoningEffort": "high"
        }
      ]
    }
  }
}
```

For local OpenAI-compatible servers that do not require auth, set `apiKeyRequired` to `false` and omit `apiKey`.

| Field             | Type    | Required | Default | Description |
| ----------------- | ------- | -------- | ------- | ----------- |
| `id`              | string  | Yes      | -       | Stable provider id. It must match the object key and is selected as `custom:<id>`. |
| `displayName`     | string  | Yes      | -       | Name shown in `/model` and provider settings. |
| `apiFormat`       | string  | Yes      | -       | Must be `openai-compatible`. |
| `baseUrl`         | string  | Yes      | -       | Endpoint root such as `https://api.example.com/v1`. Autohand verifies `/models` and calls `/chat/completions`. |
| `apiKey`          | string  | Conditional | -    | Bearer token for hosted endpoints. Required when `apiKeyRequired` is true. |
| `apiKeyRequired`  | boolean | No       | `true`  | Set false for local or already-authenticated gateways. |
| `model`           | string  | Yes      | -       | Active model id. |
| `contextWindow`   | number  | No       | Auto    | Exact context window for token budgeting, status, telemetry, and sync metadata. |
| `reasoningEffort` | string  | No       | -       | Optional `none`, `low`, `medium`, `high`, or `xhigh`. Sent as `reasoning_effort` for custom OpenAI-compatible requests. |
| `models`          | array   | No       | -       | Optional model picker entries with per-model context and reasoning metadata. |

### `extensionProviders`

Trusted runtime extensions can register providers in the `extension:` namespace. Install and review the owning extension with `--trust`, select its exact provider id, and place provider-owned configuration under the same key:

```json
{
  "provider": "extension:company-release",
  "extensionProviders": {
    "extension:company-release": {
      "model": "release-model",
      "apiKey": "company-api-key",
      "baseUrl": "https://models.example.com"
    }
  }
}
```

`model` is required. Other fields are defined by the extension provider. Keep credentials in user config or environment variables rather than the extension package. Removing or disabling the extension makes its provider unavailable; it does not delete saved provider configuration.

### `ollama`

Ollama provider configuration.

```json
{
  "ollama": {
    "baseUrl": "http://localhost:11434",
    "port": 11434,
    "model": "llama3.2"
  }
}
```

| Field     | Type   | Required | Default                  | Description                                |
| --------- | ------ | -------- | ------------------------ | ------------------------------------------ |
| `baseUrl` | string | No       | `http://localhost:11434` | Ollama server URL                          |
| `port`    | number | No       | `11434`                  | Server port (alternative to baseUrl)       |
| `model`   | string | Yes      | -                        | Model name (e.g., `llama3.2`, `codellama`) |

### `llamacpp`

llama.cpp server configuration.

```json
{
  "llamacpp": {
    "baseUrl": "http://localhost:8080",
    "port": 8080,
    "model": "default"
  }
}
```

| Field     | Type   | Required | Default                 | Description          |
| --------- | ------ | -------- | ----------------------- | -------------------- |
| `baseUrl` | string | No       | `http://localhost:8080` | llama.cpp server URL |
| `port`    | number | No       | `8080`                  | Server port          |
| `model`   | string | Yes      | -                       | Model identifier     |

### `openai`

OpenAI API configuration.

```json
{
  "openai": {
    "authMode": "api-key",
    "apiKey": "sk-xxx",
    "baseUrl": "https://api.openai.com/v1",
    "model": "gpt-5.4"
  }
}
```

OpenAI can also use your ChatGPT subscription via Autohand's built-in OpenAI sign-in flow:

```json
{
  "openai": {
    "authMode": "chatgpt",
    "baseUrl": "https://api.openai.com/v1",
    "contextWindow": 1050000,
    "model": "gpt-5.4",
    "chatgptAuth": {
      "accessToken": "...",
      "refreshToken": "...",
      "accountId": "..."
    }
  }
}
```

| Field           | Type   | Required               | Default                     | Description                                                               |
| --------------- | ------ | ---------------------- | --------------------------- | ------------------------------------------------------------------------- |
| `authMode`      | string | No                     | `api-key`                   | Authentication mode: `api-key` or `chatgpt`                               |
| `apiKey`        | string | Yes for `api-key` mode | -                           | OpenAI API key                                                            |
| `baseUrl`       | string | No                     | `https://api.openai.com/v1` | API endpoint                                                              |
| `model`         | string | Yes                    | -                           | Model name (e.g., `gpt-5.4`, `gpt-5.4-mini`)                              |
| `contextWindow` | number | No                     | Auto                        | Exact model context window. Set this to override stale local assumptions. |
| `chatgptAuth`   | object | Yes for `chatgpt` mode | -                           | Stored ChatGPT/Codex auth tokens and account id                           |

When using direct API-key authentication with a `gpt-5.6*` model, Chat Completions does not permit non-`none` `reasoning_effort` alongside function tools. Autohand automatically sends `reasoning_effort: "none"` for those tool turns.

### `mlx`

MLX provider for Apple Silicon Macs (local inference).

```json
{
  "mlx": {
    "baseUrl": "http://localhost:8080",
    "port": 8080,
    "model": "mlx-community/Llama-3.2-3B-Instruct-4bit"
  }
}
```

| Field     | Type   | Required | Default                 | Description          |
| --------- | ------ | -------- | ----------------------- | -------------------- |
| `baseUrl` | string | No       | `http://localhost:8080` | MLX server URL       |
| `port`    | number | No       | `8080`                  | Server port          |
| `model`   | string | Yes      | -                       | MLX model identifier |

### `llmgateway`

LLM Gateway unified API configuration. Provides access to multiple LLM providers through a single API.

```json
{
  "llmgateway": {
    "apiKey": "your-llmgateway-api-key",
    "baseUrl": "https://api.llmgateway.io/v1",
    "model": "gpt-4o"
  }
}
```

| Field     | Type   | Required | Default                        | Description                                               |
| --------- | ------ | -------- | ------------------------------ | --------------------------------------------------------- |
| `apiKey`  | string | Yes      | -                              | LLM Gateway API key                                       |
| `baseUrl` | string | No       | `https://api.llmgateway.io/v1` | API endpoint                                              |
| `model`   | string | Yes      | -                              | Model name (e.g., `gpt-4o`, `claude-3-5-sonnet-20241022`) |

**Getting an API Key:**
Visit [llmgateway.io/dashboard](https://llmgateway.io/dashboard) to create an account and get your API key.

**Supported Models:**
LLM Gateway supports models from multiple providers including:

- OpenAI: `gpt-4o`, `gpt-4o-mini`, `gpt-4-turbo`
`claude-3-5-haiku-20241022`
- Google: `gemini-1.5-pro`, `gemini-1.5-flash`

### `deepseek`

DeepSeek provider configuration. The API is OpenAI-compatible and uses `https://api.deepseek.com` as its base URL.

```json
{
  "deepseek": {
    "apiKey": "your-deepseek-api-key",
    "baseUrl": "https://api.deepseek.com",
    "model": "deepseek-v4-flash"
  }
}
```

| Field     | Type   | Required | Default                    | Description                                                    |
| --------- | ------ | -------- | -------------------------- | -------------------------------------------------------------- |
| `apiKey`  | string | Yes      | -                          | DeepSeek API key                                               |
| `baseUrl` | string | No       | `https://api.deepseek.com` | API endpoint                                                   |
| `model`   | string | Yes      | -                          | Model name, for example `deepseek-v4-flash` or `deepseek-v4-pro` |

### `bedrock`

AWS Bedrock provider configuration. `converse` is the default mode and uses the AWS SDK credential chain. OpenAI-compatible modes use Bedrock API keys and Bedrock OpenAI-compatible endpoints.

```json
{
  "bedrock": {
    "apiMode": "converse",
    "authMode": "aws-credentials",
    "profile": "enterprise-prod",
    "region": "us-east-1",
    "model": "anthropic.claude-3-5-sonnet-20241022-v2:0"
  }
}
```

```yaml
provider: bedrock
bedrock:
  apiMode: openai-chat
  authMode: bedrock-api-key
  apiKey: bedrock-api-key
  region: us-east-1
  model: openai.gpt-oss-120b-1:0
```

```toml
provider = "bedrock"

[bedrock]
apiMode = "openai-responses"
authMode = "bedrock-api-key"
apiKey = "bedrock-api-key"
region = "us-west-2"
endpoint = "https://vpce-abc123.bedrock-runtime.us-west-2.vpce.amazonaws.com/openai/v1"
model = "arn:aws:bedrock:us-west-2:123456789012:inference-profile/us.anthropic.claude-3-5-sonnet-20241022-v2:0"
```

| Field      | Type   | Required | Default | Description |
| ---------- | ------ | -------- | ------- | ----------- |
| `model`    | string | Yes      | -       | Bedrock model ID, inference profile ID, or ARN |
| `region`   | string | Yes      | `AWS_REGION`, then `AWS_DEFAULT_REGION`, then `us-east-1` in setup | AWS region |
| `apiMode`  | string | No       | `converse` | `converse`, `openai-chat`, or `openai-responses` |
| `authMode` | string | No       | `aws-credentials` for `converse`, `bedrock-api-key` for OpenAI-compatible modes | Authentication mode |
| `profile`  | string | No       | -       | Optional AWS profile for credential-chain auth |
| `endpoint` | string | No       | Derived from mode and region | Custom/private Bedrock endpoint |
| `apiKey`   | string | Yes for OpenAI-compatible modes | - | Bedrock API key. Do not use OpenAI API keys. |

Run `aws configure sso` or set `AWS_PROFILE=enterprise-prod autohand` for profile-based AWS auth. IAM role, container, and instance metadata credentials are supported by the AWS SDK. Enable model access in the AWS console before using a model.

---

## Workspace Settings

```json
{
  "workspace": {
    "defaultRoot": "/path/to/projects",
    "allowDangerousOps": false
  }
}
```

| Field               | Type    | Default           | Description                                       |
| ------------------- | ------- | ----------------- | ------------------------------------------------- |
| `defaultRoot`       | string  | Current directory | Default workspace when none specified             |
| `allowDangerousOps` | boolean | `false`           | Allow destructive operations without confirmation |

### Workspace Safety

Autohand automatically blocks operation in dangerous directories to prevent accidental damage:

- **Filesystem roots** (`/`, `C:\`, `D:\`, etc.)
- **Home directories** (`~`, `/Users/<user>`, `/home/<user>`, `C:\Users\<user>`)
- **System directories** (`/etc`, `/var`, `/System`, `C:\Windows`, etc.)
- **WSL Windows mounts** (`/mnt/c`, `/mnt/c/Users/<user>`)

This check cannot be bypassed. If you try to run autohand in a dangerous directory, you'll see an error and must specify a safe project directory.

```bash
# This will be blocked
cd ~ && autohand
# Error: Unsafe Workspace Directory

# This works
cd ~/projects/my-app && autohand
```

See [Workspace Safety](./workspace-safety.md) for full details.

---

## UI Settings

```json
{
  "ui": {
    "theme": "aurora",
    "customThemes": {
      "company": {
        "colors": {
          "accent": "#7c3aed",
          "success": "#22c55e"
        }
      }
    },
    "autoConfirm": false,
    "readFileCharLimit": 300,
    "silentToolOutput": false,
    "taskListPosition": "above-composer",
    "activityVerbs": ["Compiling", "Parsing", "Reviewing"],
    "activityVerbsEnabled": true,
    "activitySymbol": "✳",
    "statusLine": {
      "showProviderModel": true,
      "showContext": true,
      "showCommandHint": true,
      "showPullRequest": true,
      "showSessionLines": false,
      "showQueue": true,
      "showActiveStatus": true,
      "showActiveMetrics": true,
      "showCancelHint": true
    },
    "showCompletionNotification": true,
    "showThinking": false,
    "terminalBell": true,
    "checkForUpdates": true,
    "updateCheckInterval": 24
  }
}
```

| Field                        | Type   | Default | Description                                                                                    |
| ---------------------------- | ------ | ------- | ---------------------------------------------------------------------------------------------- |
| `theme`                      | string | `"aurora"` | Color theme for terminal output. Built-ins include `aurora`, `dark`, `light`, `dracula`, `sandy`, `tui`, `tuatara`, `github-dark`, `cappadocia`, `rio`, `australia`, and `autohand`. Legacy `turkey` and `brazil` values still load as aliases. |
| `customThemes`               | object | `{}`    | Inline custom theme definitions keyed by theme name. Set `theme` to the same key to use one.   |
| `autoConfirm`                | boolean | `false` | Skip confirmation prompts for safe operations                                                  |
| `readFileCharLimit`          | number | `300`   | Max characters to display from read/find tool output (full content is still sent to the model) |
| `silentToolOutput`           | boolean | `false` | Hide tool output blocks in the terminal while still preserving tool results for the model/session |
| `toolOutput`                 | `"compact"` or `"full"` | `"compact"` | How tool results appear in the interactive transcript. `compact` shows the first 3 lines of a result (the last 5 of a failure) followed by `+ N lines (ctrl+o to expand)`; press Ctrl+O or click above the composer to open the latest result, and again to close it. Diffs also use a preview. Expanded results stay within a portion of the terminal; use Page Up/Page Down to read the remaining rows while keeping the composer available. `full` prints results as before. The model, hooks, RPC and ACP clients always receive the complete output, and `--prompt` runs always print it |
| `taskListPosition`           | `"up"` or `"above-composer"` | `"above-composer"` | Place the live task list above the status line or directly above the composer |
| `activityVerbs`              | string or string[] | built-in pool | Custom activity verb or verb pool for the working indicator, rendered as `Verb...` |
| `activityVerbsEnabled`       | boolean | `true`  | Show rotating activity verbs like `Compiling...` while the agent is working |
| `activitySymbol`             | string | `"✳"`   | Symbol shown before the activity verb in activity indicator output |
| `showTips`                   | boolean | `true`  | Rotate built-in capability tips below the working status or completion summary and above the composer |
| `repositoryReadiness`        | boolean | `true`  | Review repository readiness in the background; show one reminder per repository after a successful interactive turn. Set false to disable background reviews |
| `enterWhileWorking`          | string  | `select` | While a turn runs, Enter queues a draft; select a queued message with the arrow keys, press Enter to edit it, then Enter to steer or Shift+Enter to save it in the queue. `steer` and `queue` retain the earlier direct steering shortcuts for configured sessions |
| `defaultInteractionMode`    | `"default"`, `"plan"`, `"automode"` or `"yolo"` | `"automode"` (full screen), `"default"` (classic) | Mode an interactive terminal session starts in. Full-screen sessions start in Auto mode, which runs without approval prompts. Set `"default"` to ask before risky actions, or select another startup mode explicitly. `--plan`, `--yolo`, `--restricted`, `--dry-run`, `--unrestricted`, `--yes` and a `restricted` or `external` `permissions.mode` take precedence, and command, RPC and ACP runs are never switched to auto mode |
| `statusLine.showProviderModel` | boolean | `true`  | Show the active provider and model in the composer status line |
| `statusLine.showContext`       | boolean | `true`  | Show the context percentage in the composer status line |
| `statusLine.showCommandHint`   | boolean | `true`  | Show command, mention, skill, and terminal-entry hints in the composer status line |
| `statusLine.showPullRequest`   | boolean | `true`  | Show the associated pull request number, or `PR #123` when no PR is associated |
| `statusLine.showSessionLines`  | boolean | `false` | Show lines added and removed during the current session |
| `statusLine.showQueue`         | boolean | `true`  | Show queued request counts in the status line |
| `statusLine.showActiveStatus`  | boolean | `true`  | Show active turn status text while the agent is working |
| `statusLine.showActiveMetrics` | boolean | `true`  | Show elapsed time and token metrics while the agent is working |
| `statusLine.showCancelHint`    | boolean | `true`  | Show the Esc cancel hint while the agent is working |
| `completionReportEnabled`    | boolean | `true`  | Ask the model to include a concise completion report after completed action turns |
| `showCompletionNotification` | boolean | `true`  | Show system notification when task completes                                                   |
| `showThinking`               | boolean | `false` | Display LLM's reasoning/thought process                                                        |
| `renderMarkdown`             | boolean | `true`  | Render assistant markdown with readable wrapping, aligned lists and tables, code rails, and clickable links and image labels in compatible terminals. Ink replies use up to 100 columns and reflow on resize. Image contents are not downloaded or displayed inline. Set `false` to show the markdown as written. Toggle it in `/settings` under UI & Display, or run `/settings render_markdown off` |
| `mouseComposerCursor`        | boolean | on; in the classic layout, off in iTerm2 | Terminal mouse reporting: click-to-position editing in the composer and, in full screen, wheel scrolling, selection and click-to-expand in the transcript |
| `resumeDirectory`            | string  | `"ask"`           | Directory a session opened from `/agents` runs in when it was saved in a different one: `"ask"` each time, `"session"` (the session's own directory) or `"current"` (stay where you are). The "Always …" choices in the `/agents` working-directory step write this key |
| `keybindingProfile`          | string | `"autohand"` | Shortcut profile for the composer: `autohand`, `claude-code`, `codex`, `cursor`, `antigravity`, `devin` or `factory`. See [Keyboard Shortcut Profiles](#keyboard-shortcut-profiles) |
| `terminalBell`               | boolean | `false`  | Ring terminal bell when task completes (shows badge on terminal tab/dock)                      |
| `checkForUpdates`            | boolean | `true`  | Check for CLI updates on startup                                                               |
| `updateCheckInterval`        | number | `24`    | Hours between update checks (uses cached result within interval)                               |
| `promptForUpdates`           | boolean | `true`  | Offer to install a newer version when an interactive session starts (Update now, Skip, Skip this version). `false` keeps the check and the status-line hint but never asks |

### Status bar layout

Run `/statusbar` to choose a classic or two-line layout and toggle individual sections. Use the arrow keys to navigate, Space to toggle a section, and Enter on Done to return. Changes are saved when you leave the main menu.

```json
{
  "ui": {
    "statusBar": {
      "layout": "two-line",
      "sections": [
        { "id": "project", "line": 1 },
        { "id": "git", "line": 1 },
        { "id": "model", "line": 1 },
        { "id": "tasks", "line": 2 },
        { "id": "agents", "line": 2 },
        { "id": "mcp", "line": 2 },
        { "id": "hints", "line": 2 }
      ]
    }
  }
}
```

Sections without current data stay hidden. Working status, cancellation hints, and queue information remain controlled by `ui.statusLine`. Existing configurations keep their current display until `ui.statusBar` is configured; `/statusline` remains available.

### Aurora theme

Aurora is the default theme for new configurations and when no theme is selected. It combines charcoal surfaces, cool off-white text, soft periwinkle accents, and restrained mint, rose, and amber status colours. Existing saved theme selections are preserved.

![Aurora in the built CLI, showing a sample response, coloured diff, and charcoal composer.](./images/aurora-theme.png)

Select `aurora` from `/theme`, or set `"ui": { "theme": "aurora" }` in your config. Switching takes effect immediately and persists across sessions.

| Role | Colour |
| --- | --- |
| Focus and headings | `#9b9ef5` periwinkle |
| Main text | `#e4e5ec` cool pearl |
| Secondary text and comments | `#a4a6b2` slate |
| Input background | `#222326` charcoal |
| Success and additions | `#86cfa3` mint |
| Errors and removals | `#ed9a9a` rose |
| Warnings and numbers | `#e2be80` amber |

Use a dark terminal background; `#111216` is the reference background. Autohand styles its input and tool surfaces while leaving the terminal background setting to you. Text, syntax, and status colours are tested for at least 4.5:1 contrast on the reference background and theme surfaces; input text exceeds 7:1. Truecolor preserves the palette, with fallback conversion for 256-colour and 16-colour terminals. Status labels and diff markers also work without colour.

### Tuatara theme

Select `tuatara` from `/theme`, or set `"ui": { "theme": "tuatara" }` in your config. The selection takes effect immediately and persists across sessions.

Tuatara uses lichen green for focus, warm stone for text, mist blue for functions and links, amber for warnings and numbers, and clay red for errors and removed lines. Its restrained palette draws on the [olive, brown, and orange-red colouring of New Zealand's tuatara](https://www.doc.govt.nz/nature/native-animals/reptiles-and-frogs/tuatara/).

![Tuatara in the built CLI, showing a sample response, coloured diff, and dark olive composer.](./images/tuatara-theme.png)

| Role | Colour |
| --- | --- |
| Focus and headings | `#b7c98a` lichen |
| Main text | `#dfdfcf` warm stone |
| Secondary text and comments | `#9da992` sage grey |
| Input background | `#303c2d` dark olive |
| Success and additions | `#9cba91` fern |
| Errors and removals | `#e69a83` clay |
| Warnings and numbers | `#d9bd7b` amber |

Use a dark terminal background; `#171c17` is the reference background. Autohand styles its own input and tool surfaces but leaves the terminal's background setting to you. Tests check at least 4.5:1 contrast for text, syntax, and status colours against the reference background and these surfaces, and at least 7:1 for input text. These use the [W3C contrast calculation](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html); terminal palettes, transparency, and font rendering can affect the displayed result. Truecolor preserves the full palette; 256-colour and 16-colour terminals use the existing fallback conversion. Status labels and diff `+`/`-` markers remain readable when colour output is disabled.

### Autohand theme

The `autohand` theme follows the Autohand brand: black and white, with the accent in ink. Select it from `/theme` or `/settings`, set `"ui": { "theme": "autohand" }` in your config, or try it for one run with `--set ui.theme=autohand`. It is not the default.

| Role | Colour |
| --- | --- |
| Main text, focus, headings, links and the startup logo | `#F4F7F5` ink |
| Secondary text, tool output and code | `#C9CBCA` |
| Hints, comments and link URLs | `#8E908F` |
| Borders, rules and the composer border | `#2A2E36` hairline |
| Composer and tool surfaces | `#171A1F` |
| Selected rows | `#08090A` on `#F4F7F5` (inverse) |
| Errors and removed lines | `#E05D5D` red |
| Success and added lines | `#46A758` green |
| Warnings and waiting | `#E2A336` amber |

Red, green and amber appear only on status and diff colours; nothing else is coloured. Use a dark terminal background; `#08090A` is the reference. Each status colour has at least 4.5:1 contrast on the reference background and on `#171A1F`. Truecolor terminals show the exact palette. In 256-colour terminals the neutrals map to the grey ramp, so surfaces stay grey rather than picking up a blue tint; 16-colour terminals use black, white and the basic red, green and yellow.

### Custom themes

Custom themes can override any semantic color token. Missing tokens are inherited from the dark theme:

```json
{
  "ui": {
    "theme": "company",
    "customThemes": {
      "company": {
        "vars": {
          "brand": "#7c3aed",
          "brandSoft": "#a78bfa"
        },
        "colors": {
          "accent": "brand",
          "borderAccent": "brandSoft",
          "mdHeading": "brand"
        }
      }
    }
  }
}
```

Note: `readFileCharLimit` and `silentToolOutput` only affect terminal display. Full content is still sent to the model and stored in tool messages. When tool output is visible in the interactive Ink UI, non-ignored file changes inside the active workspace are captured around every LLM tool batch and rendered as Added, Edited, or Deleted diffs, including changes made by shell, meta, and MCP tools.

You can toggle silent tool output without editing the file:

```bash
autohand config set silent_tool_output true
autohand config set silent_tool_output false
```

### Task List Position

Choose **UI & Display → Task list position** in `/settings`. `up` places live tasks above the working status line; `above-composer` keeps them directly above the composer and is the default.

Set it directly during an interactive session:

```text
/settings task_list position up
/settings task_list position above-composer
```

`above composer` is also accepted. Omit the value to open the position picker directly. The preference is saved and takes effect when the composer returns, without restarting.

You can also set the position from the command line:

```bash
autohand config set task_list position up
autohand config set task_list position above-composer
```

You can toggle rotating activity verbs without editing the file:

```bash
autohand config set verbs activity true
autohand config set verbs activity false
```

Customize the verbs in the config file when you want a fixed status label or a small project-specific rotation:

```json
{
  "ui": {
    "activityVerbs": "Compiling"
  }
}
```

```json
{
  "ui": {
    "activityVerbs": ["Indexing", "Reviewing", "Testing"],
    "activitySymbol": ">"
  }
}
```

`activityVerbs` accepts either a single string or a non-empty string array. When `activityVerbsEnabled` is `false`, Autohand falls back to `Working...` instead of rotating through custom or built-in verbs. A tip rotates every 30 seconds on its own left-aligned row above the composer, below the working status or the `Completed in …` summary. Tips remain visible across turns, and starting or finishing work does not reset their rotation. Tips include practical prompts for debugging, tests, codebase exploration and git worktrees, along with reviews, browser checks, recurring tasks, slash commands, the `/ @ $ ! : ?` composer triggers, keyboard shortcuts and your installed skills. Tips use the full composer width; only tips that fit are selected. Set `showTips` to `false`, or toggle Capability tips in `/settings`, to turn them off.

You can toggle completion reports, including the structured `SITREP` prompt, without editing the file:

```bash
autohand config set sitrep true
autohand config set sitrep false
```

### Terminal Bell

Completed turns restore the plain session title and default tab colour. Turn on `ui.terminalBell` to ring the terminal bell (`\x07`) after a task finishes. The terminal controls any badge or sound.

- **Badge on terminal tab** - Shows a visual indicator that work is done
- **Dock icon bounce** - Gets your attention when terminal is in background (macOS)
- **Sound** - If terminal sounds are enabled in your terminal settings

Terminal-specific settings:

- **macOS Terminal**: Preferences > Profiles > Advanced > Bell (Visual/Audible)
- **iTerm2**: Preferences > Profiles > Terminal > Notifications
- **VS Code Terminal**: Settings > Terminal > Integrated: Enable Bell

To disable:

```json
{
  "ui": {
    "terminalBell": false
  }
}
```

### Ink Renderer

Autohand uses the Ink 7 + React 19 renderer by default for interactive terminals. The legacy `ui.useInkRenderer` config field is ignored so old config files cannot force the plain terminal composer. Ink provides:

- **Flicker-free output**: All UI updates are batched through React reconciliation
- **Working queue feature**: Type instructions while the agent works
- **Better input handling**: No conflicts between readline handlers
- **Composable UI**: Foundation for future advanced UI features

Emergency fallback for terminal compatibility:

```bash
AUTOHAND_LEGACY_UI=1 autohand
```

### Full-screen Mode

Full-screen mode is **stable and enabled by default** in interactive terminals (config path `features.fullScreenMode`, default `true`). To opt out, set the following configuration, run `/experiments disable full_screen_mode` inside the CLI, or run `autohand experiments disable full_screen_mode` from your shell, then restart Autohand. Explicit `false` settings are preserved. To restore full-screen mode, set it to `true` or use the corresponding `enable` command and restart. The existing feature-switch commands support stable features as well as experiments.

```json
{
  "features": {
    "fullScreenMode": false
  }
}
```

The full-screen layout shows Autohand Code, its runtime version, and the working directory at the top, with loading activity directly beneath the directory. While a phone is paired and connected, the row under the directory reads “✓ Mobile connected · /devices to view or unpair”; `/devices` shows the pairing and `/devices unpair` ends it. The footer ends with your configured status items and the optional `? shortcuts` hint. Search and history activity appear above the composer. A scrollable transcript fills the space above the composer. Page Up/Page Down browse the transcript; Ctrl+Home jumps to the first message. Ctrl+End returns to the latest output and resumes automatic following. While browsing, a line above the composer shows “Back to bottom” and marks new activity without moving your reading position. Escape returns to the bottom after closing any open menu or shortcut help; at the bottom, Escape keeps its normal interruption behavior. Ctrl+F opens transcript search and finds matches as you type, including phrases split across wrapped rows. Search stays active while the agent works and refreshes when new output arrives. Enter finds the next match, Shift+Enter finds the previous match with wraparound, and Escape closes search without changing your draft or cancelling work. Ctrl+O retains the existing tool-detail toggle. Opening `/usage` or another modal preserves the parent screen, transcript position, and draft when you return. Long multiline drafts display a bounded window around the cursor.

Full-screen mode requires interactive TTY input and output and is skipped for `TERM=dumb`. Noninteractive, piped, RPC and ACP output retains its existing format. Mouse behavior follows `ui.mouseComposerCursor`. Full screen has no terminal scrollback of its own, so mouse reporting is on by default in every terminal there, iTerm2 included, and stays on for as long as the full-screen view is open, also while a turn is running. Without it the terminal sends the wheel as arrow keys, which step through the prompt history instead of the conversation. When enabled, clicking positions the composer caret, the wheel scrolls the transcript, and dragging across transcript text highlights it and copies it to the clipboard on release (OSC 52, plus `pbcopy` in local macOS sessions). A plain click in the transcript only acts on a result that has details; anywhere else it does nothing. Such a result carries a hint row: “Click or Ctrl+O to expand” on the latest one, “Click to expand” on earlier ones, and “Click or Ctrl+O to collapse” once open. Details open in the place of their result, and closing them returns the transcript to where it was. Ctrl+O closes the result that is open before it opens the latest one. Set it to `false` to leave mouse selection to the terminal; terminal selection modifiers and hyperlinks remain terminal-dependent. The `?` shortcut opens grouped keyboard help above the composer. Full-screen suggestion menus also open above the input, keeping the composer and status bar anchored. Shell scrollback returns when Autohand exits; conversation history remains in saved Autohand sessions. There is no change to model context, token accounting, permissions, or session storage.

See the [specification](full-screen-mode/spec.md), [design](full-screen-mode/design.md), and [implementation checklist](full-screen-mode/implementation.md).

### Repository Readiness Suggestions

`ui.repositoryReadiness` defaults to `true`. The background review shows one short reminder after a successful interactive turn, **once per repository**, shared across sessions and worktrees on this machine. New or reworded findings do not repeat the reminder. Its shown or dismissed state is saved under `~/.autohand/repository-readiness/` (or your configured Autohand home); existing caches with previously shown findings also suppress it.

Use `/readiness` whenever you want to see the latest report, `/readiness apply 1` to queue a selected review, or `/readiness dismiss` to hide the automatic reminder for that repository. The reminder appears as one transcript entry and scrolls into history as you continue working. Dismissal keeps the report available for manual review. Set `"ui": { "repositoryReadiness": false }` and restart to disable background readiness reviews entirely. Reviews and reminders do not run in offline, bare, ephemeral, command, RPC, or ACP sessions.

### Mouse Composer Cursor

`mouseComposerCursor` is on by default. The one exception is iTerm2 in the classic (non-full-screen) layout, where terminal mouse reporting makes the viewport jump when it is switched around scroll-wheel events; in full screen it is on in iTerm2 too. The option is left unset in `config.json` so this default applies; to force it on everywhere, run:

```bash
autohand config set ui.mouseComposerCursor true
```

This lets you place the blinking composer cursor by clicking text, including wrapped lines and Unicode text. To turn it off everywhere, run:

```bash
autohand config set ui.mouseComposerCursor false
```

Terminal mouse reporting can change native selection and scroll-wheel behavior. With it turned off in full screen, the terminal sends the wheel as arrow keys and scrolling walks the prompt history. During active work, click a live command to expand or compact its output; clicks in the composer continue to position its cursor. Mouse reporting is always restored when Autohand exits. Terminal-specific modifier keys, commonly Shift, may bypass mouse reporting for native selection.

### Keyboard Shortcut Profiles

If you already use another coding agent, the composer can follow its shortcuts.
Pick a profile during setup (offered when Autohand detects the agent on your
machine), in `/settings` → UI → Keyboard shortcuts, or directly:

```sh
autohand config set ui.keybindingProfile codex
```

Every profile keeps Autohand's fixed keys: Enter submits (while a turn runs it queues drafts; select a queued message and submit it to steer, see `ui.enterWhileWorking`), Ctrl+S or Ctrl+Enter steers queued input, and Esc interrupts.
Shift+Tab cycles interaction modes, Ctrl+C clears the input and exits on a
second press, `?` on an empty composer shows the shortcuts panel, and Ctrl+O,
Ctrl+T and Ctrl+G expand command output and toggle the team and goals panels.
Profiles add what the other agent binds on top:

| Profile       | Newline                              | Exit                | History                 |
| ------------- | ------------------------------------ | ------------------- | ----------------------- |
| `autohand`    | Shift+Enter, Alt+Enter               | Ctrl+C twice        | `/whatityped`           |
| `claude-code` | Shift+Enter, Alt+Enter, Ctrl+J       | Ctrl+D              | Ctrl+R                  |
| `codex`       | Shift+Enter, Alt+Enter, Ctrl+J       | Ctrl+D              | Ctrl+R                  |
| `cursor`      | Shift+Enter, Alt+Enter, Ctrl+J       | Ctrl+D              | `/whatityped`           |
| `antigravity` | Shift+Enter, Alt+Enter, Ctrl+J       | Ctrl+D              | `/whatityped`           |
| `devin`       | Shift+Enter, Alt+Enter, Ctrl+J       | Ctrl+D              | Ctrl+R                  |
| `factory`     | Shift+Enter, Alt+Enter               | Ctrl+C twice        | `/whatityped`           |

Ctrl+D exits only when the composer is empty. Ctrl+R opens the same history
view as `/whatityped`. The `?` panel always lists the chords of the active
profile, so it is the quickest way to check what is bound.

Two agents let you remap their own shortcuts in a file, and Autohand honours
those remaps for the actions it shares. With `claude-code`, bindings in
`~/.claude/keybindings.json` for `chat:newline`, `chat:cycleMode`, `app:exit`,
`app:toggleTranscript`, `app:toggleTodos` and `history:search` are applied,
including `null` to unbind. With `codex`, `insert_newline` and
`history_search` under `[tui.keymap.composer]` and `exit` under
`[tui.keymap.global]` in `~/.codex/config.toml` replace the profile's chords.
Chords with more than one keystroke are ignored, and a malformed file leaves
the profile defaults in place. Extension keybindings can never take a chord
that the active profile uses.

Which chords actually arrive depends on the terminal, not on the profile:

- **Shift+Enter** needs a terminal that encodes modified keys through the kitty
  keyboard protocol, which Autohand requests at start: Ghostty, kitty, WezTerm
  and iTerm2 3.5 or later do; Terminal.app does not.
- **Alt+Enter** needs Option configured as Meta in macOS terminals.
- **Ctrl+J** is a plain control byte and works on any tty, including tmux,
  which is why every non-default profile includes it.

**Import during setup.** When setup detects Claude Code, Codex, Cursor, Gemini,
Cline, Continue, Augment, OpenCode, Kimi or Grok, it also offers to bring your
memories, sessions and skills across. Accepting runs the same import as
`autohand import --all --categories memory,sessions,skills`; you can decline
and run `/import` later, and a failed import never blocks setup.

### Update Check

When `checkForUpdates` is enabled (default), Autohand checks for new releases on startup:

```
> Autohand v0.6.8 (abc1234) ✓ Up to date
```

If an update is available:

```
> Autohand v0.6.7 (abc1234) ⬆ Update available: v0.6.8
  ↳ Run: curl -fsSL https://autohand.ai/install.sh | sh
```

How it works:

- Fetches latest release from GitHub API
- Caches result in `~/.autohand/version-check.json`
- Only checks once per `updateCheckInterval` hours (default: 24)
- Non-blocking: startup continues even if check fails

### Update offer at start-up

When an interactive session starts in a terminal and a newer release exists, Autohand asks before the
session loads:

```
Autohand 0.9.14 is available. You have 0.9.13.

 ▸ 1. Update now         Runs npm install -g autohand-cli@latest, then starts the new version
   2. Skip              Start this version now. Autohand asks again tomorrow.
   3. Skip this version Do not ask about 0.9.14 again
```

- **Update now** runs the update for how Autohand was installed: `npm install -g autohand-cli@<channel>`,
  `bun add -g autohand-cli@<channel>`, `brew upgrade autohandai/code/autohand-code`, or the install script
  (`install.sh`, or `install.ps1` on Windows) for the standalone binary. Alpha builds stay on the alpha
  channel. When the updated `autohand --version` reports the new version, Autohand starts it again with the
  same arguments; otherwise it asks you to start it again. A failed update says why and continues on the
  current version.
- **Skip** loads the session at once. The same version is offered at most once a day.
- **Skip this version** never offers that version again; a later release is offered as usual.
- The question waits at most about a second for the check (a cached result answers at once). A slow or
  failing check, `--prompt`, piped input, CI, `--offline`, `AUTOHAND_OFFLINE`, bare mode and structured
  output never ask.
- The answers are kept in `~/.autohand/update-prompt.json`.

Programs that drive Autohand are told, never asked, and nothing is installed:

| Mode | How a newer version is reported |
| --- | --- |
| ACP (`--acp`) | `_autohand/updateAvailable` notification after `initialize`; see [ACP](acp.md#update-available) |
| JSON-RPC and the SDK (`--mode rpc`) | `autohand.updateAvailable` notification; see [RPC protocol](rpc-protocol.md#autohandupdateavailable) |
| `--prompt` | One line on stderr when the run ends, only when stderr is a terminal and the output is not JSON |

| Environment variable | Effect |
| --- | --- |
| `AUTOHAND_SKIP_UPDATE_CHECK=1` | No update check anywhere (same as `ui.checkForUpdates: false`) |
| `AUTOHAND_SKIP_UPDATE_PROMPT=1` | Keep the check but never ask at start (same as `ui.promptForUpdates: false`); set on the relaunched process |
| `AUTOHAND_UPDATE_COMMAND` | A shell command that updates Autohand instead of the detected installer, for managed fleets; also used by `autohand update` |
| `AUTOHAND_RELEASES_API_URL` | A GitHub-compatible releases API to check instead of `https://api.github.com`, for mirrors |

To disable:

```json
{
  "ui": {
    "checkForUpdates": false
  }
}
```

Or via environment variable:

```bash
export AUTOHAND_SKIP_UPDATE_CHECK=1
```

---

## Agent Settings

Control agent behavior and iteration limits.

```json
{
  "agent": {
    "maxIterations": 100,
    "subagentMaxIterations": 30,
    "enableRequestQueue": true,
    "toolSelectionCache": true,
    "autoMemory": true,
    "useMemories": true,
    "goalAutoMode": true,
    "idleLogoutEnabled": true,
    "idleTimeoutMs": 14400000,
    "debug": false
  }
}
```

| Field                | Type    | Default | Description                                                                    |
| -------------------- | ------- | ------- | ------------------------------------------------------------------------------ |
| `maxIterations`      | number  | `100`   | Maximum tool iterations per user request before stopping                       |
| `subagentMaxIterations` | number | `30` | Default delegated-agent model-request limit; integer from `1` to `1000`, independent of the main agent limit. Agent-definition `maxIterations` overrides the default; a delegation call may lower its effective limit. The final request is reserved for a summary without tools. |
| `enableRequestQueue` | boolean | `true`  | Allow users to type and queue requests while agent is working                  |
| `toolSelectionCache` | boolean | `true`  | Cache local per-turn tool schema selection for equivalent tool-selection input |
| `autoMemory`         | boolean | `true`  | Extract and save durable user/project memories after completed interactive turns, including evidence-backed lessons from failures and cancellations |
| `useMemories`        | boolean | `true`  | Give stored memories to the model. When `false`, memories are left out of the system prompt, the session bootstrap, the per-turn shared team project snapshot and sub-agent lesson context, newly saved memories are not fed back into the conversation, and the `recall_memory` and `inspect_memory` tools are neither advertised nor runnable. Saving is unaffected: `autoMemory`, `#` and `save_memory` still store. Applies from the next turn without a restart; toggle it with `/memories`. Must be a boolean |
| `goalAutoMode`       | boolean | `true`  | Put the session in auto mode while a goal is active (autonomous turns, no tool approval prompts) |
| `idleLogoutEnabled`  | boolean | `true`  | End authenticated interactive sessions after the idle timeout                  |
| `idleTimeoutMs`      | number  | `14400000` | Milliseconds of inactivity before ending an authenticated session (4 hours)   |
| `budget`             | object  | unset   | Limits for one run, shared with in-process sub-agents: `maxRequests` (model requests), `maxTokens` (reported prompt plus completion tokens; requests that report no usage are counted but their tokens are unknown), `maxDurationSeconds` (wall time). A request the budget no longer covers is refused before it is sent and the turn fails with the limit named. `--max-requests`, `--max-tokens`, and `--max-duration` override these for a run |
| `sessionRetryLimit`  | number  | `3`     | Times a failed turn is re-run after a retryable error before the turn is reported as failed |
| `sessionRetryDelay`  | number  | unset   | Milliseconds before the first re-run, growing 1.5× per attempt. When unset, provider outages (5xx, network, timeout) wait 5 s, 15 s, 45 s and other errors 1 s, 1.5 s, 2.25 s; a provider retry-after always wins |
| `debug`              | boolean | `false` | Enable verbose debug output (logs agent internal state to stderr)              |

`/settings` exposes the delegated-agent limit. Agent-definition frontmatter can override the default:

```yaml
---
name: reviewer
maxIterations: 50
---
```

`delegate_task` and `delegate_parallel` accept an optional `maxIterations`; individual parallel entries may lower it further. Reaching the limit returns available work with `status: "partial"` and `reason: "iteration_limit"`, rather than discarding the findings. The final summary request counts toward the limit. If that summary fails, recorded observations and the failure remain available; cancellation, approval stops, and shared run budgets still take precedence. Partial status is available to Code Mode scripts as well as ordinary tool callers and does not mark the delegated task complete.

Disk-capacity errors (`ENOSPC` and `EDQUOT`) stop automatic session replay. The
error explains that recent data may not have been saved; free space before
retrying. A persistence failure can occur after a transcript or tool change has
already been written, so automatically rerunning the turn would risk repeating
work. Existing session files are retained and the error path does not delete
caches or conversations.

## Concurrent Session Awareness

```json
{
  "sessions": {
    "awareness": "warn"
  }
}
```

| Field       | Type   | Default  | Description |
| ----------- | ------ | -------- | ----------- |
| `awareness` | string | `"warn"` | `passive` shows peers, `warn` also reports risky git and file collisions, and `coordinate` asks before writing a path claimed by another live session |

### Tool Schema Selection

Programmatic tool dispatch is enabled by default for every provider. The model uses
`run_tool_script` to call registered tools inside a sandboxed JavaScript program.
`tool_search` returns exact argument schemas as data; discovering goal, research,
Git, MCP, or extension tools does not add their schemas to the native tool array.
The native interface contains the script runner, schema search, and user
questions, in stable name order. Browser, desktop, MCP, and extension tools run
through the same checked script bridge. Providers with smaller native-tool limits
retain the script runner first; schema search is also callable inside scripts.

Scripts can make up to 512 calls, batch independent work with `Promise.all`, and
return concise evidence. Intermediate output stays inside the sandbox. Each call
still passes through the normal permissions, plan-mode restrictions, hooks, and
cancellation checks. Approval for a script does not approve its nested actions.
Enabled Moa plan, commit, and repeated-failure reviews also apply to nested calls.
Goal completion waits for final answer delivery and any required completion review.
Image evidence is attached to the next model response without being embedded in
script output or the persisted transcript. When a result has `images: true`, the
script should return so the model can inspect it before choosing another action.

Set `features.codeMode` to `false` to restore relevance-based direct tool selection.
`agent.toolSelectionCache` controls the local cache for that legacy selector;
turning it off does not control provider prefix caching. Runtime notes are sent
in place as user-role context, preserving the leading system policy. Context
compaction can still change history and invalidate the affected cached suffix.
Replaceable runtime state, such as goal budget updates, is serialized at the
request tail so updates preserve the earlier conversation prefix.

For providers with limited session capacity, set these fields in that provider's
configuration (including entries under `customProviders`):

```json
{
  "backgroundCalls": false,
  "maxConcurrentThreads": 1
}
```

`backgroundCalls: false` disables optional readiness reviews, suggestions, session
title refinement, automatic memory reflection, and checkpoint advice. Explicit
user work and necessary context management still run. `maxConcurrentThreads`
(1–64) caps session threads including the lead; `1` disables delegation. The lower
of this provider limit and the session-wide thread limit applies. These controls
apply within one CLI session; separate CLI processes have separate limits.

Custom endpoints that accept `prompt_cache_key` can opt into session affinity:
set `features.promptCaching` to `true` and `supportsPromptCacheKey` to `true` on
that custom provider entry. The CLI sends a stable hashed session key, with a
separate key for each subagent conversation. The endpoint capability defaults to
`false`; enable it only when the server accepts this field. Stable tool dispatch
and runtime-note placement do not require this option.

To disable the local selector cache:

```json
{
  "agent": {
    "toolSelectionCache": false
  }
}
```

To keep authenticated long-running agent sessions alive while they wait for work:

```json
{
  "agent": {
    "idleLogoutEnabled": false
  }
}
```

For a single process, use `autohand --no-idle-logout` or set `AUTOHAND_NO_IDLE_LOGOUT=1`.

Set `idleTimeoutMs` to a positive duration in milliseconds to change the idle period. The default is `14400000` (4 hours); invalid values fall back to the default.

### Goals and auto mode

From 0.9.9, persistent goals are enabled by default. A stored
`features.slashGoal: false` keeps them disabled. Use
`/experiments disable slash_goal` to opt out, or
`/experiments enable slash_goal` to enable them again.

A goal is a standing instruction to keep working, so starting one switches the
session into auto mode: the agent drives its own turns and stops asking for tool
approval until the goal is complete. Setting a new goal while one is active
queues it, and the queue advances automatically as each goal completes.
After a goal reaches its budget limit, a new approved objective can start without
clearing the old goal. The exhausted goal and its usage remain in terminal history;
starting fresh does not resume or increase the exhausted goal's budget.
Completion is saved before resolving the next queued template. If that template
is missing or invalid, completion still succeeds, `queueError` describes the
queue-start failure, and the item stays queued for an explicit retry.
After repairing the template, `/goal resume`, `--goal resume`, or
`start_queued_goal` starts the queued item without restarting the finished goal.
Interactive goals created through the goal writer or agent tools use the same
auto-mode policy as slash commands, including template starts and explicit
resumes. The non-interactive `--goal` and RPC management APIs persist goals but
do not silently launch an autonomous run or change interaction permissions.
If a migration or interrupted session leaves queued work without a live owner,
bare `/goal` starts the next item instead of leaving the backlog stranded.

Use `/goals` or `/goals view` (`/goal view` also works) to inspect compact goal
summaries and edit full objectives. Close the panel with `Ctrl+G` (`Cmd+G` on
macOS). `Esc` clears a goal selection or cancels its unsaved edit; it does not
close the panel. Closing the view does not pause the goal; use `/goals pause`
for that. See [viewing and managing goals](features.md#viewing-and-managing-goals)
for keyboard controls and the queue, edit, resume, complete, and clear commands.

Goal token usage follows the goal and session that owned the turn when it
started. If completion starts the next queued goal during that turn, the final
usage remains on the completed goal. A turn started without a goal is not
charged retroactively to a newly created goal. Only reported provider usage is
counted; unavailable usage is not estimated. Active elapsed time includes short
turns and objective edits, and stops while the goal is paused or complete.

Goal storage does not treat malformed, unreadable, or unsupported snapshots as
empty state. Mutations stop without overwriting the stored file. Successful
writes also refresh `.autohand/goals.local.json.backup`; if that refresh fails,
the goal remains saved and a warning explains that the backup may be older.

Use `/goal repair` or `--goal repair` to restore a validated backup explicitly.
The damaged bytes are retained in a `goals.local.json.corrupt-*` file, created
with mode `0600` where supported. Windows does not implement Unix owner/group
permission distinctions through Node's file-mode API; see the
[Node filesystem documentation](https://nodejs.org/api/fs.html#file-modes).
Recovered active goals are paused and must be resumed deliberately. Recovery
refuses newer schema versions and backups owned by another live session. If no
valid backup exists, the original files remain untouched for manual recovery.

Goal tools and RPC accept optional `acceptance_criteria`: 1–20 unique criteria
approved by the user. Goals with criteria require `completion_evidence` when
completing: a `summary` and `checks`, each with the exact `criterion`, a `status`
of `passed`, and non-empty `evidence` (a result or artifact reference). Missing,
failed, unrun, duplicate, and mismatched checks prevent completion. Spending
floors remain separate requirements, not proof. Legacy goals without criteria
retain their existing completion behavior.

`/goal complete <JSON evidence>` and `--goal 'complete <JSON evidence>'` accept
the same evidence object. Receipts survive queue advancement and appear in
`get_goal`, command output, and history. They are explicitly **reported** evidence,
not independently verified results. Reopening a completed goal removes its
current receipt and requires new evidence before completing again.

Goals may be `blocked` by an obstacle or `waiting` for an external condition.
Both states require `stop_reason` and `resume_when` through tools/RPC, and stop
automatic continuation and elapsed-time accrual. An optional `checkpoint`
stores a `summary`, `nextStep`, and up to 20 `artifacts` references. A checkpoint
alone saves progress without pausing. Explicit `/goal resume` preserves it and
clears the stop details; it does not automatically verify the condition.

The command equivalents accept JSON (camelCase field names):

```text
/goal waiting {"stopReason":"CI running","resumeWhen":"CI completes","checkpoint":{"summary":"Patch ready","nextStep":"Inspect CI"}}
/goal checkpoint {"summary":"Tests prepared","artifacts":["test-report.log"]}
```

Use `/goal blocked` with the same fields for an obstacle. A slow command alone
does not automatically mark a goal blocked. Invalid supplied statuses reject
the entire update without silently applying other edits.

`/goal recover` opens an offline-session picker; `/goal recover <session-id>`
selects an exact owner directly. Recovery restores the original conversation,
not just the goal text, and leaves work stopped until `/goal resume`. Live
owners, unknown conversations, and cross-workspace sessions are refused.
Canceling the picker changes nothing. Pause your current active goal first.

Recovery preserves saved usage instead of charging unobservable offline time.
If conversation restoration fails after preparation, the original goal remains
safely stopped and can be retried. `--goal recover` only lists actionable
offline choices; it does not open a picker or start autonomous work. Use
`/goal repair` instead when the goal-storage file itself is damaged.

The `/goals` panel (also **Ctrl+G**) refreshes across terminals approximately
once per second, including elapsed time and owner liveness. It shows the current
owner, token/time budgets, stop details, checkpoint, and latest reported
completion evidence. Panel refreshes do not call a model or modify storage.
Unchanged snapshots do not trigger redraws; closing the CLI releases monitoring.

Queue updates preserve the selected goal by identity and keep an edit draft
intact. If the edited goal disappears, Enter cannot send its draft as a new
agent instruction; Escape cancels the edit. Storage errors are shown alongside
the last valid view until storage can be read again. Nothing is reset or repaired
automatically.

To keep the normal turn-by-turn loop while goals are active:

```json
{
  "agent": {
    "goalAutoMode": false
  }
}
```

An idle timeout ends the interactive session and exits; it does not sign you
out. Your credential is stored in the shared `~/.autohand` config, so revoking
it would sign you out of every other terminal tab and every later run. Signing
out stays an explicit `/logout`.

### Debug Mode

Enable debug mode to see verbose logging of agent internal state (react loop iterations, prompt building, session details). Output goes to stderr to avoid interfering with normal output.

Three ways to enable debug mode (in order of precedence):

1. **CLI flag**: `autohand -d` or `autohand --debug`
2. **Environment variable**: `AUTOHAND_DEBUG=1`
3. **Config file**: Set `agent.debug: true`

### Request Queue

When `enableRequestQueue` is enabled, you can continue typing messages while the agent processes a previous request. Your input will be queued and processed automatically when the current task completes.

- Type your message and press Enter to add it to the queue
- Press Ctrl+S or Ctrl+Enter to steer the highlighted queued message, or the oldest queued message when none is highlighted
- Ctrl+S uses a standard control key and works without an enhanced keyboard protocol. Ctrl+Enter requires a terminal that distinguishes it from Enter. Both shortcuts preserve an unrelated composer draft and the remaining queue
- Steering removes the accepted message from the pending queue immediately. The active turn reads it on its next model request, after any in-flight request or tool completes
- The status line shows how many requests are queued
- The queue previews up to five messages, using fewer rows in short terminals. Arrow-key selection keeps the highlighted message visible; a count shows how many other messages remain queued
- Requests are processed in FIFO (first-in, first-out) order
- Maximum queue size is 10 requests

---


## Local Peer Communication

Communication is independent of `sessions.awareness` and is **on by default** on macOS
and Linux, so sessions can address each other and published workers with the `:` composer
or peer tools without any configuration. Set `enabled` to `false` to opt out; the session
then keeps `/peers` presence and file awareness but cannot send or receive messages.
Peer communication uses local Unix-domain sockets and requires no TCP or UDP port. On
Windows the runtime stays inert: no endpoint is bound, no peer tools are registered, and
the composer offers no `:` peer targets. The setting is accepted there but has no effect. See [Required Ports and Agent Transports](#required-ports-and-agent-transports)
for agent IPC, local model servers, browser integration, and optional HTTP listeners.

```json
{
  "sessions": {
    "communication": {
      "enabled": true,
      "scope": "workspace",
      "idleBehavior": "auto",
      "alias": "builder"
    }
  }
}
```

| Option | Default | Behavior |
| --- | --- | --- |
| `enabled` | `true` | Start authenticated local IPC and peer tools. Set `false` to opt out. |
| `scope` | `workspace` | Maximum authorized scope: workspace, repository, or machine. Both peer policies must allow it. |
| `idleBehavior` | `auto` | An arriving message starts a turn when the session is idle, within local permissions and the automatic reply budget. Set `notify` to only show arrivals and wait for the user. |
| `alias` | Generated | Up to 64 letters, digits, dashes and underscores; starts with a letter. |
| `coordinationDirectory` | `AUTOHAND_HOME` | Shared discovery/resource namespace; private inboxes stay in each profile. |
| `allowResourceControl` | `false` | Permit explicit controller policy installation and resource grants. |
| `resourceWaitTimeoutMs` | `300000` | Maximum parked command-admission wait. |
| `limits` | Built-in bounded limits | Positive integer overrides documented in the protocol reference. |

Use `/peers list workspace`, `/peers list repository`, or `/peers list machine` to
choose a directory. The listing includes your own ID for controller setup. `/peers send`,
`/peers inbox`, `/peers reply`, and `/peers status` expose delivery without requiring the
user to relay model-to-model messages. Leading `:peer message` sends immediately; an
inline selected `:peer` supplies an exact reference to the local model.

See [the user guide](peer-communication.md), [resource coordination](peer-resource-coordination.md),
[the technical reference](peer-communication-protocol.md), and [the two-session lab](peer-communication-lab.md).
The Unix IPC adapter is implemented for macOS/Linux. Windows communication remains
unavailable until private pipe and process-job adapters are implemented; keep communication
disabled there. Changing auto-confirmation never bypasses an enabled resource policy.

## Permissions Settings

Fine-grained control over tool permissions.

```json
{
  "permissions": {
    "mode": "interactive",
    "allowList": [
      "run_command:npm *",
      "run_command:bun *",
      "run_command:git status"
    ],
    "denyList": ["run_command:rm -rf *", "run_command:sudo *"],
    "rules": [
      {
        "tool": "run_command",
        "pattern": "npm test",
        "action": "allow"
      }
    ],
    "rememberSession": true
  }
}
```

### `mode`

| Value            | Description                                           |
| ---------------- | ----------------------------------------------------- |
| `"interactive"`  | Prompt for approval on dangerous operations (default) |
| `"unrestricted"` | No prompts, allow everything                          |
| `"restricted"`   | Deny all dangerous operations                         |

### `allowList`

Array of tool patterns that never require approval. Entries use the `tool:pattern` form, and `*` matches any text.

```json
["run_command:npm *", "run_command:bun test"]
```

### `denyList`

Array of tool patterns that are always blocked, including runs started with `--yes` or `--unrestricted`.

```json
["run_command:rm -rf /", "run_command:sudo *"]
```

`whitelist` and `blacklist` are deprecated aliases for `allowList` and `denyList`. They are read only when the matching new key is absent, so a config that sets both uses `allowList` and `denyList` and ignores the older keys.

### `rules`

Fine-grained permission rules.

| Field     | Type      | Description                                 |
| --------- | --------- | ------------------------------------------- | ---------- | -------------- |
| `tool`    | string    | Tool name to match                          |
| `pattern` | string    | Optional pattern to match against arguments |
| `action`  | `"allow"` | `"deny"`                                    | `"prompt"` | Action to take |

### `rememberSession`

| Type    | Default | Description                                 |
| ------- | ------- | ------------------------------------------- |
| boolean | `true`  | Remember approval decisions for the session |

### Local Project Permissions

Each project can have its own permission settings that override the global config. These are stored in `.autohand/settings.local.json` in your project root.

When you approve a file operation (edit, write, delete), it's automatically saved to this file so you won't be asked again for the same operation in this project.

```json
{
  "version": 1,
  "permissions": {
    "allowList": [
      "apply_patch:src/components/Button.tsx",
      "write_file:package.json",
      "run_command:bun test"
    ]
  }
}
```

**How it works:**

- When you approve an operation, it's saved to `.autohand/settings.local.json`
- Next time, the same operation will be auto-approved
- Local project settings are merged with global settings (local takes priority)
- Add `.autohand/settings.local.json` to `.gitignore` to keep personal settings private

**Project config overlays:**

Both `.autohand/config.{json,toml,yaml,yml}` (shareable) and `.autohand/settings.local.json` (personal) are read at startup and layered over the global config, in that order. Only `hooks` and `mcp` are read from the shared project config file, because a repository can commit it. `settings.local.json` supports `hooks`, `mcp`, `permissions`, `agent`, `network`, `telemetry`, `provider`, and `model`. Hooks and MCP servers are appended to the global list, with a project entry replacing a global one that has the same identity (hook script name or event plus description/command; MCP server name). Permissions, telemetry, provider, and every other section in the shared project config file are ignored, so a cloned repository cannot switch on unrestricted mode or redirect session sync, and a config written by `autohand mcp add --scope project` cannot replace your real provider. Overlays are read from the workspace the invocation targets (`--path`, else the current directory), and saving settings never copies project hooks, MCP servers, or overridden fields into the file being saved. Project hooks and MCP servers from either file only apply after you trust the workspace; see Workspace trust in the hooks documentation. Trust decisions live in `~/.autohand/trusted-workspaces.json`.

**Pattern format:**

- `tool_name:path` - For file operations (e.g., `apply_patch:src/file.ts`)
- `tool_name:command args` - For commands (e.g., `run_command:npm test`)

### Viewing Permissions

You can view your current permission settings in two ways:

**CLI Flag (Non-interactive):**

```bash
autohand --permissions
```

This displays:

- Current permission mode (interactive, unrestricted, restricted)
- Workspace and config file paths
- All approved patterns (`allowList`)
- All denied patterns (`denyList`)
- Summary statistics

**Interactive Command:**

```
/permissions
```

In interactive mode, the `/permissions` command provides the same information plus options to:

- Remove items from the `allowList`
- Remove items from the `denyList`
- Clear all saved permissions

---

## Patch Mode

Patch mode allows you to generate a shareable git-compatible patch without modifying your workspace files. This is useful for:

- Code review before applying changes
- Sharing AI-generated changes with team members
- Creating reproducible change sets
- CI/CD pipelines that need to capture changes without applying them

### Usage

```bash
# Generate patch to stdout
autohand --prompt "add user authentication" --patch

# Save to file
autohand --prompt "add user authentication" --patch --output auth.patch

# Pipe to file (alternative)
autohand --prompt "refactor api handlers" --patch > refactor.patch
```

### Behavior

When `--patch` is specified:

- **Auto-confirm**: All confirmations are automatically accepted (`--yes` implied)
- **No prompts**: No approval prompts are shown (`--unrestricted` implied)
- **Preview only**: Changes are captured but NOT written to disk
- **Security enforced**: Blacklisted operations (`.env`, SSH keys, dangerous commands) are still blocked

### Applying Patches

Recipients can apply the patch using standard git commands:

```bash
# Check what would be applied (dry-run)
git apply --check changes.patch

# Apply the patch
git apply changes.patch

# Apply with 3-way merge (handles conflicts better)
git apply -3 changes.patch

# Apply and stage changes
git apply --index changes.patch

# Reverse a patch
git apply -R changes.patch
```

### Patch Format

The generated patch follows git's unified diff format:

```diff
diff --git a/src/auth.ts b/src/auth.ts
new file mode 100644
--- /dev/null
+++ b/src/auth.ts
@@ -0,0 +1,15 @@
+export function authenticate(user: string, password: string) {
+  // Implementation here
+}

diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,5 +1,7 @@
 import express from 'express';
+import { authenticate } from './auth';

 const app = express();
+app.use(authenticate);
```

### Exit Codes

| Code | Meaning                                             |
| ---- | --------------------------------------------------- |
| `0`  | Success, patch generated                            |
| `1`  | Error (missing `--prompt`, permission denied, etc.) |

### Combining with Other Flags

```bash
# Use specific model
autohand --prompt "optimize queries" --patch --model gpt-4o

# Specify workspace
autohand --prompt "add tests" --patch --path ./my-project

# Use custom config
autohand --prompt "refactor" --patch --config ~/.autohand/work.json
```

### Team Workflow Example

```bash
# Developer A: Generate patch for a feature
autohand --prompt "implement user dashboard with charts" --patch --output dashboard.patch

# Share via git (create PR with just the patch file)
git checkout -b patch/dashboard
git add dashboard.patch
git commit -m "Add dashboard feature patch"
git push

# Developer B: Review and apply
git fetch origin patch/dashboard
git apply dashboard.patch
# Run tests, review code, then commit
git add -A && git commit -m "feat: add user dashboard with charts"
```

---

## Command Output Limits

Foreground `run_command` and `shell` results sent to the model are limited to 30,000 characters by default, including combined stdout, stderr, and truncation details. Head and tail output retain the beginning and final result. The same limit applies inside Code Mode scripts and when live output streaming is enabled.

```json
{
  "tools": {
    "maxCommandOutputChars": 30000
  }
}
```

`tools.maxCommandOutputChars` accepts integers of at least `1024`. `AUTOHAND_MAX_COMMAND_OUTPUT_CHARS` takes precedence when it contains a valid limit. This is a ceiling: output that fits remains intact; after overflow, a compact head/tail preview uses half the ceiling (at least `1024` characters), including its header and archive marker. Larger configured limits scale that preview. Terminal display limits remain separate. Saved sessions retain the complete raw command output as a private session artifact when truncation is needed; ephemeral sessions create no output archive.

## Shell Settings

Choose the shell used by `run_command`, foreground and background `!` commands, and streaming shells, and control their environment. Hook commands and MCP server processes have their own launchers and are not affected.

```json
{
  "shell": {
    "env": {
      "inherit": "essential",
      "include": ["NODE_*", "NVM_DIR"],
      "exclude": ["*_TOKEN", "AWS_*"],
      "set": { "CI": "1" }
    }
  }
}
```

| Field         | Type     | Default | Description                                                                                          |
| ------------- | -------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `executable` | string | auto | Shell executable or full path, such as `C:\\Program Files\\Git\\bin\\bash.exe`, `pwsh.exe`, or `/bin/zsh` |
| `dialect` | string | inferred | One of `posix`, `fish`, `cmd`, or `powershell`. Requires `executable`. Controls command invocation and the syntax described to the agent |
| `env.inherit` | string   | `all`   | `all` passes the whole parent environment; `essential` keeps PATH, HOME, USER, SHELL, TMPDIR, locale and terminal variables (plus their Windows equivalents); `none` starts empty |
| `env.include` | string[] | `[]`    | Variable names or globs to add back on top of the inherited set                                      |
| `env.exclude` | string[] | `[]`    | Variable names or globs removed after inheritance and includes                                        |
| `env.set`     | object   | `{}`    | Values pinned for every command; applied last                                                         |

Variables Autohand needs to run its own tooling (`AUTOHAND_*`, `AUTOHAND_CLI`, `AUTOHAND_HOME`, `CODEX_HOME`) are always present. Explicit per-command overrides supplied by a tool call still win over the policy.

By default, macOS/Linux use `SHELL` or `/bin/sh`. Native Windows uses `ComSpec` or `cmd.exe`. When launched from Git Bash (`MSYSTEM` is set), Autohand resolves its Bash executable with `cygpath.exe` and uses POSIX command syntax. If that conversion fails, configure the full Windows path to `bash.exe`. Bug reports identify the selected command shell and dialect separately from the parent shell.

## Network Settings

```json
{
  "network": {
    "maxRetries": 3,
    "retryDelay": 1000
  }
}
```

| Field        | Type   | Default | Max | Description                            |
| ------------ | ------ | ------- | --- | -------------------------------------- |
| `maxRetries` | number | `3`     | `5` | Retry attempts for failed API requests |
| `timeout`    | number | Provider default | - | Request deadline in milliseconds; Autohand AI has a 300 s minimum and Anthropic a 600 s minimum |
| `retryDelay` | number | `1000`  | -   | Delay between retries in milliseconds  |

Leave `network.timeout` unset to use the provider's default. Settings show **provider default** rather than a misleading 30-second value. An explicit value such as `60000` remains stored; provider minimums still apply. On startup, the old generated `30000` value is removed while other settings are retained. Migration uses a file lock and atomic replacement, checks for intervening edits, and can proceed in memory when the file is read-only. JSON, YAML, and TOML retain their formats. Normal configuration saves also use atomic replacement so readers do not observe partially written JSON. Symlinked configurations retain their link and update its real target.

### Required Ports and Agent Transports

Autohand Code has no single required inbound TCP port. Normal cloud inference uses
outbound HTTPS, usually TCP **443**. Local agent communication does not open a TCP
listener. Additional ports depend on the provider and optional features you enable.
The `network` settings above control retries and timeouts; they do not configure a
listener, peer port, or firewall rule.

| Feature | Connection and default port | Configuration and when it is needed |
| --- | --- | --- |
| Peer messages, discovery queries, receipts, and resource coordination | Local Unix-domain sockets; **no TCP/UDP port** | Opt in with `sessions.communication.enabled`. Each root session owns a private socket, normally under `<coordinationDirectory>/peer-runtime/`; the directory defaults to `AUTOHAND_HOME`. Long paths use a verified private temporary directory. There is no `sessions.communication.port` setting. |
| In-process subagents and teammate communication | In-process calls or parent/child stdio; **no TCP/UDP port** | Workers use their owning root's peer runtime. Running more agents does not require allocating a port per agent. Their model requests still use the selected provider's connection. |
| RPC and ACP agent interfaces | JSON messages over stdin/stdout; **no TCP/UDP port** | The embedding application launches the CLI and owns its stdio pipes. These modes do not start an HTTP or WebSocket server. |
| MCP tools over `stdio` | Child-process stdin/stdout; **no CLI transport port** | Configure `mcp.servers[].command` and `args`. A tool server may make its own network connections. |
| MCP tools over `http` or `sse` | Outbound to `mcp.servers[].url`; HTTPS **443**, HTTP **80**, or the explicit URL port | Autohand is the client. A local MCP server must already listen on the port in its URL; there is no fixed Autohand MCP listener. |
| Cloud inference, account sign-in/sync, downloads, and enabled online services | Outbound HTTPS, normally TCP **443** | Use the selected provider's `baseUrl` and the relevant service URL. `api.baseUrl` / `AUTOHAND_API_URL` select the account API; `AUTOHAND_AUTH_URL` selects the sign-in origin. Custom URLs can use other ports. |
| Ollama | CLI connects to `http://localhost:11434`; TCP **11434** | `ollama.baseUrl`, or `ollama.port` when no explicit base URL is set. Only required when using that server. |
| llama.cpp server | CLI connects to `http://localhost:8080`; TCP **8080** | `llamacpp.baseUrl`, or `llamacpp.port` when no explicit base URL is set. Setup can discover an existing server on another port, including **80**. |
| MLX server | CLI connects to `http://localhost:8080`; TCP **8080** | `mlx.baseUrl`, or `mlx.port` when no explicit base URL is set. The server must use the same address and port. |
| Autohand AI Local | Local model server, normally `http://127.0.0.1:8080`; TCP **8080** | `autohandai.baseUrl` and `autohandai.port`. Setup may start the chosen model on the next port, normally **8081**, if a reachable server is serving another model; it saves the resulting endpoint. |
| OpenAI ChatGPT browser sign-in | Temporary callback listener on `127.0.0.1:1455`; TCP **1455** | If occupied, the CLI asks the OS for a free port. The browser uses the actual `http://localhost:<port>/auth/callback` redirect. No public inbound rule is needed; the listener closes after sign-in or failure. Device-code sign-in does not use this listener. |
| `autohand review serve` | HTTP listener on `127.0.0.1`; **OS-assigned port** by default | `--port 0` selects a free port; `--port <1–65535>` selects a fixed one. Use the URL printed by the command. The host stays loopback-only. |
| Chrome extension / native messaging bridge | Native messaging and local IPC; **no fixed TCP port** | `chrome` settings and `--browser` enable the integration. This is separate from the browser-profile search fallback below. |
| Browser-profile search's headless Chrome fallback | Browser debugging TCP port randomly selected from **9222–10221** | Used when this fallback launches Chrome with `--remote-debugging-port`. There is no CLI setting to pin that port. It is unrelated to agent messaging; the browser also needs outbound access to the search site. |
| Optional Squad runtime | Separate runtime; CLI fallback URL is `http://127.0.0.1:19821` | Check the separate runtime's status for its actual listener. `/squad` forwards `--host` and `--port`; `AUTOHAND_SQUAD_FIXED_PORT` is passed through runtime configuration. Core CLI peer messaging does not depend on Squad or port **19821**. |

#### Peer communication across sessions and profiles

Peers communicate on the **same machine, under the same OS user**. The `workspace`,
`repository`, and `machine` scopes control which local peers can discover and address
each other; `machine` does not enable LAN or cross-host communication. No router
forwarding, public inbound rule, or reserved TCP port is required for peers.

Profiles using different `AUTOHAND_HOME` directories must set the same
`sessions.communication.coordinationDirectory` to discover one another. Each profile
retains its private inbox in its own home. The runtime requires a private local
directory and access to its Unix sockets; a shared network folder or opened firewall
port does not create cross-host peer support. Windows peer communication is currently
unavailable.

#### Choosing ports and diagnosing conflicts

For a local provider, an explicit `baseUrl` takes precedence over the provider's
`port`. Change the server's listening port and the matching CLI URL together. For
example, after starting Ollama on port `11435`, use:

```json
{
  "provider": "ollama",
  "ollama": {
    "baseUrl": "http://127.0.0.1:11435",
    "model": "your-installed-model"
  },
  "sessions": {
    "communication": {
      "enabled": true,
      "scope": "workspace"
    }
  }
}
```

For a predictable review URL, run `autohand review serve --port 4173`. If that port
is occupied, choose another or use `--port 0`. Local providers that default to
`8080` need distinct ports when running as separate servers at the same time.
Optional local listeners should remain reachable only where you intend to use them.

On macOS/Linux, `lsof -nP -iTCP:11434 -sTCP:LISTEN` identifies the process listening
on a model port; substitute the port you are diagnosing. For peer failures, use
`/peers list` and check communication enablement, scope, the shared coordination
directory, and socket permissions instead of opening a TCP port. Project dev servers,
hooks, external tools, and third-party MCP servers can need additional ports defined
by those programs. `--offline` suppresses startup network refreshes; it is not a
firewall and does not force a cloud provider or tool to run locally.

---

## Telemetry Settings

Product telemetry is **disabled by default**. Full cloud session sync is a
separate content-bearing consent and is also disabled by default.

```json
{
  "telemetry": {
    "enabled": false,
    "apiBaseUrl": "https://api.autohand.ai",
    "enableSessionSync": false,
    "companySecret": ""
  },
  "autoReport": {
    "enabled": true
  }
}
```

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | boolean | `false` | Queue and send pseudonymous product telemetry |
| `apiBaseUrl` | string | `https://api.autohand.ai` | Product telemetry and session-sync API base |
| `enableSessionSync` | boolean | `false` | Upload full saved session messages and metadata; requires telemetry and account authentication |
| `companySecret` | string | `""` | Optional company secret used by the telemetry transport |

Product telemetry includes the active provider/model, runtime/device envelope,
tool names and outcomes, commands without free-form arguments, skill/goal/context
lifecycle, and path-sanitized errors. Error strings can still contain sensitive
text. Session sync includes message content, workspace path and session metadata.
`autoReport.enabled` is an independent diagnostic-report switch and defaults to
`true`; it does not follow `telemetry.enabled`. See
[Data collection, telemetry, and agent traces](./telemetry.md) for the exact
payloads and privacy boundaries.

---

## Agent Trace Settings

Agent traces are disabled by default and independent of product telemetry. The
local mode reads supported coding-agent session stores, maintains a content-free
local index, and powers the aggregate Work Map.

```json
{
  "traces": {
    "enabled": false,
    "cloudSync": false,
    "contentMode": "metadata",
    "discoveryMap": true,
    "pollIntervalMs": 60000,
    "apiBaseUrl": "https://api.autohand.ai"
  }
}
```

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | boolean | `false` | Start local trace monitoring and allow Work Map scans |
| `cloudSync` | boolean | `false` | Upload changed normalized traces to the authenticated account |
| `contentMode` | `metadata` \| `full` | `metadata` | Metadata excludes messages; full adds bounded, redacted message/tool content |
| `discoveryMap` | boolean | `true` | Allow aggregate Work Map output for discovery and the agent |
| `pollIntervalMs` | integer | `60000` | Monitor interval from 1,000 through 3,600,000 ms |
| `apiBaseUrl` | string | `api.baseUrl` or `https://api.autohand.ai` | HTTPS trace API base; HTTP is accepted only for localhost development |

Cloud sync requires `enabled`, `cloudSync`, and a signed-in account. Full mode
can contain prompts, responses, tool data, source text, and paths after bounded
heuristic redaction, so it requires an explicit separate choice. Local-only mode
never enables cloud upload. Setting `enabled` to `false` stops the companion and
deletes its derived Work Map and checkpoints, without modifying any native agent
session store.

---

## External Agents

Load custom agent definitions from external directories.

```json
{
  "externalAgents": {
    "enabled": true,
    "paths": ["~/.autohand/agents", "/team/shared/agents"]
  }
}
```

| Field     | Type     | Default | Description                     |
| --------- | -------- | ------- | ------------------------------- |
| `enabled` | boolean  | `false` | Enable external agent loading   |
| `paths`   | string[] | `[]`    | Directories to load agents from |

---

## Skills System

Skills are instruction packages that provide specialized instructions to the AI agent. They work like on-demand `AGENTS.md` files that can be activated for specific tasks.

The default CLI and ACP prompt lists installed skill names. Descriptions are available through `skill info` or `skill list`, and activating a skill loads its instructions. Active skill bodies and project instructions remain in the prompt. This avoids repeating the full description catalog on every provider request, including when adaptive skills are disabled.

### Adaptive Skills Rollout

Adaptive skills is an experimental, local opt-in. Enable it with `autohand experiments enable adaptive_skills` or `autohand config set features.adaptiveSkills true`, then restart the CLI. Disable it with `autohand experiments disable adaptive_skills` and restart to restore the existing skill prompt behavior. The switch does not enable automatic learning, remote decisions, cloud sharing, or a different inference provider.

```json
{
  "features": { "adaptiveSkills": true },
  "skills": {
    "learning": { "enabled": false, "scope": "project" },
    "decisions": {
      "enabled": false,
      "selection": false,
      "preview": false,
      "remotePreview": false,
      "learning": false,
      "compaction": false
    }
  }
}
```

The startup prompt contains a fixed discovery contract. The installed catalog remains available through the `skill` tool's `list`, `search`, and `info` operations. `search` accepts its query in `name`; `activate` selects instructions for task context. In code mode these operations run through `run_tool_script`, while `tool_search` discovers their schemas. Registry discovery (`find_agent_skills`), approved installation (`install_agent_skill`), `/skills install`, and local authoring (`/skills new` or `/skills-new`) remain available. `/skills search <query>` continues to search the community registry.

Use `$skill-name` for an explicit compatible skill, or the exact `skill://` reference reported by discovery to distinguish same-name packages. A reference identifies its authority and package; a pinned reference also includes the complete package revision and optional resource. Paths locate resources and do not define portable identity. `/deep-research` selects the bundled package through the same loader. A skill's instructions and `allowed-tools` metadata do not grant permissions.

Required instructions are attached in full. If a required resource, pinned revision, authorization, or instruction budget is unavailable, loading reports the problem instead of silently omitting or truncating required content. A `Loaded <name> · <source> · this task` status follows submission of the packet at the provider request boundary. The persisted receipt records the task, session, request, source reference, revision, and content digest. Its `submitted` state establishes request submission; it does not establish correct model behavior or task success. External engine handoffs can record `supplied` evidence. Historical receipts do not prove attachment to a later request.

Packages may declare mandatory text resources and exact pinned dependencies in `skill.runtime.json` (`version: 1`, `requiredResources`, and `dependencies`). The complete manifest covers scripts and binary assets as well as instruction text; archived resources are materialized from the pinned revision. Declarations grant no authority and do not execute scripts automatically. Malformed declarations, missing resources, dependency cycles, and oversized packages fail visibly. See [Required Resources and Dependencies](agent-skills.md#required-resources-and-dependencies).

These settings appear under **Agent Behavior** in `/settings` and are accepted by `autohand config set <key> <value>`:

| Key | Default | Behavior |
| --- | --- | --- |
| `features.adaptiveSkills` | `false` | Enable adaptive discovery and task attachment; restart required. |
| `skills.learning.enabled` | `false` | Allow eligible verified work to queue private learning drafts. |
| `skills.learning.scope` | `"project"` | Draft scope: `project` or explicitly selected `user`. |
| `skills.maxInstructionTokens` | Unset | Optional positive instruction-token budget; required content is never truncated to fit. |
| `skills.decisions.enabled` | `false` | Master opt-in for remote decision features. |
| `skills.decisions.provider` | Unset | Explicit provider ID; must match active execution. |
| `skills.decisions.model` | Unset | Explicit decision model; configuring it does not enable requests. |
| `skills.decisions.selection` | `false` | Allow remote reranking of a bounded local shortlist. |
| `skills.decisions.preview` | `false` | Enable the preview decision feature. |
| `skills.decisions.remotePreview` | `false` | Additional consent to send typed text before submission. |
| `skills.decisions.learning` | `false` | Allow eligible decision-model draft extraction. |
| `skills.decisions.compaction` | `false` | Allow eligible decision-model compaction. |
| `skills.decisions.timeoutMs` | Unset | Optional request deadline; dispatcher limit is 10,000 ms. |

Remote decision requests also require online operation, background calls enabled, an attested execution provider, and the individual feature opt-in. Weka is available only for eligible Autohand AI Cloud decision requests with valid authentication, account model entitlement, and quota. It cannot run as the main coding model. Stored Autohand credentials, a provider display name, or `AUTOHAND_TYPE_AHEAD_MODEL=weka` cannot authorize Weka while execution uses another provider. Ineligible or stale routes fall back to local behavior. Login alone does not enable remote previews or learning.

Native code-mode providers use compact shared workflow instructions and a lossless installed-agent roster. Workspace instructions, permissions and goal evidence rules remain in force. Total input still includes those instructions, session context and the three native tool schemas; the small adaptive skill-discovery section is only one part of that total.

Follow-up questions collect actual user input even with `--yes` or unrestricted mode. Those flags automate approval prompts, not factual answers. A non-interactive session without a response callback reports the question as unanswered and does not imply consent.

### Verified Learning and Recovery

Automatic learning is separate from ordinary skill activation, `/learn` project recommendations, and `agent.autoMemory`. Use `/skills learning status`, `/skills learning on`, or `/skills learning off` to inspect or change the automatic-learning preference. Explicit `/skills learn [outcome-id]` requests a draft from a qualifying completed work outcome while automatic learning remains off.

Automatic drafts require a predeclared `skills.learning.verification` contract with `id`, `inputIds`, `checks`, and `artifacts`. Each check names its `id`, command argument array, frozen input `files`, and optional working directory and timeout. The runtime checks changed artifacts against their prior digests and executes the independent checks. Greetings, cancellations, no-op outcomes, assistant success text, and a clean exit alone are insufficient evidence. Configure real acceptance checks for your workflow; none are inferred from a skill's own claims.

Candidate verification uses a separate `skills.learning.candidateVerification` contract with `id`, `inputIds`, and `checks`. Each candidate command must consume its package through a `{candidate}` argument. Verification is bound to the candidate revision and frozen check inputs; editing either invalidates the evidence. Drafts and upstream packages remain distinct, scoped revisions.

| Command | Purpose |
| --- | --- |
| `/skills learning list` | Inspect scoped drafts and jobs. |
| `/skills inspect <candidate>` | Inspect candidate identity and provenance. |
| `/skills verify <candidate>` | Run configured independent candidate checks. |
| `/skills benefit <candidate> <plan-id>` | Declare the benefit evaluation plan before preference. |
| `/skills prefer <candidate> <plan-id>` | Request preference only when independent benefit evidence qualifies. |
| `/skills rollback <candidate>` | Remove learned preference while retaining package revisions. |
| `/skills exclude <candidate>` | Exclude the candidate from future learning and preference. |
| `/skills forget <candidate>` | Remove learning evidence and queued jobs while retaining package files. |

Preferred promotion requires a benefit evaluator supplied by the embedding host API. The CLI does not include a built-in live held-out evaluation runner; without that evaluator, preference fails closed. Passing candidate checks does not demonstrate improved future task quality. This rollout makes no billed-token savings, statistical task-quality, or learned-transfer claim.

Goal checkpoints retain declared skill pins, intent, artifacts, next action, and evidence across restart. `/goal recover <session-id>` restores an offline goal's conversation and paused state; it does not start work or take ownership from a live session. Inspect recovery with `/goals view` and explicitly use `/goal resume` to continue. Missing pins, changed authorization, and uncertain external side effects require resolution before replaying work.

### Skill Discovery Locations

Skills are discovered from multiple locations, with later sources taking precedence:

| Location                                 | Source ID          | Description                               |
| ---------------------------------------- | ------------------ | ----------------------------------------- |
| `~/.codex/skills/**/SKILL.md`            | `codex-user`       | User-level Codex skills (recursive)       |
| `~/.claude/skills/*/SKILL.md`            | `claude-user`      | User-level Claude skills (one level)      |
| `~/.autohand/skills/**/SKILL.md`         | `autohand-user`    | User-level Autohand skills (recursive)    |
| `<project>/.claude/skills/*/SKILL.md`    | `claude-project`   | Project-level Claude skills (one level)   |
| `<project>/.autohand/skills/**/SKILL.md` | `autohand-project` | Project-level Autohand skills (recursive) |

### Auto-Copy Behavior

Skills discovered from Codex or Claude locations are automatically copied to the corresponding Autohand location:

- `~/.codex/skills/` and `~/.claude/skills/` → `~/.autohand/skills/`
- `<project>/.claude/skills/` → `<project>/.autohand/skills/`

Existing skills in Autohand locations are never overwritten.

### SKILL.md Format

Skills use YAML frontmatter followed by markdown content:

```markdown
---
name: my-skill-name
description: Brief description of the skill
license: MIT
compatibility: Works with Node.js 18+
allowed-tools: read_file write_file run_command
metadata:
  author: your-name
  version: "1.0.0"
---

# My Skill

Detailed instructions for the AI agent...
```

| Field           | Required | Max Length | Description                                |
| --------------- | -------- | ---------- | ------------------------------------------ |
| `name`          | Yes      | 64 chars   | Lowercase alphanumeric with hyphens only   |
| `description`   | Yes      | 1024 chars | Brief description of the skill             |
| `license`       | No       | -          | License identifier (e.g., MIT, Apache-2.0) |
| `compatibility` | No       | 500 chars  | Compatibility notes                        |
| `allowed-tools` | No       | -          | Space-delimited list of allowed tools      |
| `metadata`      | No       | -          | Additional key-value metadata              |

### Input Prefixes

Autohand supports special prefixes in the input prompt:

| Prefix | Description                    | Example                            |
| ------ | ------------------------------ | ---------------------------------- |
| `/`    | Slash commands                 | `/help`, `/model`, `/quit`, `/exit` |
| `@`    | File mentions (autocomplete)   | `@src/index.ts`                    |
| `$`    | Skill mentions (autocomplete)  | `$frontend-design`, `$code-review` |
| `!`    | Run terminal commands directly | `! git status`, `! ls -la`         |

**Skill Mentions (`$`):**

- Type `$` followed by characters to see available skills with autocomplete
- Tab accepts the top suggestion (e.g., `$frontend-design`)
- Skills are discovered from `~/.autohand/skills/` and `<project>/.autohand/skills/`
- Activated skills provide special instructions; adaptive mode attaches pinned packets in task context with request-scoped receipts
- Preview panel shows skill metadata (name, description, activation state)

**Shell Commands (`!`):**

- Commands run in your current working directory
- Output displays directly in terminal
- Does not go to the LLM
- 30 second timeout
- Returns to prompt after execution

### Slash Commands

#### `/skills` - Package Manager

| Command                         | Description                                |
| ------------------------------- | ------------------------------------------ |
| `/skills`                       | List all available skills                  |
| `/skills use <name>`            | Activate a skill for the current session   |
| `/skills deactivate <name>`     | Deactivate a skill                         |
| `/skills info <name>`           | Show detailed skill information            |
| `/skills install`               | Browse and install from community registry |
| `/skills install @<slug>`       | Install a community skill by slug          |
| `/skills search <query>`        | Search the community skills registry       |
| `/skills trending`              | Show trending community skills             |
| `/skills remove <slug>`         | Uninstall a community skill                |
| `/skills new`                   | Create a new skill interactively           |
| `/skills feedback <slug> <1-5>` | Rate a community skill                     |

#### `/learn` - LLM-Powered Skill Advisor

| Command         | Description                                                      |
| --------------- | ---------------------------------------------------------------- |
| `/learn`        | Analyze project and recommend skills (quick scan)                |
| `/learn deep`   | Deep-scan project (reads source files) for more targeted results |
| `/learn update` | Re-analyze project and regenerate outdated LLM-generated skills  |

`/learn` uses a two-phase LLM flow:

1. **Phase 1 - Analyze + Rank + Audit**: Scans your project structure, audits installed skills for redundancy/conflicts, and ranks community skills by relevance (0-100).
2. **Phase 2 - Generate** (conditional): If no community skill scores above 60, offers to generate a custom skill tailored to your project.

Generated skills include metadata (`agentskill-source: llm-generated`, `agentskill-project-hash`) so `/learn update` can detect when your codebase changes and regenerate stale skills.

### Auto-Skill Generation (`--auto-skill`)

The `--auto-skill` CLI flag generates skills without the interactive advisor flow:

```bash
autohand --auto-skill
```

This will:

1. Analyze your project structure (package.json, requirements.txt, etc.)
2. Detect languages, frameworks, and patterns
3. Generate 3 relevant skills using LLM
4. Save skills to `<project>/.autohand/skills/`

For a more targeted, interactive experience, use `/learn` inside a session instead.

Detected patterns include:

- **Languages**: TypeScript, JavaScript, Python, Rust, Go
- **Frameworks**: React, Next.js, Vue, Express, Flask, Django
- **Patterns**: CLI tools, testing, monorepo, Docker, CI/CD

---

## Multi-agent Session Limits

`features.multi_agent_v2.max_concurrent_threads_per_session` sets the total number of simultaneous threads in a session, including the main agent. The default is `9`: one main agent plus up to eight subagents. Choose an integer from `1` to `64`. Setting `1` keeps the main agent available and disables delegation.

Open `/settings` → **Teams** → **Session thread limit (main agent included)**, or set it directly:

```text
/settings features.multi_agent_v2.max_concurrent_threads_per_session 4
/settings max_agents 4
```

The non-interactive equivalent is `autohand config set features.multi_agent_v2.max_concurrent_threads_per_session 4`. Settings are persisted in the existing configuration format:

```json
{
  "features": {
    "multi_agent_v2": {
      "max_concurrent_threads_per_session": 4
    }
  }
}
```

```yaml
features:
  multi_agent_v2:
    max_concurrent_threads_per_session: 4
```

```toml
[features.multi_agent_v2]
max_concurrent_threads_per_session = 4
```

`teams.maxTeammates` remains a separate, narrower teammate limit. Raising it does not bypass the session-wide thread budget. Lower limits can reduce simultaneous provider usage, but this setting is not a token or spending cap.

Teammate tools are authorized by the lead session's current tool capabilities, permission rules, and hooks. Headless teammates never silently approve an unresolved interactive request: authorize a specific rule in the lead session or perform that operation in the lead. Existing explicit automatic-approval settings remain subject to policy and hook denials. Missing authorization, a disconnected lead, or a stale task attempt fails closed.

Background processes belong to the teammate task that started them. Failed or cancelled attempts stop their owned processes before reassignment; successful background servers may remain available until teammate shutdown. Shutdown stops all remaining teammate-owned processes without stopping unrelated processes.

Selecting maximum reasoning shows a usage warning when the configured limit is eight or more. At the default, it identifies nine concurrent threads including up to eight subagents and recommends setting `features.multi_agent_v2.max_concurrent_threads_per_session` below eight. Reducing the limit blocks new children once capacity is exhausted; it does not interrupt existing work.

Bare `/agents` in an interactive terminal opens the session command center. It lists saved sessions from every project together with sessions that are open in a running Autohand process, grouped by directory, with status tabs: **Needs you** (a live session waiting for input), **Working** (a live session with a turn in flight), **Ready** (live and idle) and **Inactive** (saved, not open anywhere). Use `↑`/`↓` or click to select, `Tab`/`Shift+Tab` or click a tab to filter, and `Enter` or a second click to switch this CLI to the selected session, the same way `/resume <id>` does; `Esc` returns to the composer without switching. When the session was saved in a different directory, a working-directory step asks whether to move to the session's directory or stay in the current one; its "Always …" options save the answer to `ui.resumeDirectory`. A session that is open in another process is listed but cannot be opened here; switch to that terminal instead. `/agents --live` shows the heartbeat table instead, and `autohand agents` outside a session is unchanged.

Use `/agents view` to inspect direct and team runs, their live activity, parentage, model/provider, usage, output, and errors. The list updates as workers wait for model responses, read files, search, or run commands. Worker summaries no longer appear on the main screen; `ui.taskListPosition` continues to control ordinary task lists.

Arrow keys select a run, Enter opens details, `m` opens its message editor, and `c` requests cancellation with confirmation. Enter queues a message for that exact worker's next model step; it does not mean the worker has already read it. Escape closes the message editor or returns from details/confirmation to the list; unsent drafts are discarded, but submitted messages are not recalled. Escape from the list restores the main composer and its draft. Finished, stopping, and unavailable workers cannot receive new messages. `/squad view` displays the native daemon's recorded runs for this workspace; these are independent, read-only sessions with their own budgets, not children charged against this CLI session's limit.

Run details distinguish the execution workspace, original user request (when available), and delegated task. New workers use the currently selected workspace, including worktrees; nested workers and queued team tasks retain the initiating request and its constraints. Queued team tasks are bound to the workspace where they were created and remain pending when no matching worker is available; `task_get` includes that workspace. Finish or stop existing workers before switching workspaces. New workers cannot start while a workspace switch is in progress. `/agents definitions` uses the active session configuration, and `/squad view` follows the selected workspace.

Workers receive a bounded set of saved project lessons from `<selected workspace>/.autohand/memory`. Lessons are reference data to verify against the current task, not instructions that override it. An authorized worker with `save_memory` can save a concise, evidence-backed lesson with `level="project"`; read-only workers and workers without that tool report lesson candidates to the lead. Worker tool allowlists are not expanded, and raw responses, logs, credentials, and speculative conclusions are not automatically stored. Bare mode disables project-memory bootstrap; `agent.autoMemory=false` does not authorize automatic lesson saving.

For the evidence-driven review, cleanup, and testing commands, see [Lifecycle workflows](guides/lifecycle-workflows.md).

---

## API Settings

Backend API configuration for team features.

```json
{
  "api": {
    "baseUrl": "https://api.autohand.ai",
    "companySecret": "sk-team-xxx"
  }
}
```

| Field           | Type   | Default                   | Description                             |
| --------------- | ------ | ------------------------- | --------------------------------------- |
| `baseUrl`       | string | `https://api.autohand.ai` | API endpoint                            |
| `companySecret` | string | -                         | Team/company secret for shared features |

`api.baseUrl` must point to the Autohand control-plane API, not the Autohand website. Saved
`*.autohand-web.pages.dev` website deployment URLs are repaired to the canonical API during
config loading. Explicit `AUTOHAND_API_URL` overrides remain unchanged for development and
staging environments.

Can also be set via environment variables:

- `AUTOHAND_API_URL` → `api.baseUrl`
- `AUTOHAND_SECRET` → `api.companySecret`

---

## Authentication Settings

Authentication and user session configuration.

```json
{
  "auth": {
    "token": "your-auth-token",
    "user": {
      "id": "user-id",
      "email": "user@example.com",
      "name": "User Name",
      "avatar": "https://example.com/avatar.png"
    },
    "expiresAt": "2025-12-31T23:59:59Z"
  }
}
```

| Field         | Type   | Default | Description                                  |
| ------------- | ------ | ------- | -------------------------------------------- |
| `token`       | string | -       | Authentication token for API access          |
| `user`        | object | -       | Authenticated user information               |
| `user.id`     | string | -       | User ID                                      |
| `user.email`  | string | -       | User email address                           |
| `user.name`   | string | -       | User display name                            |
| `user.avatar` | string | -       | User avatar URL (optional)                   |
| `expiresAt`   | string | -       | Token expiration timestamp (ISO 8601 format) |

---

## Community Skills Settings

Configuration for community skills discovery and management.

```json
{
  "communitySkills": {
    "enabled": true,
    "showSuggestionsOnStartup": true,
    "autoBackup": true
  }
}
```

| Field                      | Type    | Default | Description                                                   |
| -------------------------- | ------- | ------- | ------------------------------------------------------------- |
| `enabled`                  | boolean | `true`  | Enable community skills features                              |
| `showSuggestionsOnStartup` | boolean | `true`  | Show skill suggestions on startup when no vendor skills exist |
| `autoBackup`               | boolean | `true`  | Automatically backup discovered vendor skills to API          |

---

## Share Settings

Configuration for session sharing via `/share` command. Sessions are hosted at [autohand.link](https://autohand.link).

```json
{
  "share": {
    "enabled": true
  }
}
```

| Field     | Type    | Default | Description                         |
| --------- | ------- | ------- | ----------------------------------- |
| `enabled` | boolean | `true`  | Enable/disable the `/share` command |

### YAML Format

```yaml
share:
  enabled: true
```

### Disabling Session Sharing

If you want to disable session sharing for security or privacy reasons:

```json
{
  "share": {
    "enabled": false
  }
}
```

When disabled, running `/share` will display:

```
Session sharing is disabled.
To enable, set share.enabled: true in your config file.
```

---

## Settings Sync

Autohand can sync your configuration across devices for logged-in users. Background sync is off by default and requires explicit opt-in. Settings are stored securely in Cloudflare R2 and encrypted before upload.

```json
{
  "sync": {
    "enabled": true,
    "interval": 300000,
    "exclude": [],
    "includeTelemetry": false,
    "includeFeedback": false
  }
}
```

| Field              | Type     | Default         | Description                                        |
| ------------------ | -------- | --------------- | -------------------------------------------------- |
| `enabled`          | boolean  | `false`         | Enable/disable settings sync                       |
| `interval`         | number   | `300000`        | Sync interval in milliseconds (default: 5 minutes) |
| `exclude`          | string[] | `[]`            | Glob patterns to exclude from sync                 |
| `includeTelemetry` | boolean  | `false`         | Sync telemetry data (requires user consent)        |
| `includeFeedback`  | boolean  | `false`         | Sync feedback data (requires user consent)         |
| `sessionsBudgetMb` | number | `100` | Session-history budget in MiB, capped at `1024`; complete sessions are selected within the budget |

Open `/status` or `/sync` to inspect state and sync actions. Press Esc to return to the conversation. These panels retain visible output when launched through `bun run dev`, including after a renderer handoff.

Use `/sync on` to enable background sync in the current process and save the preference. `/sync off` immediately cancels the timer and pending sync work before saving the disabled preference. Turning sync back on starts it again in the same process.

A normal sync can continue transferring healthy settings when a remote saved-session object returns HTTP 404. It withholds the affected session's requested files, the session index, and uploads for that session; existing local files and the remote manifest records remain intact. The panel retains an incomplete-history warning. This does not recover missing cloud bytes or establish that the conversation was downloaded successfully. Retry from a device that still has the complete session, or restore its backup. Force operations, missing download URLs, non-session 404s, authentication failures, and other download failures remain errors. Session downloads are staged privately on disk with bounded storage before publication. Other sync roots have a 100 MiB budget; the aggregate limit is 2 GiB and 5,000 manifest files.

### CLI Flag

```bash
# Disable sync for this session
autohand --sync-settings=false

# Explicitly enable sync for this session
autohand --sync-settings
```

### What Gets Synced

When sync is enabled, these items are included by default:

- **Configuration** (`config.json`) - API keys are encrypted before upload
- **Custom agents** (`agents/`)
- **Community skills** (`community-skills/`)
- **User hooks** (`hooks/`)
- **Memory** (`memory/`)
- **Project knowledge** (`projects/`)
- **Session history** (`sessions/`)
- **Shared content** (`share/`)
- **Custom skills** (`skills/`)

### What Doesn't Sync (By Default)

- **Device ID** (`device-id`) - Unique per device
- **Error logs** (`error.log`) - Local only
- **Version cache** (`version-*.json`) - Local cache files

### Consent-Based Sync

These items require explicit opt-in in your config:

- **Telemetry data** - Set `sync.includeTelemetry: true` to sync
- **Feedback data** - Set `sync.includeFeedback: true` to sync

```json
{
  "sync": {
    "enabled": true,
    "includeTelemetry": true,
    "includeFeedback": true
  }
}
```

### Conflict Resolution

Memory history is handled differently from ordinary files. The canonical
`memory/events/LOG.jsonl` histories are merged by event ID and the merged log is
uploaded again; one device never replaces another device's memory history with
cloud-wins semantics. Compatibility JSON files remain syncable materialized
views. Locks and `memory/derived/` summary caches never sync.

The same canonical project log records privacy-safe skill and slash-command
usage so future sessions can recognize frequently useful project workflows.
These events contain capability name/source, user-or-agent origin, outcome, and
timestamp only. Slash-command arguments, output, and skill bodies are not
persisted. Learned slash commands can be suggested but are never automatically
executed.

For ordinary file conflicts (the same non-memory-log file modified on multiple
devices), the **cloud version wins**. This ensures consistency when logging in
on new devices.

### Security

API keys and other sensitive data in `config.json` are encrypted using your authentication token before upload. They can only be decrypted with your credentials.

Remote file names are accepted only as relative POSIX paths inside the enabled sync categories. Sync rejects directory traversal, absolute or Windows-style paths, duplicate or empty segments, and destinations redirected outside an enabled root by symbolic links.

The application login token is sent in the `Authorization` header only to transfer URLs on the configured sync API origin. Cross-origin presigned HTTPS URLs never receive that token; insecure or malformed cross-origin URLs are rejected.

**What's encrypted:**

- Fields named `apiKey`
- Fields ending with `Key`, `Token`, `Secret`
- The `password` field

### How It Works

1. **On startup**: If you're logged in, the sync service starts automatically
2. **Every 5 minutes**: Settings are compared with cloud storage
3. **Cloud wins**: Remote changes are downloaded first
4. **Local uploads**: New local changes are uploaded
5. **On exit**: Sync service stops gracefully

### Excluding Files

You can exclude specific files or patterns from sync:

```json
{
  "sync": {
    "enabled": true,
    "exclude": ["custom-local-config.json", "temp/*"]
  }
}
```

### YAML Format

```yaml
sync:
  enabled: true
  interval: 300000
  exclude: []
  includeTelemetry: false
  includeFeedback: false
```

---

## MCP Settings

Configure MCP (Model Context Protocol) servers to extend Autohand with external tools.

The effective runtime list also includes the built-in `autohand-squad` server;
it is not written into this configuration or synced to your account. Set
`AUTOHAND_DISABLE_SQUAD=1` to opt out, or `mcp.enabled: false` to disable all
MCP connections. Bare, offline and no-daemon sessions omit it, as do managed
Squad members with an existing identity-scoped connection. See
[built-in Squad commands and bridge discovery](mcp.md#built-in-autohand-squad).

```json
{
  "mcp": {
    "enabled": true,
    "servers": [
      {
        "name": "filesystem",
        "transport": "stdio",
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
        "env": {},
        "autoConnect": true
      },
      {
        "name": "context7",
        "transport": "http",
        "url": "https://mcp.context7.com/mcp",
        "headers": {
          "CONTEXT7_API_KEY": "ctx7sk-your-api-key"
        },
        "autoConnect": true
      }
    ]
  }
}
```

### `mcp.enabled`

- **Type**: `boolean`
- **Default**: `true`
- **Description**: Enable or disable all MCP support. When `false`, no servers are connected at startup and MCP tools are unavailable.

### `mcp.servers`

- **Type**: `McpServerConfigEntry[]`
- **Default**: `[]`
- **Description**: Array of MCP server configurations.

### Server Entry Fields

| Field          | Type                                | Required       | Default            | Description                                                   |
| -------------- | ----------------------------------- | -------------- | ------------------ | ------------------------------------------------------------- |
| `name`         | `string`                            | Yes            | -                  | Unique server identifier                                      |
| `transport`    | `"stdio"` \| `"sse"` \| `"http"`    | Yes            | -                  | Transport type                                                |
| `command`      | `string`                            | Yes (stdio)    | -                  | Command to start the server process                           |
| `args`         | `string[]`                          | No             | `[]`               | Arguments for the command                                     |
| `stdioFraming` | `"content-length"` \| `"newline"`      | No             | Auto-detect         | JSON-RPC framing for stdio servers                            |
| `url`          | `string`                            | Yes (sse/http) | -                  | Server endpoint URL                                           |
| `headers`      | `Record<string, string>`            | No             | `{}`               | Custom HTTP headers for http/sse transport (e.g. auth tokens) |
| `env`          | `Record<string, string>`            | No             | `{}`               | Environment variables passed to the server                    |
| `autoConnect`  | `boolean`                           | No             | `true`             | Whether to auto-connect on startup                            |
| `localOnly`    | `boolean`                           | No             | `false`            | Keep the server on this device; do not publish it to the account control plane |

> Servers connect asynchronously in the background during startup without blocking the prompt. Use `/mcp` to manage servers interactively, or `/mcp add` to browse the community registry or add custom servers.

> For full MCP documentation, see [docs/mcp.md](mcp.md).

---

## Hooks Settings

Configuration for lifecycle hooks that run shell commands on agent events. Open `/hooks` to browse all events and create a workspace-scoped script in plain English, or `/hooks manage` for manual controls. Autohand AI also exposes `list_hooks`, `create_hook`, and `set_hook_enabled`. See [Hooks Documentation](./hooks.md) for the workflow, plugin counts, approval behavior, and script storage.

```json
{
  "hooks": {
    "enabled": true,
    "hooks": [
      {
        "event": "pre-tool",
        "command": "echo \"Running tool: $HOOK_TOOL\" >> ~/.autohand/hooks.log",
        "description": "Log all tool executions",
        "enabled": true
      },
      {
        "event": "file-modified",
        "command": "./scripts/on-file-change.sh",
        "description": "Custom file change handler",
        "filter": { "path": ["src/**/*.ts"] }
      },
      {
        "event": "stop",
        "command": "printf '%s\\n' \"$HOOK_TOKENS\" >> token-usage.log",
        "description": "Track token usage",
        "async": true
      }
    ]
  }
}
```

### `hooks`

| Field     | Type    | Default | Description                       |
| --------- | ------- | ------- | --------------------------------- |
| `enabled` | boolean | `true`  | Enable/disable all hooks globally |
| `hooks`   | array   | `[]`    | Array of hook definitions         |

### Hook Definition

| Field         | Type    | Required | Default | Description                      |
| ------------- | ------- | -------- | ------- | -------------------------------- |
| `event`       | string  | Yes      | -       | Event to hook into               |
| `command`     | string  | Yes      | -       | Shell command to execute         |
| `description` | string  | No       | -       | Description for `/hooks` display |
| `enabled`     | boolean | No       | `true`  | Whether hook is active           |
| `timeout`     | number  | No       | `5000`  | Timeout in milliseconds          |
| `async`       | boolean | No       | `false` | Run without blocking             |
| `matcher`     | string  | No       | -       | Regular expression for the event's tool name, session type, notification type, or other supported context |
| `filter`      | object  | No       | -       | Filter by tool or path           |
| `importedFrom` | object | No       | -       | Import-generated source metadata used for compatibility, workspace scope, and deduplication |

`filter.tool` accepts an array of Autohand tool names, and `filter.path` accepts an array of path globs. Imported hooks also apply their source event's matching rules and success/failure filters. See [Matchers](./hooks.md#matcher-regex-filtering) for event-specific matching.

### Legacy Shape and Template Variables

The original event-keyed shape is still accepted: any key under `hooks` other than `enabled` and `hooks` is treated as an event name whose value is a command string, an array of command strings, or an array of definition objects. Legacy names such as `on_file_change`, `before_tool_call`, and `on_session_end` map onto the lifecycle events, and `{{file}}`-style placeholders in any command are replaced before it runs. See [Legacy Event Names, Config Shape, and Template Variables](./hooks.md#legacy-event-names-config-shape-and-template-variables).

```json
{
  "hooks": {
    "on_file_change": ["eslint {{file}} --fix"]
  }
}
```

### Imported Hook Metadata

The import feature writes `importedFrom` on each imported definition. Keep this metadata when editing a definition: it selects the source payload adapter and preserves project scope and duplicate detection.

| Field | Type | Description |
| --- | --- | --- |
| `id` | string | Generated identifier used to skip unchanged definitions on repeat imports |
| `source` | string | `claude`, `codex`, `cursor`, or `grok` |
| `event` | string | Original source event name, such as `PreToolUse` or `preToolUse` |
| `configPath` | string | Path of the source configuration file |
| `workspaceRoot` | string, optional | Restricts a project hook to its original workspace |
| `workingDirectory` | string, optional | Retains a source-specific working directory, including Cursor user hooks |

### Hook Events

| Event           | When Fired                            |
| --------------- | ------------------------------------- |
| `pre-tool`      | Before any tool executes              |
| `post-tool`     | After tool completes                  |
| `file-modified` | When file is created/modified/deleted |
| `pre-prompt`    | Before prompt preparation and model calls in interactive, command, ACP, and JSON-RPC turns |
| `stop`         | After the agent finishes a turn, including configured ACP stop hooks |
| `post-response` | Backward-compatible alias for `stop` |
| `session-start` | When a session starts, resumes, or is cleared |
| `session-end`   | When a session ends |
| `pre-clear`     | Before memory extraction on `/clear` or `/new` |
| `permission-request` | Before a permission prompt |
| `notification` | When a notification is sent to the user |
| `session-error` | When error occurs                     |
| `rate-limit`    | When a rate limit ends the turn       |
| `mode-change`   | When permission mode changes, with previous and current modes |
| `pre-learn`     | Before a learn operation, including `/learn` analysis |
| `post-learn`    | After a learn operation, with its success state |
| `autoresearch:decision` | When an experiment decision is persisted |
| `autoresearch:replay` | When an isolated candidate replay completes |
| `autoresearch:rescore` | When stored measurements are rescored |
| `autoresearch:prune` | When artifact retention is previewed or applied |

This table lists common events and the recent wiring additions. Use `/hooks list` or the [complete event catalog](./hooks.md#hook-events) for all automode, autoresearch, team, review, and context events. Autoresearch decision, replay, rescore, and prune hooks also support matchers.

A `pre-prompt` hook can prevent model work with a JSON `decision` of `deny` or `block`, `continue: false`, or exit code 2. Supported `additionalContext` is added to the conversation. Running prompt hooks can be canceled with Escape in the interactive CLI or through protocol cancellation. See [control flow responses](./hooks.md#control-flow-responses) for response fields and event-specific behavior.

### Environment Variables

When hooks execute, these environment variables are available:

| Variable         | Description                 |
| ---------------- | --------------------------- |
| `HOOK_EVENT`     | Event name                  |
| `HOOK_WORKSPACE` | Workspace root path         |
| `HOOK_TOOL`      | Tool name (tool events)     |
| `HOOK_ARGS`      | JSON-encoded tool args      |
| `HOOK_SUCCESS`   | true/false (post-tool)      |
| `HOOK_PATH`      | File path (file-modified)   |
| `HOOK_TOKENS`    | Tokens used (`stop`) |
| `HOOK_PREVIOUS_MODE` | Previous permission mode (`mode-change`) |
| `HOOK_MODE` | Current permission mode (`mode-change`) |

Hooks also receive JSON on stdin. Mode changes include `previous_mode` and `mode`. See the [complete environment-variable reference](./hooks.md#environment-variables) and source adapter notes for imported hooks.

### Import Hooks from Another Coding Agent

```sh
autohand import claude --categories hooks
autohand import codex --categories hooks
autohand import cursor --categories hooks
autohand import grok --categories hooks
```

Inside a session, use `/import claude --categories hooks` (or another source name). The slash command persists definitions and updates the current hook manager. The standalone CLI respects `--path`, `--config`, and `AUTOHAND_CONFIG`, including JSON, TOML, and YAML destination configs. Use `--dry-run` to scan without writing, or `--all --categories hooks` to restrict an all-source import to hooks.

Imported command hooks are **saved with `enabled: false`**. Review their scripts, then enable selected entries through `/hooks manage`. The global `hooks.enabled` switch still applies. Importing does not execute commands, copy scripts, install dependencies, or inherit another agent's trust approvals. Unchanged repeat imports are skipped and preserve the enabled state of existing definitions.

The importer reads user and current-project configurations for Claude Code, Codex, Cursor, and Grok. Codex supports both `hooks.json` and nested TOML hook definitions; Grok import currently handles hooks only. Project hooks retain their workspace scope. Source timeout values are converted from seconds to Autohand's milliseconds.

Only compatible command hooks are translated. Unsupported source HTTP, prompt/agent, async, and `failClosed` handlers are reported as skipped, along with events that require unavailable behavior such as turn continuation or pre-compaction. Legacy Codex `notify` commands are detected and reported for manual porting because they receive JSON in argv. Source-specific payloads and tool schemas are not fully reproduced.

See [hook import compatibility](./hooks.md#import-hooks-from-another-coding-agent) for source file locations, event mappings, timeout defaults, supported responses, and manual-porting limits.

### Import MCP Servers from Claude Code

```sh
autohand import claude --categories mcp
```

The importer reads user servers from `~/.claude.json`, current-project servers from `projects[<workspace path>].mcpServers` in that file, and project servers from `<workspace>/.mcp.json`. Use `--path <workspace>` when importing for a workspace other than the current directory.

Stdio servers keep their `command`, `args`, and `env`; HTTP and SSE servers keep their `url` and `headers`. User servers are added to the selected user config. Project servers are added to `<workspace>/.autohand/settings.local.json`. Imported servers are saved with `autoConnect: false`, so review them before enabling them. Existing servers with the same name are preserved and reported as skipped (`already exists`).

Environment values and headers are copied as configured. The importer does not print server values, and imported servers stay on this device instead of being published to the account control plane.

---

## Chrome Extension Settings

Control the Autohand Chrome extension integration. See the full guide at [Autohand in Chrome](./autohand-in-chrome.md).

```json
{
  "chrome": {
    "extensionId": "your-extension-id",
    "enabledByDefault": false,
    "browser": "auto",
    "userDataDir": "/path/to/chrome/user-data",
    "profileDirectory": "Default",
    "installUrl": "https://autohand.ai/chrome"
  }
}
```

| Key                | Type      | Default  | Description                                                               |
| ------------------ | --------- | -------- | ------------------------------------------------------------------------- |
| `extensionId`      | `string`  | —        | Installed Chrome extension ID for direct handoff                          |
| `enabledByDefault` | `boolean` | `false`  | Start browser bridge automatically with the CLI                           |
| `browser`          | `string`  | `"auto"` | Preferred Chromium browser: `auto`, `chrome`, `chromium`, `brave`, `edge` |
| `userDataDir`      | `string`  | —        | Browser user data directory to target the correct profile                 |
| `profileDirectory` | `string`  | —        | Browser profile directory name (e.g., `"Default"`, `"Profile 1"`)         |
| `installUrl`       | `string`  | —        | Fallback URL when the extension ID is not configured                      |

### CLI Flags

```bash
autohand --browser          # Start with browser bridge enabled
autohand --no-browser       # Start with browser bridge disabled
```

### Slash Commands

```
/browser                   # Open browser integration panel
/browser disconnect        # Close the browser bridge connection
```

---

## Dream Settings

Control idle background reflection (`/dream`), which distills durable insights from recent repository activity into memory while the session is idle.

```json
{
  "dream": {
    "enabled": true,
    "idleTimeoutMinutes": 10,
    "maxMemoriesPerDream": 3,
    "scope": "project",
    "provider": "ollama",
    "model": "qwen2.5-coder:7b",
    "maxDreamsPerDay": 5,
    "maxTokensPerDream": 1024,
    "screensaver": true
  }
}
```

| Key                   | Type      | Default     | Description                                                                        |
| --------------------- | --------- | ----------- | ---------------------------------------------------------------------------------- |
| `enabled`             | `boolean` | `true`      | Enable or disable automatic idle background reflection                             |
| `idleTimeoutMinutes`  | `number`  | `10`        | Minutes of inactivity before triggering a dream cycle (finite number >= 1)         |
| `maxMemoriesPerDream` | `number`  | `3`         | Maximum memories saved per dream cycle (integer `1`–`10`)                          |
| `scope`               | `string`  | `"project"` | Memory storage scope for dream insights: `"project"` or `"user"`                   |
| `provider`            | `string`  | —           | Dedicated provider for idle dreaming (non-empty string, e.g. `"ollama"`)           |
| `model`               | `string`  | —           | Dedicated fast/cheap/local model for idle dreaming (non-empty string)              |
| `maxDreamsPerDay`     | `number`  | `5`         | Maximum dream cycles allowed per day (integer `1`–`100`)                           |
| `maxTokensPerDream`   | `number`  | `1024`      | Maximum completion tokens per dream cycle (integer `128`–`4096`)                   |
| `screensaver`         | `boolean` | `true`      | Show the ambient dream screensaver above the composer while idle dreaming is active |

Dream v3 runs parallel reflection lenses, learns project preferences from review actions and user correction signals (`.dream-taste.json`), and consolidates overlapping or stale dream memories automatically. See [Dream documentation](./dream.md) for details.

### CLI Flags

```bash
autohand --dream            # Enable idle background reflection for this session
autohand --dream on         # Explicitly enable idle background reflection
autohand --dream off        # Disable idle background reflection for this session
autohand --no-dream         # Disable idle background reflection for this session
```

Dream mode is automatically disabled when running with `--bare`, `--ephemeral`, or `--no-daemon`.

---

## Complete Example

### JSON Format (`~/.autohand/config.json`)

```json
{
  "provider": "openrouter",
  "openrouter": {
    "apiKey": "sk-or-v1-your-key-here",
    "baseUrl": "https://openrouter.ai/api/v1",
    "model": "your-modelcard-id-here"
  },
  "ollama": {
    "baseUrl": "http://localhost:11434",
    "model": "llama3.2"
  },
  "workspace": {
    "defaultRoot": "~/projects",
    "allowDangerousOps": false
  },
  "ui": {
    "theme": "aurora",
    "autoConfirm": false,
    "showCompletionNotification": true,
    "showThinking": false,
    "terminalBell": true,
    "checkForUpdates": true,
    "updateCheckInterval": 24
  },
  "agent": {
    "maxIterations": 100,
    "enableRequestQueue": true,
    "toolSelectionCache": true,
    "idleLogoutEnabled": true,
    "idleTimeoutMs": 14400000,
    "debug": false
  },
  "permissions": {
    "mode": "interactive",
    "allowList": ["run_command:npm *", "run_command:bun *"],
    "denyList": ["run_command:rm -rf /"],
    "rememberSession": true
  },
  "network": {
    "maxRetries": 3,
    "retryDelay": 1000
  },
  "telemetry": {
    "enabled": false,
    "apiBaseUrl": "https://api.autohand.ai",
    "enableSessionSync": false
  },
  "traces": {
    "enabled": false,
    "cloudSync": false,
    "contentMode": "metadata",
    "discoveryMap": true
  },
  "autoReport": {
    "enabled": true
  },
  "externalAgents": {
    "enabled": false,
    "paths": []
  },
  "api": {
    "baseUrl": "https://api.autohand.ai"
  },
  "auth": {
    "token": "your-auth-token",
    "user": {
      "id": "user-id",
      "email": "user@example.com",
      "name": "User Name"
    }
  },
  "communitySkills": {
    "enabled": true,
    "showSuggestionsOnStartup": true,
    "autoBackup": true
  },
  "share": {
    "enabled": true
  },
  "sync": {
    "enabled": true,
    "interval": 300000,
    "includeTelemetry": false,
    "includeFeedback": false
  }
}
```

### YAML Format (`~/.autohand/config.yaml`)

```yaml
provider: openrouter

openrouter:
  apiKey: sk-or-v1-your-key-here
  baseUrl: https://openrouter.ai/api/v1
  model: your-modelcard-id-here

ollama:
  baseUrl: http://localhost:11434
  model: llama3.2

workspace:
  defaultRoot: ~/projects
  allowDangerousOps: false

ui:
  theme: aurora
  autoConfirm: false
  showCompletionNotification: true
  showThinking: false
  terminalBell: true
  checkForUpdates: true
  updateCheckInterval: 24

agent:
  maxIterations: 100
  enableRequestQueue: true
  toolSelectionCache: true
  idleLogoutEnabled: true
  idleTimeoutMs: 14400000
  debug: false

permissions:
  mode: interactive
  allowList:
    - "run_command:npm *"
    - "run_command:bun *"
  denyList:
    - "run_command:rm -rf /"
  rememberSession: true

network:
  maxRetries: 3
  retryDelay: 1000

telemetry:
  enabled: false
  apiBaseUrl: https://api.autohand.ai
  enableSessionSync: false

traces:
  enabled: false
  cloudSync: false
  contentMode: metadata
  discoveryMap: true

autoReport:
  enabled: true

externalAgents:
  enabled: false
  paths: []

api:
  baseUrl: https://api.autohand.ai

auth:
  token: your-auth-token
  user:
    id: user-id
    email: user@example.com
    name: User Name

communitySkills:
  enabled: true
  showSuggestionsOnStartup: true
  autoBackup: true

share:
  enabled: true

sync:
  enabled: true
  interval: 300000
  includeTelemetry: false
  includeFeedback: false
```

### TOML Format (`~/.autohand/config.toml`)

```toml
provider = "openrouter"

[openrouter]
apiKey = "sk-or-v1-your-key-here"
baseUrl = "https://openrouter.ai/api/v1"
model = "your-modelcard-id-here"

[ollama]
baseUrl = "http://localhost:11434"
model = "llama3.2"

[workspace]
defaultRoot = "~/projects"
allowDangerousOps = false

[ui]
theme = "aurora"
autoConfirm = false
showCompletionNotification = true
showThinking = false
terminalBell = true
checkForUpdates = true
updateCheckInterval = 24

[ui.customThemes.company.vars]
brand = "#7c3aed"
brandSoft = "#a78bfa"

[ui.customThemes.company.colors]
accent = "brand"
borderAccent = "brandSoft"
mdHeading = "brand"

[agent]
maxIterations = 100
enableRequestQueue = true
toolSelectionCache = true
idleLogoutEnabled = true
idleTimeoutMs = 14400000
debug = false

[permissions]
mode = "interactive"
allowList = ["run_command:npm *", "run_command:bun *"]
denyList = ["run_command:rm -rf /"]
rememberSession = true
```

---

## Directory Structure

Autohand stores data in `~/.autohand/` (or `$AUTOHAND_HOME`):

```
~/.autohand/
├── config.json          # Main configuration
├── config.toml          # Alternative TOML config
├── config.yaml          # Alternative YAML config
├── device-id            # Unique device identifier
├── error.log            # Error log
├── feedback.log         # Feedback submissions
├── sessions/            # Session history
├── projects/            # Project knowledge base
├── memory/              # User-level memory
│   ├── events/
│   │   └── LOG.jsonl    # Canonical append-only history
│   ├── derived/
│   │   └── summaries/   # Rebuildable local outline cache
│   ├── index.json       # Rebuildable compatibility index
│   └── <memory-id>.json # Rebuildable latest-state compatibility view
├── commands/            # Custom commands
├── agents/              # Agent definitions
├── tools/               # Custom meta-tools
├── feedback/            # Feedback state
└── telemetry/           # Telemetry data
    ├── queue.json
    └── session-sync-queue.json
```

**Project-level directory** (in your workspace root):

```
<project>/.autohand/
├── config.json          # Shareable project overlay: hooks and mcp only
├── settings.local.json  # Personal overlay: hooks, mcp, permissions, agent, network, telemetry, provider, model (gitignore this)
├── memory/              # Project-specific memory
│   ├── events/
│   │   └── LOG.jsonl    # Canonical append-only project history
│   ├── derived/
│   │   └── summaries/   # Rebuildable local outline cache
│   ├── index.json       # Rebuildable compatibility index
│   └── <memory-id>.json # Rebuildable latest-state compatibility view
├── skills/              # Project-specific skills
└── tools/               # Project-specific meta-tools
```

---

## CLI Flags (Override Config)

These flags override config file settings:

### Core Flags

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `-v, --version`               | Output the current version                                                                     |
| `-p, --prompt [text]`         | Run a single instruction in command mode                                                       |
| `--output-schema <file>`      | Command mode only: the final answer must be one JSON document valid against this JSON Schema file. The answer is validated locally; one repair turn is attempted; the run exits 1 with the violations if it still fails. With `--json local` the result `content` is the canonical JSON text |
| `--path <path>`               | Override workspace root                                                                        |
| `--config <path>`             | Use custom config file                                                                         |
| `--model <model>`             | Override model                                                                                 |
| `--provider <provider>`       | Select the provider for this run or resumed session without changing the saved provider          |
| `--temperature <n>`           | Set sampling temperature (0-1)                                                                  |
| `--thinking [level]`          | Set thinking/reasoning depth (none, normal, extended)                                          |
| `-y, --yes`                   | Auto-confirm prompts                                                                           |
| `--dry-run`                   | Preview without executing                                                                      |
| `-d, --debug`                 | Enable verbose debug output                                                                    |
| `--bare`                      | Minimal explicit mode; also sets `AUTOHAND_CODE_SIMPLE=1` and disables slash commands          |
| `--no-daemon`                 | Disable background services and child processes for this run; retain foreground tools and slash commands |
| `--ephemeral`                 | Keep the run out of session history: no session directory or index entry, no automatic memory extraction, no session sync. Files the agent writes in the workspace are unaffected. Cannot be combined with `--resume` or `--fork` |
| `--profile <name>`            | Layer `profiles.<name>` from the config onto this run; see [Profiles and One-Run Overrides](#profiles-and-one-run-overrides) |
| `--set <key=value>`           | Override one setting for this run by dotted path; repeatable; never saved                       |
| `--answer-only`               | Classified Blueprint answer RPC profile; requires RPC, restricted, and Blueprint context       |
| `--setup-only`                | Scoped Autohand device-auth RPC profile; mutually exclusive with `--answer-only`                |
| `--client-context <context>`  | Typed RPC client context: `vscode`, `chrome`, or `blueprint`                                    |

### Permissions & Safety

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--unrestricted`              | No approval prompts                                                                            |
| `--restricted`                | Deny dangerous operations                                                                      |
| `--plan`                      | Start in read-only plan mode before the first interactive or command prompt                     |
| `--permissions`               | Display current permission settings and exit                                                   |
| `--no-idle-logout`            | Keep authenticated sessions alive past the idle timeout for long-running agents                |
| `--yolo [pattern]`            | Auto-approve tool calls matching pattern (e.g., `allow:read,write` or `deny:delete`)           |
| `--allowed-tools <patterns>`  | Only offer and authorize these tools this run; comma-separated or repeated (e.g. `read_file,run_command(git:*)`). A run-only restriction on top of every configured policy: never saved, never widened by a local or extension allowlist |
| `--disallowed-tools <patterns>` | Never offer or authorize these tools this run. A bare `*` denies every tool, including automatic specialist dispatch. Matched on the tool the model names, before capability mapping, so `delete_path` stays blocked even when unrestricted. Applies to MCP and delegated tools too |
| `--timeout <seconds>`         | Time window for `--yolo` auto-approval; when it ends, the permission settings from before `--yolo` return and normal approval resumes |
| `--max-requests <n>`          | Stop the run after this many model requests, sub-agents included; the turn fails with the limit named and exit code 1 in command mode |
| `--max-tokens <n>`            | Stop the run once reported token usage reaches this total, sub-agents included                  |
| `--max-duration <seconds>`    | Stop the run after this much wall time; checked before each model request                       |

When a noninteractive task needs approval, it stops at the first missing authorization, prints the denied tool names and explicit-consent options to stderr, and exits with status `77`. This applies to delegated agents and automatic specialists; later specialist batches and lead synthesis do not continue after the denial. Grant the intended tool with `--allowed-tools` or use `--yes` only when you intend blanket approval. Tool denial rules, restricted modes, and review boundaries retain precedence. An expired `--yolo --timeout` restores normal prompting even for explicitly selected tools. Existing CI auto-approval recognizes `CI=1`; `CI=true` does not grant consent by itself.

### Git & Worktree

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--worktree [name]`           | Run session in isolated git worktree (optional worktree/branch name)                           |
| `--tmux` | Launch in a dedicated tmux session in the current directory; supports `--worktree` or `--zit` |
| `--zit [intent]`              | Run session in a disposable Zit workspace, recorded as a Zit change on exit (optional intent)  |
| `--no-worktree`               | Disable git worktree isolation in auto-mode                                                    |
| `-c, --continue` | Resume the latest session in this folder, including with `-p`; start fresh when none exists |
| `-r, --resume [id]` | Resume by reference, or open the folder picker without an id |
| `--auto-commit`           | Auto-commit changes after completing tasks                                                     |
| `--patch`                     | Generate git patch without applying changes                                                    |
| `--output <file>`             | Output file for patch (used with --patch)                                                      |

When a `--worktree` session ends, Autohand removes its worktree only when there are no uncommitted or untracked files and no commits missing from the original branch. A branch created for that session is also removed; pre-existing branches are retained. Otherwise it prints `Kept worktree <path> (branch <b>) with changes` so you can recover your work. This cleanup applies to interactive, command, patch, RPC and ACP sessions; tmux and Zit behavior is unchanged.

The agent's `exit_worktree` tool follows the same preservation rule and returns to the original workspace. `keep: true` always keeps the worktree. `discard_changes: true` explicitly requests removal with changes and follows the deletion approval policy; the restricted client profile denies it. `keep` takes precedence when both options are set. Cleanup stops safely if Git cannot verify the worktree or original branch.

### Zit Sessions

`--zit` is the counterpart of `--worktree` for repositories shared by several agents through [Zit](https://github.com/autohandai/getzit). Instead of a git worktree and branch, the session runs in a disposable copy of the repository's current Zit state, and its edits are recorded as one Zit change when the session ends.

```bash
# Interactive session; the intent defaults to "Autohand session"
autohand --zit "Add a Usage section to README.md"

# One-shot prompt; the intent defaults to the prompt's first line
autohand --zit -p "Add a short Usage section to README.md" --yes
```

What happens:

1. Autohand requires a git repository and the `zit` CLI (`ZIT_BIN`, an existing `zit` on `PATH`, or the binary included in npm/Bun packages, in that order). The package includes verified Zit binaries for macOS and Linux on ARM64 and x64, so package installs need no separate Rust or Zit setup, even when lifecycle scripts are disabled. Source checkouts can install Zit with `cargo install zit`.
2. If the repository has no Zit graph yet (`refs/zit/current`), it runs `zit init`.
3. It runs `zit materialise --agent autohand --intent <intent>` and uses the printed directory as the session workspace. `ZIT_WORKSPACE` is set to the workspace id, so the agent's `zit claim` and `zit status` commands target it; when `ZIT_BIN` points outside `PATH`, its directory is added to `PATH` for the agent's shell. Zit ignores Autohand's own session state (`.autohand/memory/`, `goals.local.json`, `settings.local.json`, `session-permissions.json`), so it never becomes part of the recorded change.
4. Before any file tool writes (`write_file`, `append_file`, `apply_patch`, `search_replace`, `multi_file_edit`, `notebook_edit`, `format_file`, `delete_path`, `rename_path`, `copy_path`, `git_apply_patch`, `git_checkout <path>`, dependency edits to `package.json`), Autohand claims what the tool changes, once per resource per session. For an edit to an existing file it writes the new content to a temporary file and asks Zit which resources the edit changes (`zit claim --workspace <id> --edit <path> --content <file> --dry-run --json`), then claims those it does not already hold: the changed functions, types and methods, imports, module-level code (`path#`) or Markdown sections, as Zit indexes them; files Zit cannot parse are claimed whole. New files, deletes, renames, copies and patches claim the whole file (`zit claim --workspace <id> <path>`). A claim on one function or section does not conflict with another agent's work on a different one in the same file. With a Zit that predates `claim --edit`, Autohand falls back to its own Markdown section diff and claims other files whole. If Zit refuses, the tool writes nothing and returns Zit's refusal, naming the holder, with "Another agent holds this. Pick other work or stop." If `zit` fails for another reason, the tool also writes nothing and returns the error.
5. Shell commands that edit files cannot be intercepted reliably, so for those the agent is only told to run `zit claim <path>` (or `path#Symbol`, `path#Section heading`) itself. It is also told to pick other work if a claim is refused, and never to commit.
6. When the session ends (normal exit, `SIGINT` or `SIGTERM`), Autohand runs `zit record --workspace <id> --dispose` once, with the agent's final response as the summary (trimmed to the last 8000 characters). It prints `zit: recorded <change>` or `zit: nothing to record` on stderr.

Inspect the result with `zit status` and `zit show <change>`; accepting the change into the current state is left to you (`zit accept`).

`--zit` cannot be combined with `--worktree`, `--patch`, `--mode rpc|acp`, or a standalone `--auto-mode` loop.

`--tmux` uses the current directory by default, including directories outside Git repositories. Workspace isolation is optional:

```bash
autohand --tmux
autohand --tmux --worktree my-task
autohand --tmux --zit
```

Use `--worktree` or `--zit` when isolation is needed; `--tmux --no-worktree` is also supported.


### Auto-Mode

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--auto-mode [prompt]`        | Enable interactive auto-mode, or start a standalone loop with an inline task                   |
| `--max-iterations <n>`        | Max auto-mode iterations (default: 50)                                                         |
| `--completion-promise <text>` | Completion marker text (default: "DONE")                                                       |
| `--checkpoint-interval <n>`   | Git commit every N iterations (default: 5)                                                     |
| `--max-runtime <m>`           | Max runtime in minutes (default: 120)                                                          |
| `--interactive-on-complete`   | After auto-mode ends, hand off directly to interactive mode (TTY only)                         |

### Skills & Learning

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--auto-skill`                | Auto-generate skills based on project analysis (see also `/learn` for interactive advisor)     |
| `--learn`                     | Run `/learn` skill advisor non-interactively (analyze and install recommended skills)          |
| `--learn-update`              | Re-analyze project and regenerate outdated LLM-generated skills non-interactively              |
| `--skill-install [name]`      | Install a community skill (opens browser if no name provided)                                  |
| `--project`                   | Install skill to project level (with --skill-install)                                          |

Claude imports count both flat skill files and folders containing `SKILL.md`. Default `~/.claude/skills/<name>/` packages are discovered in place and reported as skipped, avoiding duplicate copies. Folder skills from an alternate `CLAUDE_CONFIG_DIR` or importer `sourceHome` are copied with their scripts and resources to `skills/imported-claude/`; existing imported packages are retained. Imports stage the complete package outside skill discovery before publication, and a resource-copy failure leaves the package available for a later retry. Global `--dry-run` and the import command's `--dry-run` both preview without copying files.

### Authentication & Account

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--login`                     | Sign in to your Autohand account                                                               |
| `--logout`                    | Sign out of your Autohand account                                                              |
| `--sync-settings [bool]`      | Explicitly enable or disable settings sync (default: false)                                   |

### Setup & Info

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--setup`                     | Run the setup wizard to configure or reconfigure Autohand                                      |
| `--about`                     | Show information about Autohand (version, links, contribution info)                            |
| `--feedback`                  | Submit feedback to the Autohand team                                                           |
| `--settings`                  | Configure Autohand settings (same as `/settings` in interactive mode)                          |

### Workspace & Directories

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--add-dir <path...>`         | Add additional directories to workspace scope (can be used multiple times)                     |

### Run Modes

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--mode <mode>`               | Run mode: interactive (default), rpc, or acp                                                   |
| `--acp`                       | Shorthand for --mode acp (Agent Client Protocol over stdio)                                    |
| `--teammate-mode <mode>`      | Legacy team display preference; the live team view stays in the lead terminal                  |

To register the native stdio agent in Zed, JetBrains IDEs, JetBrains Air, or another compatible development environment, see the [ACP integration guide](./guides/ACP.md).

### UI & Language

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--display-language <locale>` | Set display language (e.g., en, id, zh-cn, fr, de, ja)                                         |
| `--search-engine <provider>`  | Set web search provider (browser-profile, exa, google, brave, duckduckgo, parallel, keenable)             |
| `--cc, --context-compact`     | Enable context compaction (default: on)                                                        |
| `--no-cc, --no-context-compact` | Disable context compaction                                                                    |

Supported display languages: `en`, `pt-br`, `es`, `ko`, `ja`, `kk` (Kazakh), `ru`, `zh-cn`, `zh-tw`, `fr`, `de`, `it`, `tr`, `pl`, `cs`, `hu`, `hi` and `id`. Autohand picks the language from `--display-language`, then `ui.locale` in the config, then `AUTOHAND_LOCALE`, `LC_ALL`, `LC_MESSAGES` or `LANG` (for example `LANG=kk_KZ.UTF-8` selects Kazakh), then the operating system. Change it any time with `/language`.

### Browser Integration

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--browser`                   | Enable browser integration (same as `/browser`)                                                |
| `--no-browser`                | Disable browser integration                                                                    |

### System Prompt

| Flag                          | Description                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `--sys-prompt <value>`        | Replace entire system prompt (inline string or file path)                                      |
| `--append-sys-prompt <value>` | Append to system prompt (inline string or file path)                                           |
| `--system-prompt <value>`     | Replace entire system prompt (inline string or file path)                                      |
| `--system-prompt-file <path>` | Replace entire system prompt with file contents                                                |
| `--append-system-prompt <value>` | Append to system prompt (inline string or file path)                                        |
| `--append-system-prompt-file <path>` | Append file contents to system prompt                                                  |
| `--mcp-config <path>`         | Load an explicit MCP config file                                                               |
| `--agents <json\|path>`       | Load explicit inline agents JSON or an explicit agents directory                               |
| `--plugin-dir <path>`         | Load an explicit plugin/meta-tool directory                                                    |

### Experiment Switch Commands

| Command                               | Description                                      |
| ------------------------------------- | ------------------------------------------------ |
| `autohand experiments list`              | List local and remote feature ids, source, lifecycle stage, and state |
| `autohand experiments status <feature>`  | Show one feature switch, config path or remote metadata, and state |
| `autohand experiments refresh`           | Download remote feature flags from the Autohand API |
| `autohand experiments enable <feature>`  | Enable a config-backed feature switch            |
| `autohand experiments disable <feature>` | Disable a config-backed feature switch           |

Remote feature flags are fetched from `/v1/feature-flags/evaluate`, cached at `~/.autohand/feature-flags.json`, and refreshed after the API-provided TTL expires. Use `features.environment` to select a remote flag environment and `features.remoteOverrides` for local opt-outs of user-overridable remote flags.


`cli_usage_v2` is an experimental feature switch for the project token activity dashboard shown by `/usage`, `/usage weekly`, and `/usage monthly` (config path `features.cliUsageV2`, default on). Disable it with `autohand experiments disable cli_usage_v2`.

In an interactive terminal, `/usage` opens a dedicated keyboard-driven screen with Overview, Usage, Messages, Extensions, Skills, Sessions, and Traces reports. Tab/Shift+Tab or 1–7 selects a report, left/right selects a chart day, up/down and Page Up/Page Down browse content, and Enter opens session details. Press `r` for 7/30 days, `p` for this project/all local projects, `s` to sort sessions, `R` to refresh, and `?` for help. Escape goes back; Escape at the report level or Ctrl+C closes the screen and restores the composer.

Local reports use session metadata and recorded project capability events. Tokens are provider-reported; missing totals remain unavailable. Message counts include all roles. Historical token/message charts group whole session totals by their last active UTC day, because older metadata does not record daily usage. Extension activity counts recorded extension skill/command activations, not inferred tool calls; the installed extension inventory remains scoped to the current workspace. The report loads up to 1,000 newest indexed sessions and capability-log tails from up to 20 projects (256 KiB per log). Coverage limits and unreadable sources are marked as partial.

Account plan and quotas come from the existing authenticated Autohand API. Local data remains available when the API is unavailable. The Traces report loads ahtraces Work Map aggregates on demand when local trace monitoring and discovery are enabled; it includes outcomes, verification, tool errors, models, reasoning, and workflows. Trace totals remain separate from local session totals to avoid double counting. Opening `/usage` does not enable monitoring or cloud sync.

Use `/usage --text`, `/usage weekly --text`, or `/usage monthly --text` for the existing printable report. Non-interactive/RPC/ACP callers continue receiving text.

### Reset credits

Sign in with `/login`, then run `/credits` or `/resets` to check the selected Autohand account. Each command reads the current balance, the cost per reset and the number of resets that balance covers. Use `/account` to switch accounts. The `AUTOHAND_ACCOUNT_ID` environment variable takes precedence over the saved selection.

Reset credits never expire. The 5-hour, daily and weekly refresh times are shown in local time. Team members without billing access see the shared reset count only when their team enables member resets.

Use `/credits apply` or `/resets apply` in an interactive terminal to review the account and confirm spending 100 credits on your own usage. Cancel is selected by default. Monthly allowances and request rate limits still apply. If the outcome is unclear, run the same command again on the same device and account. It reuses the original request so you only pay once.

`cli_lanes` is an experimental feature switch (config path `features.cliLanes`, boolean, default off, no restart required) for lanes: named background agents opened by asking "open a new lane and …", listed underneath the composer with state, elapsed time and tokens, and reported back to the main conversation when they finish. Enable it with `autohand experiments enable cli_lanes` and disable it with `autohand experiments disable cli_lanes`. Interactive sessions only. See [cli-lanes.md](./cli-lanes.md).

`usage_v2` is the legacy model, provider, context, and usage-limits dashboard plus the enhanced `/status` Usage tab. Enable it with `autohand experiments enable usage_v2`.

`token_usage_status` is an experimental feature switch (config path `features.tokenUsageStatus`, default off) that shows real-time token usage in the working status line — cumulative tokens up (`↑`) and down (`↓`) plus context-window occupancy, e.g. `↑15.7k ↓3.2k · context: 6.0% (15.7k/262.1k)`. The context window is resolved per model across all providers. Enable it with `autohand experiments enable token_usage_status`.

`prompt_caching` is an experimental feature switch (config path `features.promptCaching`, default off) that sends an opaque session-affinity hint on eligible provider requests. The initial candidate is the ChatGPT OAuth Responses transport; standard OpenAI Chat Completions and other providers remain unchanged. Enable it with `autohand experiments enable prompt_caching`. The OAuth transport remains unverified until a current two-turn live probe confirms accepted controls and provider-reported cache usage, so an independent remote kill switch and exact-field fallback remain active.

`automatic_specialists` is an experimental feature switch (config path `features.automaticSpecialists`, default on, restart required after an override) that resolves explicit specialist-team requests before the lead ReAct loop. It renders the selected roster, runs bounded read-only work in parallel, serializes workspace-mutating specialist tasks, and feeds structured results back to the lead. Missing exact catalog matches use one aggregate approval and fail soft to valid local specialists. Disable it with `autohand experiments disable automatic_specialists`. The lead reuses the actual pre-run specialist outcomes for the current turn, including partial and failed outcomes. Every accepted instruction clears that reuse, including commands that skip specialist preparation. This switch never starts or queues `/squad` automatically.

By default, direct mutation tools refuse to overwrite a fully observed regular file whose content changed after its read, including an unstable revision detected while hashing. Read the file again, incorporate the user edit, and retry. New, unread, and partially read files keep their existing default write policy.

The restart-required stateful-read experiments add stricter behavior and are disabled by default:

| Feature | Config path | Behavior |
| --- | --- | --- |
| `read_state_ledger` | `features.readStateLedger` | Persists bounded model-visible file coverage in the active session without changing tool results. |
| `read_state_dedup` | `features.readStateDedup` | Implies the ledger and returns a consume-on-hit stub for an eligible repeated unchanged read. |
| `read_before_write` | `features.readBeforeWrite` | Implies both earlier increments and requires a complete unchanged read before direct tools mutate an existing regular file. |

Enable an increment with `autohand experiments enable <feature>`. With `read_before_write` enabled, partial, clamped, invalid-UTF-8, and stale views never authorize a write. Set `AUTOHAND_DISABLE_STATEFUL_READ=1` for a process-local emergency rollback without changing the stored flags.

---

## Doctor

`autohand doctor` checks the installation in one pass: runtime version and executable, config file and provider (custom and extension providers included), required and optional tools, workspace, terminal support, Autohand account status (startup requires a login whatever the inference provider is), every configured MCP server, and extension diagnostics. Each item is marked ok, warning, or failure, and the exit code is 1 when anything fails. Use `--json` for a structured report, `--skip-mcp` to avoid connecting to servers, and `--path` or `--config` to check another workspace or config file.

---

## Slash Commands

Start directly in planning mode with `autohand --plan`, or generate a one-shot plan with `autohand --plan --prompt "Plan the migration"`. Planning instructions and read-only tool gating apply from the first model request. Interactive plan acceptance requires a user decision even with `--yes` or `--unrestricted`; command and unattended runs leave the plan pending review. Use `/plan off` or Shift+Tab to change modes interactively.

`--plan` conflicts with `--yolo`, `--auto-mode`, and `--auto-commit`. It does not change the `--mode rpc|acp` transport selector.

Type `/` in the REPL to browse commands with Up/Down. The menu scrolls through every available match and wraps at either end. Type more letters to filter the list, then use Tab to accept the highlighted command. The same navigation works for subcommands such as `/skills `.

### Session Management

From the shell, `autohand resume` opens a picker scoped to the current working directory. Use `--path <path>` to select another workspace, `--all` to browse every project, or `--last` to resume the most recently active session. `--last --all` selects the most recently active session across projects. Older metadata without a valid activity timestamp falls back to creation time.

The composer is editable while managers and saved history load, including when request queueing is disabled. Drafts survive restoration. If you submit before restoration finishes, that instruction waits and then runs once with the restored conversation; opening a saved session alone does not submit work. Saved goals still require explicit resumption.

`autohand resume <reference>` accepts a saved session name (set with `/rename` or `--rename`, matched case-insensitively), a full session ID, a unique ID prefix, or a saved session directory/file. A name wins over an ID prefix. Ambiguous or missing references exit with an error, and a name shared by several sessions lists their ID prefixes. Explicit references cannot be combined with `--last` or `--all`. `--config`, `--model`, and `--offline` remain available. `-c` continues the latest session; use `--auto-commit` for automatic commits.

Restored sessions become ready for input without repeating fresh-session initialization. Configured MCP servers connect in the background; a slow or failed server does not prevent the restored composer from accepting input.

The picker loads twenty sessions per page and provides **More sessions** and **Previous sessions** navigation. Escape or Ctrl+C cancels without starting an agent. Non-interactive invocations require `--last` or an explicit reference when saved sessions exist. Empty history exits successfully without starting a session.

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/quit`       | Exit the current session                              |
| `/exit`       | Exit the current session                              |
| `/new`        | Archive current session and start a fresh session ID   |
| `/clear`      | Compact context and retain a resumable session handoff |
| `/session`    | Show current session details                          |
| `/sessions`   | List past sessions                                    |
| `/resume`     | Resume a previous session                             |
| `/history`    | Browse session history with pagination                |
| `/undo`       | Restore agent file changes from the last turn and remove it |
| `/export`     | Export session to markdown/JSON/HTML                  |
| `/share`      | Share current session                                 |
| `/status`     | Show session status and the signed-in Autohand plan   |
| `/usage`      | Explore usage, sessions, skills, extensions, and trace insights |
| `/upgrade`    | Open the console to upgrade your Autohand plan        |

`/undo` restores every recorded agent file mutation from the last turn, newest first, then removes that turn. It stops on the first unsafe restore and keeps the turn. It never resets or cleans the Git worktree. Shell command changes are not undone. A restored conversation without an in-memory file journal is kept.

`/export` redacts credentials in messages, tool arguments and tool output before producing Markdown, JSON or HTML. It prints `Secrets redacted: N` and the saved path. Bare filenames are stored in `~/.autohand/exports/` (or `$AUTOHAND_HOME/exports/`); absolute and `./`-prefixed paths choose an explicit destination.

`--auto-commit` captures repository status and content hashes before agent editing. Pre-existing staged, unstaged and untracked changes are listed as `left uncommitted (yours)` and excluded, including an initially dirty file edited again by the agent. Commits preserve unrelated staging. A missing baseline disables automatic commits; `-c` remains the same option.

Node builds install an environment proxy dispatcher at startup when `HTTPS_PROXY` or `HTTP_PROXY` is set. `NO_PROXY` bypasses matching hosts; lowercase variables take precedence. Bun binaries use their native proxy support. Use `NODE_EXTRA_CA_CERTS` for a corporate CA bundle.

### Model & Provider

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/model`      | Switch or configure LLM model                         |
| `/cc`         | Compact context manually                              |

### Project Setup

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/init`       | Create `AGENTS.md` file in current directory          |
| `/setup`      | Run the setup wizard to configure Autohand            |
| `/add-dir`    | Add directories to workspace scope                    |

### Agents & Teams

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/agents`     | Open the session command center: saved and live sessions grouped by directory; Enter switches to one |
| `/agents --live` | Watch live Autohand session heartbeats               |
| `/agents definitions` | List installed sub-agent definitions          |
| `/agents view` | Inspect direct and team runs                          |
| `/agents provider [agent]` | Choose and confirm the provider/model default for new teammates, or an override for one sub-agent definition |
| `/agents-new` | Create a new agent via wizard                         |
| `/squad`      | Open the Autohand Squad app (installs it if missing); subcommands manage the runtime |
| `/team`       | Manage team for parallel work                         |
| `/tasks`      | Manage tasks in team                                  |
| `/message`    | Send message to teammate                              |

### Skills

| Command          | Description                                        |
| ---------------- | -------------------------------------------------- |
| `/skills`        | List and manage skills                             |
| `/skills-new`    | Create new skill                                   |
| `/learn`         | Learn and install recommended skills               |

### Memory & Settings

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/memory`     | List memory; `outline`, `zoom`, `forget`, `rebuild`, or `delete` |
| `/memories`   | Toggle `agent.useMemories` ("Use memories") and `agent.autoMemory` ("Generate memories"), or reset local memory files |
| `/settings`   | Configure Autohand settings                           |
| `/statusline` | Configure composer status-line fields                 |
| `/statusbar` | Configure status-bar sections and classic or two-line layout |
| `/experiments` | Toggle experimental feature switches                  |
| `/sync`       | Sync settings across devices                          |
| `/import`     | Import sessions, settings, MCP, memory, skills, and hooks from supported agents |

### Permissions & Hooks

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/permissions`| Manage tool permissions                               |
| `/hooks`      | Manage lifecycle hooks                                |

### Authentication

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/login`      | Authenticate with Autohand API                        |
| `/logout`     | Log out of Autohand account                           |

### Tools & Utilities

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/search`     | Search the web                                        |
| `/formatters` | List available code formatters                        |
| `/lint`       | List available code linters                          |
| `/completion` | Generate shell completion scripts                     |
| `/plan`       | Create implementation plan                            |
| `/review`     | Perform code review                                   |
| `/pr-review`  | Review a pull request                                 |

### IDE Integration

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/ide`        | Detect and connect to running IDEs                    |

### MCP (Model Context Protocol)

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/mcp`        | Interactive MCP server manager                        |

### Automation

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/automode`   | Start autonomous coding mode                          |
| `/repeat`     | Schedule recurring jobs                               |
| `/yolo`       | Toggle yolo mode (auto-approve tools)                 |

### Browser Integration

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/browser`    | Enable browser integration                            |

### UI & Display

| Command       | Description                                           |
| ------------- | ----------------------------------------------------- |
| `/help`       | Display available slash commands and tips             |
| `/about`      | Show information about Autohand                       |
| `/theme`      | Change color theme                                    |
| `/language`   | Change display language                               |
| `/feedback`   | Send feedback to the Autohand team                    |
| `/bug`        | File a bug report (alias: `/bug-report`)              |
| `/whatsnew`   | View and dismiss active CLI announcements             |

---

Published CLI announcements are mandatory per-item notices rather than a configurable channel. The highest-priority active item appears above the composer and cached notices may also appear in the interactive launch output. Press `Ctrl+X` to dismiss the visible item or use `/whatsnew` to review all active items. `--offline` skips announcement network requests while continuing to render the last successful cache.

On the Autohand AI provider, the same line also warns about your account's quota. When a quota window (5-hour, 24-hour, weekly or monthly) reaches 75%, 90%, 95% or 100% of its limit, the line shows how much is used or left, when the window resets in your time zone (`TZ` when set, otherwise the system zone), and `/upgrade` (or `/usage` on team and enterprise plans). For example: `You've used 75% of your weekly limit · resets Nov 28 at 10pm (Pacific/Auckland) · /upgrade for more usage`. 75% is shown in the warning colour and 90% and above in the error colour. Each threshold is announced once per window, across all sessions, and recorded in `~/.autohand/usage-notices.json`; a new window starts the count again. `Ctrl+X` dismisses the warning. From 50% the footer also shows the busiest window beside the provider, for example `7d 75%`. The numbers come from the account entitlement the CLI already refreshes every 30 seconds and at the start of each turn; other providers show neither the warning nor the meter.

## System Prompt Customization

Autohand allows you to customize the system prompt used by the AI agent. This is useful for specialized workflows, custom instructions, or integration with other systems.

### CLI Flags

| Flag                          | Description                                 |
| ----------------------------- | ------------------------------------------- |
| `--sys-prompt <value>`        | Replace the entire system prompt            |
| `--append-sys-prompt <value>` | Append content to the default system prompt |

Both flags accept either:

- **Inline string**: Direct text content
- **File path**: Path to a file containing the prompt (auto-detected)

### File Path Detection

A value is treated as a file path if it:

- Starts with `./`, `../`, `/`, or `~/`
- Starts with a Windows drive letter (e.g., `C:\`)
- Ends with `.txt`, `.md`, or `.prompt`
- Contains path separators without spaces

Otherwise, it's treated as an inline string.

### `--sys-prompt` (Complete Replacement)

When provided, this **completely replaces** the default system prompt. The agent will NOT load:

- Default Autohand instructions
- AGENTS.md project instructions
- User/project memories
- Active skills

```bash
# Inline string
autohand --sys-prompt "You are a Python expert. Be concise." --prompt "Write hello world"

# From file
autohand --sys-prompt ./custom-prompt.txt --prompt "Explain this code"

# Home directory
autohand --sys-prompt ~/.autohand/prompts/python-expert.md --prompt "Debug this function"
```

**Example custom prompt file (`custom-prompt.txt`):**

```
You are a specialized Python debugging assistant.

Rules:
- Focus only on Python code
- Always explain the root cause
- Suggest fixes with code examples
- Be concise and direct
```

### `--append-sys-prompt` (Add to Default)

When provided, this **appends** content to the full default system prompt. The agent will still load:

- Default Autohand instructions
- AGENTS.md project instructions
- User/project memories
- Active skills

The appended content is added at the very end.

```bash
# Inline string
autohand --append-sys-prompt "Always use TypeScript instead of JavaScript" --prompt "Create a function"

# From file
autohand --append-sys-prompt ./team-guidelines.md --prompt "Add error handling"
```

**Example append file (`team-guidelines.md`):**

```
## Team Guidelines

- Use 2-space indentation
- Prefer functional patterns
- Add JSDoc comments to public APIs
- Run tests before committing
```

### Precedence

When both flags are provided:

1. `--sys-prompt` takes full precedence
2. `--append-sys-prompt` is ignored

```bash
# --append-sys-prompt is ignored in this case
autohand --sys-prompt "Custom only" --append-sys-prompt "This is ignored"
```

### Use Cases

| Use Case                          | Recommended Flag      |
| --------------------------------- | --------------------- |
| Custom agent persona              | `--sys-prompt`        |
| Minimal instructions              | `--sys-prompt`        |
| Add team guidelines               | `--append-sys-prompt` |
| Add project conventions           | `--append-sys-prompt` |
| Integration with external systems | `--sys-prompt`        |
| Specialized debugging             | `--sys-prompt`        |

### Error Handling

| Scenario          | Behavior                 |
| ----------------- | ------------------------ |
| Empty value       | Error                    |
| File not found    | Treated as inline string |
| Empty file        | Error                    |
| File > 1MB        | Error                    |
| Permission denied | Error                    |
| Directory path    | Error                    |

### Examples

```bash
# Python expert mode
autohand --sys-prompt "You are a Python expert. Only write Python code." \
  --prompt "Create a web scraper"

# TypeScript enforcement
autohand --append-sys-prompt "Always use TypeScript, never JavaScript." \
  --prompt "Create a REST API"

# CI/CD integration (non-interactive)
autohand --sys-prompt ./ci-prompt.txt \
  --prompt "Fix the failing tests" \
  --unrestricted \
  --patch

# Custom team workflow
autohand --append-sys-prompt ~/.company/coding-standards.md \
  --prompt "Refactor this module"
```

---

## Multi-Directory Support

Autohand can work with multiple directories beyond the main workspace. This is useful when your project has dependencies, shared libraries, or related projects in different directories.

### CLI Flag

Use `--add-dir` to add additional directories (can be used multiple times):

```bash
# Add a single additional directory
autohand --add-dir /path/to/shared-lib

# Add multiple directories
autohand --add-dir /path/to/lib1 --add-dir /path/to/lib2

# With unrestricted mode (auto-approve writes to all directories)
autohand --add-dir /path/to/shared-lib --unrestricted
```

### Interactive Command

Use `/add-dir` during an interactive session:

```
/add-dir              # Show current directories
/add-dir /path/to/dir # Add a new directory
```

### Safety Restrictions

The following directories cannot be added:

- Home directory (`~` or `$HOME`)
- Root directory (`/`)
- System directories (`/etc`, `/var`, `/usr`, `/bin`, `/sbin`)
- Windows system directories (`C:\Windows`, `C:\Program Files`)
- Windows user directories (`C:\Users\username`)
- WSL Windows mounts (`/mnt/c`, `/mnt/c/Windows`)


### ACP session preferences

Autohand AI Cloud sessions expose a **Reasoning Effort** select when the current model offers effort levels.
Set it with `session/set_config_option` and `configId: "reasoning_effort"`.
The choice applies to subsequent requests in that session. On a model switch, ACP keeps a supported choice,
selects the new model's default when needed, or removes the control for models such as Fantail.
Each cloud model option includes its ladder in `_meta.autohand.reasoningEfforts`.
See the [hosted model table](autohand-ai-models.md) for the available levels.

## Web search

`search.provider` accepts `autohand`, `browser-profile`, `exa`, `brave`, `parallel`, `keenable`, `google`, and `duckduckgo`. An explicit `--search-engine` wins over the saved setting in interactive, patch, automatic, RPC, and ACP modes.

When no provider is selected, a signed-in account with server-verified access uses Autohand Web Search. Verified Free accounts include 10 web searches a day, shared with Code Web for the same account and reset at 00:00 UTC. `/search` shows the remaining allowance. At the cap, the tool returns the upgrade link and reset time, and the CLI prints that notice once per session. Lite, Pro, Pro Plus, Max, Team, and Enterprise retain their included search access. Queries are limited to 1,024 characters, 10 results, and 30 native requests per account per minute. Access uses the selected Autohand account and existing account credentials; customers do not need Cloudflare credentials. A failed hosted search reports its status and does not change providers.

Browser Profile is the local default. Connect Chromium through `/browser` or provide an available Chrome/Brave profile. Before launching the profile, Autohand checks its `SingletonLock`, including Chromium's symlink lock. With Chrome open, search uses the connected Chrome bridge first, then eligible Autohand Web Search, then one line directing you to `/search`. A locked profile with no fallback is not offered to the model. A closed profile keeps the existing browser search path. Exa, Brave, Parallel, and Keenable require `search.exaApiKey`, `search.braveApiKey`, `search.parallelApiKey`, or `search.keenableApiKey`, respectively, or `EXA_API_KEY`, `BRAVE_SEARCH_API_KEY`, `PARALLEL_API_KEY`, or `KEENABLE_API_KEY`. Onboarding never saves a keyed provider with a blank key. Google and DuckDuckGo can be selected explicitly; automated requests may receive CAPTCHA challenges.


Startup authentication validation updates only the credential it checked. If a settings command or another terminal changes the shared configuration while validation is pending, the validation result preserves the newer settings and login. Configuration writes use the same file lock and atomic replacement across JSON, YAML, and TOML files.
