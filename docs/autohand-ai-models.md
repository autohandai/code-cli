# Autohand AI models

## Hosted models

Hosted models share your plan's credit allowance, rate limits, and token budgets. Switching models does not reset usage or create a separate allowance. Team and Enterprise usage counts against the authenticated member's quota. BYOK requests use the external provider's billing.

| Model ID | Label | Context tokens | Reasoning effort |
| --- | --- | --- | --- |
| fantail | Fantail | 262,144 | — |
| moa | Moa (Thinking) | 1,000,000 | medium, high, xhigh |
| auto | Auto | 262,144 | medium, high, xhigh |
| gpt-5.6-luna | GPT-5.6 Luna | 1,050,000 | — |
| deepseek-v4-flash | DeepSeek V4 Flash | 1,048,576 | none, low, high, max |
| gpt-6-sol | GPT-6 Sol | 1,050,000 | low, medium, high, xhigh |
| grok-4.7 | Grok 4.7 | 500,000 | low, medium, high, xhigh |
| qwen3.8-27b | qwen3.8-27b | 262,144 | — |
| muse-wonder-1.0 | Muse Wonder 1.0 | 262,144 | low, medium, high, xhigh, max |
| qwen3.8-max | Qwen 3.8 Max | 262,144 | — |
| gemini-4-argon | Gemini 4 Argon | 1,048,576 | low, medium, high |
| gemini-4-hydrogen | Gemini 4 Hydrogen | 1,048,576 | low, medium, high |
| gemini-4-carbon | Gemini 4 Carbon | 1,048,576 | low, medium, high |
| gemini-4-neon | Gemini 4 Neon | 1,048,576 | low, medium, high |
| weka | Weka (decisions API) | 32,000 | — |

## Access by plan

| Plan | Included models |
| --- | --- |
| Free | Fantail |
| Lite | Fantail, GPT-5.6 Luna, DeepSeek V4 Flash, Weka (API/Console) |
| Pro | Fantail, GPT-5.6 Luna, DeepSeek V4 Flash, Weka (API/Console), Moa, GPT-6 Sol |
| Pro+ | Fantail, GPT-5.6 Luna, DeepSeek V4 Flash, Weka (API/Console), Moa, GPT-6 Sol, Grok 4.7, qwen3.8-27b, Gemini 4 Argon, Gemini 4 Hydrogen, Gemini 4 Carbon, Gemini 4 Neon |
| Max | Fantail, GPT-5.6 Luna, DeepSeek V4 Flash, Weka (API/Console), Moa, GPT-6 Sol, Grok 4.7, qwen3.8-27b, Gemini 4 Argon, Gemini 4 Hydrogen, Gemini 4 Carbon, Gemini 4 Neon |
| Team | Fantail, GPT-5.6 Luna, DeepSeek V4 Flash, Weka (API/Console), Moa, GPT-6 Sol, Grok 4.7, qwen3.8-27b, Gemini 4 Argon, Gemini 4 Hydrogen, Gemini 4 Carbon, Gemini 4 Neon |
| Enterprise | Fantail, GPT-5.6 Luna, DeepSeek V4 Flash, Weka (API/Console), Moa, GPT-6 Sol, Grok 4.7, qwen3.8-27b, Gemini 4 Argon, Gemini 4 Hydrogen, Gemini 4 Carbon, Gemini 4 Neon |

## Selecting a model

Select the Autohand AI provider, sign in or configure an Autohand API key, then run /model. The picker loads models allowed by your account and leaves out any model the service lists but does not run yet. The authenticated GET /v1/models endpoint returns the same plan-filtered catalog. Weka uses /v1/decisions and is not available in CLI chat.

Use gpt-6-sol for openai/gpt-6-sol, grok-4.7 for xai/grok-4.7, and qwen3.8-27b for @cf/qwen/qwen3.8-27b. Provider-qualified names are also accepted. Auto selects within your existing entitlement.

```text
/model
```

Flux-2 image generation uses `/v1/images/generations` and a separate image allowance.
