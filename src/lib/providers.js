import { TOOL_DEFS } from './agentTools.js'
import { canonicalizeToolCall } from '../core/tools.js'
import { codeError, ERROR_CODES } from '../engine/errors.js'
import { enqueueProviderRequest, providerBusyMessage, providerHasSingleRequestSlot } from './providerQueue.js'

/**
 * Provider layer.
 *
 * A local provider (Ollama on this machine) is keyless and cannot be pointed at a remote
 * host. Hosted providers are opt-in: they need https and their own API key, and are never
 * substituted for a local one implicitly. Transport failures carry a stable error code
 * (see `src/engine/errors.js`).
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0'])

/**
 * Character ceiling of the free Classic API behind the keyless cloud routes.
 *
 * It counts every message and every tool definition together and answers
 * `413 Prompt too long` above 16,000 characters — about a quarter of a normal
 * chat window. Requests are trimmed to this before they are sent, so a large
 * project becomes a smaller request instead of a failed turn.
 */
export const KEYLESS_CLASSIC_LIMIT = 16_000

/**
 * Does this provider need the local Ollama runtime at all?
 *
 * Only a loopback endpoint does. A hosted provider must never start, probe or require
 * Ollama — someone using OpenAI should not have a local runtime running (or installed).
 */
export function providerNeedsLocalRuntime(providerId, baseUrl) {
  const provider = PROVIDERS[providerId]
  // A provider that ships its own local server must not drag Ollama in with it.
  if (provider?.localServer) return false
  const endpoint = String(baseUrl || provider?.baseUrl || '')
  try {
    return LOOPBACK_HOSTS.has(new URL(endpoint).hostname.toLowerCase())
  } catch {
    return !provider?.hosted
  }
}

export const PROVIDERS = {
  /**
   * Javelin Cloud — Javelin models served from our own proxy, free for users.
   * No API key and no local runtime: the proxy holds the provider key server-side
   * and counts one daily allowance per install id.
   */
  javelincloud: {
    id: 'javelincloud',
    label: 'Javelin Cloud (server proxy, free)',
    baseUrl: 'https://site-96a7149f3a1b4e329da008e6a95c848e.freebuff.page/v1',
    requiresKey: false,
    keyless: true,
    hosted: true,
    freeTier: true,
    vision: false,
    installHeader: true,
    maxPromptChars: KEYLESS_CLASSIC_LIMIT,
    models: [
      { id: 'javelin', label: 'Javelin Cloud' },
      { id: 'javelin-fast', label: 'Javelin Cloud (fast)' },
    ],
    defaultModel: 'javelin',
    help:
      'Free Javelin models hosted by Javelin Cloud. No API key and no Ollama: requests go to the hosted service, ' +
      'which uses one shared free allowance (a daily request limit per machine). Its shared upstream can be busy; ' +
      'choose Javelin Cloud Direct on a phone for the lowest-latency free route.',
  },
  /**
   * The same free model without the Javelin Cloud proxy hop.
   *
   * The hosted proxy calls this public keyless service from one Cloudflare egress
   * address, so all of its users compete for one upstream slot. Calling it from the
   * user's own device gives each phone/browser its own slot, removes the proxy wait,
   * and avoids the proxy's 429 when that shared slot is busy.
   */
  javelinclouddirect: {
    id: 'javelinclouddirect',
    label: 'Javelin Cloud Direct (free, no key)',
    baseUrl: 'https://text.pollinations.ai/openai',
    requiresKey: false,
    keyless: true,
    hosted: true,
    freeTier: true,
    vision: false,
    maxPromptChars: KEYLESS_CLASSIC_LIMIT,
    models: [
      { id: 'openai-fast', label: 'Javelin Cloud Direct (fast)' },
      { id: 'openai', label: 'Javelin Cloud Direct' },
    ],
    defaultModel: 'openai-fast',
    help:
      'The free Javelin model called directly from this device. No API key or Ollama needed; ' +
      'one free reply runs at a time, so wait for the current answer if the service asks you to retry.',
  },
  /**
   * Javelin's self-hosted model served by local Ollama.
   */
  javelin: {
    id: 'javelin',
    label: 'Javelin (self-hosted)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    requiresKey: false,
    isJavelinModel: true,
    vision: false,
    models: [
      { id: 'javelin-coder:latest', label: 'Javelin Coder (local)' },
      { id: 'qwen2.5-coder:7b', label: 'Local Qwen2.5 Coder 7B' },
      { id: 'qwen2.5-coder:1.5b', label: 'Local Qwen2.5 Coder 1.5B (faster)' },
      { id: 'llama3.2:1b', label: 'Local Llama 3.2 1B (faster)' },
    ],
    defaultModel: 'javelin-coder:latest',
    help:
      'Uses Javelin Coder through Ollama on this computer. Prompts and project files stay local; no hosted AI API is used. ' +
      'Install the Javelin model through its supplied model distribution if it is not installed.',
  },
  /**
   * Javelin's own trained model, served by `training/knowledge/serve.py`.
   *
   * This is the one provider whose weights belong to this project: a LoRA adapter
   * trained on the knowledge corpus, served from a loopback HTTP process with no
   * Ollama and no key. `localServer` marks it so nothing tries to start or probe the
   * Ollama runtime for it — a different local server must not imply a different one.
   *
   * It is deliberately not the default: a 135M model is fluent but not reliable on
   * novel reasoning, and the agent loop needs a model that can drive tools.
   */
  javelinlocal: {
    id: 'javelinlocal',
    label: 'Javelin Local (your trained model)',
    baseUrl: 'http://127.0.0.1:8787/v1',
    requiresKey: false,
    keyless: true,
    hosted: false,
    localServer: true,
    vision: false,
    models: [
      { id: 'javelin-knowledge', label: 'Javelin Chatting Knowledge (0.5B, local)' },
      { id: 'javelin-coder-1.5b', label: 'Javelin Coder 1.5B (local)' },
      { id: 'javelin-coder-3b', label: 'Javelin Coder 3B (local, fast)' },
      { id: 'javelin-coder-7b', label: 'Javelin Coder 7B (local, recommended)' },
    ],
    // The coder is the better default for an editor; the chat model stays available.
    defaultModel: 'javelin-coder-1.5b',
    help:
      'Your own trained models, running on this computer. Start them with "npm run serve:knowledge", then chat; the ' +
      'llama.cpp path measured ~18 tokens/s against ~2.7 for the Python one. No API key, no Ollama and no cloud. ' +
      'Javelin Chatting Knowledge (Qwen2.5-Coder 0.5B) is the conversation model; '
      + 'Javelin Coder 7B is recommended when Vulkan GPU acceleration is available; 3B is the fast choice '
      + 'without a GPU, and 1.5B is the lightest. The server detects a Vulkan device, offloads every layer '
      + 'to it, and falls back to CPU automatically when no GPU is usable.',
  },
  /**
   * Your own model, hosted on your own GPU endpoint.
   *
   * Unlike `javelincloud`, this does not proxy to a vendor model: the endpoint you
   * point it at serves the merged weights from `npm run model:merge`. That makes 7B
   * and 14B usable — sizes that cannot run in the IDE's own process.
   *
   * No default base URL on purpose. Guessing a host would produce a confusing
   * failure; the error instead says the URL is missing and where to set it.
   */
  javelinhosted: {
    id: 'javelinhosted',
    label: 'Javelin Hosted (your own GPU model)',
    baseUrl: '',
    requiresKey: true,
    hosted: true,
    models: [
      { id: 'javelin-7b', label: 'Javelin 7B (recommended)' },
      { id: 'javelin-14b', label: 'Javelin 14B (needs 40GB+ VRAM)' },
      { id: 'javelin-cloud', label: 'Javelin (whatever the server serves)' },
    ],
    defaultModel: 'javelin-7b',
    help:
      'Your own model on your own GPU endpoint, with no vendor AI in the request path. ' +
      'Train and merge with the 7B/14B commands in cloud-model/README.md, deploy the container, ' +
      'then paste its https URL and key here.',
  },
  /**
   * Google Gemini — free tier, OpenAI-compatible endpoint, no card required.
   * The default so a new install runs on a cloud model without Ollama.
   */
  gemini: {
    id: 'gemini',
    label: 'Google Gemini (free tier)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    requiresKey: true,
    hosted: true,
    vision: true,
    freeTier: true,
    keyUrl: 'https://aistudio.google.com/app/apikey',
    // Current model ids only: older flash ids answer 404 "no longer available to new
    // users" for keys created today, which looked like a broken provider.
    models: [
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (fast, free tier)' },
      { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
      { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (limited free tier)' },
    ],
    defaultModel: 'gemini-3.8-flash',
    help:
      'Cloud model with a free tier. Create a free API key in Google AI Studio (no card needed) and paste it here. ' +
      'Prompts and file contents are sent to Google; nothing runs on this computer and Ollama is not used.',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (hosted)',
    baseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
    hosted: true,
    vision: true,
    models: [
      { id: 'gpt-5-codex', label: 'GPT-5 Codex' },
      { id: 'gpt-4.1', label: 'GPT-4.1' },
      { id: 'gpt-4o-mini', label: 'GPT-4o mini (faster)' },
    ],
    defaultModel: 'gpt-5-codex',
    help:
      'Hosted OpenAI models. Prompts are sent to OpenAI with your API key, so project code you share in a prompt leaves this computer.',
  },
  groq: {
    id: 'groq',
    label: 'Groq (hosted, low latency)',
    baseUrl: 'https://api.groq.com/openai/v1',
    requiresKey: true,
    hosted: true,
    vision: false,
    freeTier: true,
    keyUrl: 'https://console.groq.com/keys',
    models: [
      { id: 'moonshotai/kimi-k2-instruct', label: 'Kimi K2 Instruct' },
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B' },
      { id: 'qwen/qwen3-32b', label: 'Qwen3 32B' },
    ],
    defaultModel: 'moonshotai/kimi-k2-instruct',
    help: 'Hosted Groq inference for very low latency. Requires a Groq API key; prompts leave this computer.',
  },
  together: {
    id: 'together',
    label: 'Together AI (hosted)',
    baseUrl: 'https://api.together.xyz/v1',
    requiresKey: true,
    hosted: true,
    vision: false,
    models: [
      { id: 'Qwen/Qwen3-Coder-480B-A35B-Instruct', label: 'Qwen3 Coder 480B' },
      { id: 'deepseek-ai/DeepSeek-V3', label: 'DeepSeek V3' },
    ],
    defaultModel: 'Qwen/Qwen3-Coder-480B-A35B-Instruct',
    help: 'Hosted Together AI models, including large coding fine-tunes. Requires an API key.',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter (hosted)',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    hosted: true,
    vision: true,
    keyUrl: 'https://openrouter.ai/keys',
    models: [
      { id: 'anthropic/claude-sonnet-4.5', label: 'Claude Sonnet 4.5' },
      { id: 'qwen/qwen3-coder', label: 'Qwen3 Coder' },
    ],
    defaultModel: 'anthropic/claude-sonnet-4.5',
    help: 'Hosted models through OpenRouter. Requires an OpenRouter API key.',
  },
  custom: {
    id: 'custom',
    label: 'Custom OpenAI-compatible endpoint',
    baseUrl: '',
    requiresKey: false,
    hosted: true,
    models: [],
    defaultModel: '',
    help:
      'Any OpenAI-compatible server (vLLM, LM Studio, llama.cpp, TGI). Use https for a remote host; localhost may use http. Add an API key if the server needs one.',
  },
}

// Library default: the local model, so an explicit provider choice is never assumed.
export const DEFAULT_PROVIDER = 'javelin'
// What the IDE starts a new install on.
//
// Javelin Cloud (the `javelincloud` provider) is the long-term answer, but until the
// hosted service has its upstream key attached it can only answer "busy". A free
// Gemini key is a real cloud API with proper limits, needs no local runtime, and is
// what every install starts on, so the app works out of the box.
export const DEFAULT_CLOUD_PROVIDER = 'gemini'

/**
 * This install's id, sent to Javelin Cloud so its free daily allowance is counted per
 * machine rather than per user account.
 */
export function installId() {
  const key = 'javelin.installId'
  try {
    let id = localStorage.getItem(key)
    if (!id) {
      id = globalThis.crypto?.randomUUID?.() ?? `j-${Date.now().toString(36)}`
      localStorage.setItem(key, id)
    }
    return id
  } catch {
    return 'unknown-install'
  }
}

export function getProvider(id) {
  return PROVIDERS[id] ?? PROVIDERS[DEFAULT_PROVIDER]
}

/**
 * Characters one request may carry for this provider.
 *
 * `Infinity` means the provider publishes no such limit; only the free keyless
 * routes are capped, because only they answer 413 above 16,000 characters.
 */
export function promptCharLimit(providerId) {
  const provider = PROVIDERS[providerId]
  return Number.isFinite(provider?.maxPromptChars) && provider.maxPromptChars > 0
    ? provider.maxPromptChars
    : Infinity
}

function contentChars(content) {
  if (typeof content === 'string') return content.length
  try {
    return JSON.stringify(content ?? '').length
  } catch {
    return 0
  }
}

/**
 * Size of a request the way a provider counts it: every message, every tool call
 * payload and every tool schema, plus a small per-message overhead.
 */
export function measureRequestChars(messages, tools) {
  let total = 0
  for (const message of messages ?? []) {
    total += contentChars(message?.content) + 24
    if (message?.tool_calls) total += contentChars(message.tool_calls)
  }
  if (tools?.length) total += contentChars(tools)
  return total
}

function compactParameter(parameter) {
  if (!parameter || typeof parameter !== 'object') return parameter
  const next = { ...parameter }
  if (typeof next.description === 'string' && next.description.length > 80) {
    next.description = next.description.slice(0, 80)
  }
  return next
}

/** Shorten a tool schema's prose while keeping every name, type and argument. */
function compactToolDefinition(tool) {
  const fn = tool?.function
  if (!fn) return tool
  const parameters = fn.parameters && typeof fn.parameters === 'object'
    ? {
      ...fn.parameters,
      ...(fn.parameters.properties
        ? {
          properties: Object.fromEntries(
            Object.entries(fn.parameters.properties).map(([key, value]) => [key, compactParameter(value)]),
          ),
        }
        : {}),
    }
    : fn.parameters
  return {
    ...tool,
    function: {
      ...fn,
      description: typeof fn.description === 'string' ? fn.description.slice(0, 160) : fn.description,
      parameters,
    },
  }
}

const PROMPT_TRIM_MARKER = '\n… [omitted to fit this provider\u2019s prompt limit]'

/**
 * How much of the published ceiling a request may actually use.
 *
 * The route counts the JSON it receives: source code arrives with escaped
 * newlines and quotes, and every message carries a role and tool metadata that
 * `measureRequestChars` only approximates. Filling the ceiling exactly left
 * requests that were still answered with 413, so trimming aims below it.
 */
const PROMPT_SAFETY_RATIO = 0.9

/** The smallest amount of any one message that is worth keeping when squeezing. */
const PROMPT_TRIM_FLOOR = 80

/** Strip every description, keeping names, types, enums and required arguments. */
function minimalToolDefinition(tool) {
  const fn = tool?.function
  if (!fn) return tool
  const stripParameter = (parameter) => {
    if (!parameter || typeof parameter !== 'object') return parameter
    const { description, ...rest } = parameter
    return rest
  }
  const parameters = fn.parameters && typeof fn.parameters === 'object'
    ? {
      ...fn.parameters,
      ...(fn.parameters.properties
        ? {
          properties: Object.fromEntries(
            Object.entries(fn.parameters.properties).map(([key, value]) => [key, stripParameter(value)]),
          ),
        }
        : {}),
    }
    : fn.parameters
  return { type: tool.type ?? 'function', function: { name: fn.name, parameters } }
}

/**
 * Fit a request into a provider's character ceiling.
 *
 * Order matters. Tool schemas lose their prose first — a terse tool still works,
 * while a missing tool breaks the run. Then older turns are replaced with a short
 * marker, oldest first, keeping the system prompt and the first user instruction
 * (that is the task). Messages are never removed, so every tool call keeps its
 * result and the provider does not reject an unpaired `tool` message.
 *
 * @returns {{messages: object[], tools: object[]|undefined, chars: number, trimmed: boolean}}
 */
export function fitRequestToPromptLimit(messages, tools, limit) {
  const list = Array.isArray(messages) ? messages.map((message) => ({ ...message })) : []
  let defs = Array.isArray(tools) && tools.length ? tools : undefined
  const ceiling = Number.isFinite(limit) && limit > 0 ? limit : Infinity
  // Aim below the published ceiling, never at it: see PROMPT_SAFETY_RATIO.
  const max = Number.isFinite(ceiling)
    ? Math.max(PROMPT_TRIM_FLOOR * 4, Math.floor(ceiling * PROMPT_SAFETY_RATIO))
    : Infinity
  const total = () => measureRequestChars(list, defs)
  const before = total()
  if (before <= max) return { messages: list, tools: defs, chars: before, trimmed: false }

  /**
   * Shorten one message, keeping its head. Text parts of a multimodal message are
   * trimmed too, so a pasted file or image caption cannot hold the request over
   * the ceiling.
   */
  const shorten = (index, keep) => {
    const message = list[index]
    const content = message?.content
    if (typeof content === 'string') {
      if (content.length <= keep) return
      list[index] = { ...message, content: `${content.slice(0, keep)}${PROMPT_TRIM_MARKER}` }
      return
    }
    if (!Array.isArray(content)) return
    const textSize = content.reduce((sum, part) => sum + (typeof part?.text === 'string' ? part.text.length : 0), 0)
    if (textSize <= keep) return
    let room = Math.max(0, keep)
    let changed = false
    const next = content.map((part) => {
      if (typeof part?.text !== 'string') return part
      if (part.text.length <= room) {
        room -= part.text.length
        return part
      }
      const text = `${part.text.slice(0, room)}${PROMPT_TRIM_MARKER}`
      room = 0
      changed = true
      return { ...part, text }
    })
    if (changed) list[index] = { ...message, content: next }
  }

  // 1. Tool prose is the cheapest thing to lose: a terse tool still works, while a
  //    missing tool breaks the run. This always runs when the request is over.
  if (defs) defs = defs.map(compactToolDefinition)

  // 2. Older turns lose their text next, oldest and largest first. Nothing is
  //    dropped, so every tool call keeps its result.
  for (const keep of [2_000, 800, 200, 60]) {
    if (total() <= max) break
    for (let index = 0; index < list.length && total() > max; index += 1) {
      if (list[index]?.role === 'system') continue
      shorten(index, keep)
    }
  }

  // 3. The operating rules survive longer than the transcript, because the agent
  //    needs the tool contract more than it needs an old reply.
  if (total() > max) {
    const keep = Math.max(400, Math.floor(max * 0.15))
    for (let index = 0; index < list.length && total() > max; index += 1) {
      if (list[index]?.role === 'system') shorten(index, keep)
    }
  }

  // 4. Tool descriptions go entirely before any message is cut further.
  if (total() > max && defs) defs = defs.map(minimalToolDefinition)

  // 5. Guarantee: a single oversized message (a pasted file, or the first task
  //    instruction) can no longer keep the whole request above the ceiling. The
  //    largest remaining text block is squeezed until the request fits, so the
  //    send never ends in a 413 the user cannot act on.
  for (let guard = 0; guard < 200 && total() > max; guard += 1) {
    let largest = -1
    let largestSize = 0
    for (let index = 0; index < list.length; index += 1) {
      const size = contentChars(list[index]?.content)
      if (size > largestSize) {
        largest = index
        largestSize = size
      }
    }
    if (largest < 0 || largestSize <= PROMPT_TRIM_FLOOR) break
    const excess = total() - max
    const keep = Math.max(
      PROMPT_TRIM_FLOOR,
      largestSize - excess - PROMPT_TRIM_MARKER.length - 32,
    )
    shorten(largest, keep)
  }

  return { messages: list, tools: defs, chars: total(), trimmed: true, limit: ceiling }
}

/**
 * Actionable text for a 402 free-allowance rejection.
 *
 * A free keyless route counts replies per IP per day and answers 402 with its
 * own reset time. That text also advertises an API key, which made the failure
 * look like a rejected credential — nothing about the request's credentials is
 * wrong here, so the message says so and keeps the provider's reset wording.
 */
export function freeLimitMessage(provider, detail) {
  const quote = String(detail ?? '').trim()
  const label = provider?.label ?? 'This free route'
  const headline = quote || `${label} has used its free daily allowance.`
  return (
    `Provider error 402: ${headline} Your credential is not the problem — this route is out of ` +
    'free replies for now. Wait for the reset, switch provider in Settings, or add a Pollinations ' +
    'API key at https://enter.pollinations.ai to lift the daily limit.'
  )
}

/** Actionable text for a provider that still answers 413 after trimming. */
function promptTooLongMessage(provider, providerId) {
  const limit = promptCharLimit(providerId)
  const ceiling = Number.isFinite(limit) ? `${limit.toLocaleString()} characters` : 'a limited prompt'
  return (
    `Provider error 413: ${provider.label ?? providerId} accepts ${ceiling} per request, counting messages and tools. ` +
    'The request was compressed as far as it can go and the route still refused it. Start a new chat, ' +
    'or add a Pollinations API key at https://enter.pollinations.ai (it unlocks long prompts and every model), ' +
    'or pick a provider with a larger context in Settings.'
  )
}

/** Models for a provider, falling back to the custom free-text model. */
export function modelsFor(providerId, customModel) {
  const provider = getProvider(providerId)
  if (provider.models.length) return provider.models
  return customModel ? [{ id: customModel, label: customModel }] : []
}

/**
 * Stream a chat completion in OpenAI format.
 *
 * Requests are restricted to the Ollama service on this computer.
 *
 * @param {object} opts
 * @param {'javelin'|'local'|'groq'|'custom'} opts.providerId
 * @param {string} [opts.baseUrl] override the provider's default endpoint
 * @param {string} [opts.apiKey] only needed when the provider requires one
 * @param {string} opts.model
 * @param {object[]} opts.messages OpenAI-format messages (roles may include 'tool')
 * @param {object[]} [opts.tools] OpenAI-format tool definitions
 * @param {(delta: string) => void} [opts.onToken]
 * @param {(call: {id: string, name: string, args: any}) => void} [opts.onToolCall]
 * @param {(delta: string) => void} [opts.onReasoning] streamed reasoning/thinking text, when the model sends it
 * @param {AbortSignal} [opts.signal]
 * @param {number} [opts.temperature]
 * @param {number} [opts.maxTokens] optional output cap for short tasks such as chat and titles
 * @returns {Promise<{content: string, toolCalls: {id: string, name: string, args: any}[], finishReason: string, usage: object|null}>}
 */
export async function streamCompletion(options = {}) {
  const providerId = options.providerId || DEFAULT_PROVIDER
  return enqueueProviderRequest(
    providerId,
    () => streamCompletionUnqueued(options),
    options.signal,
  )
}

async function streamCompletionUnqueued({
  providerId,
  baseUrl,
  apiKey,
  model,
  messages,
  tools,
  onToken,
  onToolCall,
  onReasoning,
  signal,
  temperature = 0.2,
  maxTokens,
}) {
  const selectedProviderId = providerId || DEFAULT_PROVIDER
  const provider = getProvider(selectedProviderId)

  const endpoint = (baseUrl || provider.baseUrl || '').replace(/\/$/, '')
  if (!endpoint) {
    throw codeError(
      new Error(`${provider.label ?? selectedProviderId} needs an endpoint URL. Open Settings and paste the https URL of your model server.`),
      ERROR_CODES.MODEL_CONFIG,
    )
  }
  // A hosted provider is only reachable when the user selected one explicitly, and
  // only for a non-loopback endpoint: a custom provider pointed at localhost is
  // still a local model and must not demand a key. A local provider can never be
  // pointed at a remote service by accident.
  const hosted = Boolean(provider.hosted) && !isLocalOllamaEndpoint(endpoint)
  let endpointProtocol = ''
  try {
    endpointProtocol = new URL(endpoint).protocol
  } catch {
    endpointProtocol = ''
  }
  if (hosted) {
    if (!apiKey && !provider.keyless) {
      throw codeError(
        new Error(`${provider.label ?? selectedProviderId} requires an API key. Open Settings and add one.`),
        ERROR_CODES.MODEL_AUTH,
      )
    }
    if (endpointProtocol !== 'https:' && !isLocalOllamaEndpoint(endpoint)) {
      throw codeError(new Error(`Hosted model endpoints must use https: ${endpoint}`), ERROR_CODES.MODEL_CONFIG)
    }
  } else if (!isLocalOllamaEndpoint(endpoint) && !isLoopbackEndpoint(endpoint)) {
    // Ollama and Javelin's own local server can run on another machine on the same
    // network. Only the explicitly selected local providers get this exception;
    // they never receive an API key. Browsers still enforce mixed-content rules.
    // A caller that did not select a provider falls back to the local default;
    // that implicit default must not turn a remote URL into an allowed endpoint.
    const remoteLocalServer = Boolean(providerId) &&
      (selectedProviderId === 'javelin' || selectedProviderId === 'local' || selectedProviderId === 'javelinlocal')
    if (!remoteLocalServer) {
      throw codeError(
        new Error('Javelin only connects to a server on this computer (localhost). Remote AI endpoints are disabled.'),
        ERROR_CODES.MODEL_CONFIG,
      )
    }
    if (
      endpointProtocol === 'http:' &&
      typeof window !== 'undefined' &&
      window.location?.protocol === 'https:'
    ) {
      throw codeError(
        new Error(
          `This HTTPS page cannot call the plain-HTTP endpoint ${endpoint}. Use an HTTPS tunnel for Ollama, ` +
          'or open the app from a local HTTP address. Hosted providers work without Ollama.',
        ),
        ERROR_CODES.MODEL_CONFIG,
      )
    }
  }
  const url = `${endpoint}/chat/completions`

  const headers = { 'Content-Type': 'application/json' }
  // Credentials go only to an explicitly selected hosted provider.
  if (hosted && apiKey && !provider.keyless) headers.Authorization = `Bearer ${apiKey}`
  // Javelin Cloud counts its free allowance per install, not per account.
  if (hosted && provider.installHeader) headers['x-javelin-install'] = installId()

  // A free keyless route counts messages and tool schemas together against a
  // 16,000-character ceiling. Fit the request before the send so a large project
  // is trimmed into a smaller request instead of failing with a 413.
  const fitted = fitRequestToPromptLimit(messages, tools, promptCharLimit(selectedProviderId))

  const body = {
    model,
    messages: fitted.messages,
    temperature,
    stream: true,
    ...(Number.isFinite(maxTokens) && maxTokens > 0 ? { max_tokens: Math.floor(maxTokens) } : {}),
    ...(fitted.tools?.length ? { tools: fitted.tools, tool_choice: 'auto' } : {}),
    // Ask hosted providers to include the usage totals in the final chunk so
    // signed-in token accounting can use exact numbers when they are offered.
    ...(hosted ? { stream_options: { include_usage: true } } : {}),
  }

  // A provider that never answers must not leave the UI spinning forever.
  const timeoutMs = 200_000
  // How long a busy one-slot route is given to finish its previous request.
  //
  // The free pool serves one request per IP at a time and frees the slot only when
  // its own generation ends, so a long reply keeps it busy for a minute or more
  // after Stop; the pool's own cooldown is 45s on top of that. A window shorter
  // than a full generation failed turns the user could have had by waiting.
  const BUSY_SLOT_WAIT_MS = 180_000
  const controller = new AbortController()
  let timedOut = false
  let timer = null
  // The first-token limit starts once the slot is ours: time spent waiting for a
  // busy route is not the model being slow.
  const startClock = () => {
    if (timer) return
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
  }
  const onCallerAbort = () => controller.abort()
  signal?.addEventListener?.('abort', onCallerAbort, { once: true })

  // A just-cancelled or just-finished request can still be running at the provider.
  // Stopping a reply in the IDE aborts our fetch, not the provider's generation, so a
  // one-slot route can answer 429 for a while afterwards. Wait for the slot instead of
  // failing a turn the user has to retry by hand.
  const retryBusy = providerHasSingleRequestSlot(selectedProviderId)
  const busyDeadline = Date.now() + BUSY_SLOT_WAIT_MS
  let busyWaits = 0
  let busyWaitedMs = 0
  let res
  try {
    for (;;) {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal })
      if (!retryBusy || res.status !== 429) break
      const remaining = busyDeadline - Date.now()
      if (remaining <= 0) break
      const retryAfter = Number(res.headers.get('retry-after'))
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(10_000, retryAfter * 1000)
        : Math.min(5_000, 1_000 * (busyWaits + 1))
      busyWaits += 1
      await res.text().catch(() => {})
      const slept = Math.min(waitMs, remaining)
      busyWaitedMs += slept
      await waitForRetry(slept, controller.signal)
    }
    // The route answered, so the generation clock starts now.
    startClock()
  } catch (err) {
    if (signal?.aborted) throw err
    throw codeError(
      new Error(
        timedOut
          ? `${provider.label ?? selectedProviderId} did not answer within ${Math.round(timeoutMs / 1000)}s. Free tiers are often busy — try again, or switch provider in Settings.`
          : hosted
            ? `Could not reach ${provider.label ?? selectedProviderId} at ${endpoint}. Check the endpoint and your network connection.`
            : provider.localServer
              ? `Could not reach your own model server at ${endpoint}. Start it with "npm run serve:knowledge" — it serves Javelin Chatting Knowledge and Javelin Coder 1.5B — then try again.`
              : `Could not reach Ollama at ${endpoint}. Start Ollama, confirm it is listening on port 11434, and make sure this device can reach that address. ${provider.help}`,
      ),
      ERROR_CODES.MODEL_UNREACHABLE,
    )
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onCallerAbort)
  }

  if (!res.ok) {
    let detail = ''
    try {
      const parsed = await res.json()
      detail = parsed?.error?.message || JSON.stringify(parsed)
    } catch {
      detail = await res.text().catch(() => '')
    }
    if (res.status === 413) {
      throw codeError(new Error(promptTooLongMessage(provider, selectedProviderId)), ERROR_CODES.MODEL_FAILED)
    }
    if (res.status === 429) {
      throw codeError(new Error(providerBusyMessage(busyWaitedMs)), ERROR_CODES.MODEL_BUSY)
    }
    if (res.status === 402) {
      throw codeError(new Error(freeLimitMessage(provider, detail)), ERROR_CODES.MODEL_QUOTA)
    }
    if (res.status === 404) {
      throw codeError(new Error(`Model "${model}" not found (404) at ${url}. ${provider.help}`), ERROR_CODES.MODEL_CONFIG)
    }
    const statusCode = res.status === 401 || res.status === 403 ? ERROR_CODES.MODEL_AUTH : ERROR_CODES.MODEL_FAILED
    throw codeError(new Error(`Provider error ${res.status}: ${detail}`), statusCode)
  }

  return readStream(res, { onToken, onToolCall, onReasoning, signal })
}

function waitForRetry(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('The request was stopped.'), { name: 'AbortError' }))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(Object.assign(new Error('The request was stopped.'), { name: 'AbortError' }))
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

/** Any server on this machine — the Ollama runtime or Javelin's own knowledge server. */
export function isLoopbackEndpoint(baseUrl) {
  try {
    return LOOPBACK_HOSTS.has(new URL(baseUrl).hostname.toLowerCase())
  } catch {
    return false
  }
}

export function isLocalOllamaEndpoint(baseUrl) {
  try {
    const endpoint = new URL(baseUrl)
    return endpoint.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname) &&
      endpoint.port === '11434'
  } catch {
    return false
  }
}

/**
 * Parse an OpenAI-style SSE stream, accumulating text deltas and tool-call fragments.
 * Tool calls stream as partial JSON, so we buffer arguments per call index and only
 * parse them once the stream ends.
 */
export async function readStream(res, { onToken, onToolCall, onReasoning, signal } = {}) {
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  // Models with a reasoning channel stream it separately from the answer.
  // OpenAI-compatible servers disagree on the key, so accept every common one
  // and never let reasoning leak into the reply text.
  let reasoning = ''
  const reasoningText = (delta) => {
    const value = delta.reasoning_content ?? delta.reasoning ?? delta.thinking
    return typeof value === 'string' ? value : ''
  }
  let finishReason = 'stop'
  let usage = null
  const toolCalls = []

  const ensureCall = (index) => {
    if (!toolCalls[index]) {
      toolCalls[index] = { id: '', name: '', argsRaw: '' }
    }
    return toolCalls[index]
  }

  try {
    for (;;) {
      if (signal?.aborted) break
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''

      for (const raw of lines) {
        const line = raw.trim()
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') continue

        let json
        try {
          json = JSON.parse(payload)
        } catch {
          continue // keep-alive or partial fragment
        }

        if (json.usage) usage = json.usage
        const choice = json.choices?.[0]
        if (!choice) continue
        if (choice.finish_reason) finishReason = choice.finish_reason

        const delta = choice.delta ?? {}
        if (delta.content) {
          content += delta.content
          onToken?.(delta.content)
        }
        const thought = reasoningText(delta)
        if (thought) {
          reasoning += thought
          onReasoning?.(thought)
        }
        for (const tc of delta.tool_calls ?? []) {
          const call = ensureCall(tc.index ?? 0)
          if (tc.id) call.id = tc.id
          if (tc.function?.name) call.name = tc.function.name
          if (tc.function?.arguments) {
            call.argsRaw = typeof tc.function.arguments === 'string'
              ? `${call.argsRaw}${tc.function.arguments}`
              : tc.function.arguments
          }
        }
      }
    }
  } finally {
    reader.releaseLock?.()
  }

  const parsed = []
  for (const call of toolCalls) {
    if (!call?.name) continue
    const args = parseToolArguments(call.argsRaw)
    const result = { id: call.id || `call_${parsed.length}`, name: call.name, args }
    parsed.push(result)
    onToolCall?.(result)
  }

  // Fallback for local models that describe tool calls in prose or fenced blocks
  // instead of populating the structured channel.
  if (parsed.length === 0 && content) {
    const salvaged = salvageToolCallsFromText(content)
    if (salvaged.length) {
      parsed.push(...salvaged)
      for (const call of salvaged) onToolCall?.(call)
    }
  }

  return {
    content: parsed.length ? '' : content,
    toolCalls: parsed,
    finishReason,
    usage,
    reasoning,
  }
}

/**
 * Parse one tool-call arguments payload.
 *
 * The OpenAI wire format requires a JSON string, but local runtimes and custom
 * adapters sometimes hand back an already-parsed object. Accept both instead of
 * turning a valid call into `undefined` arguments.
 */
export function parseToolArguments(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { __raw: raw, __parseError: true }
  } catch {
    return { __raw: raw, __parseError: true }
  }
}

/**
 * Recover recognized tool calls embedded in text. Local models sometimes label
 * fences `jsonCopy` and repeat tool-call JSON inside explanatory prose; parse
 * balanced JSON objects individually rather than trying to parse one greedy span.
 */
export function salvageToolCallFromText(text) {
  return salvageToolCallsFromText(text)[0] ?? null
}

export function salvageToolCallsFromText(text) {
  if (!text || typeof text !== 'string') return []
  const toolDefinitions = new Map(TOOL_DEFS.map((tool) => [tool.function.name, tool.function]))
  const calls = []
  const seen = new Set()
  for (const raw of extractBalancedJsonObjects(text)) {
    let obj
    try {
      obj = JSON.parse(raw)
    } catch {
      // Qwen occasionally wraps the whole call in an extra pair of braces.
      const trimmed = raw.trim()
      if (!(trimmed.startsWith('{{') && trimmed.endsWith('}}'))) continue
      try {
        obj = JSON.parse(trimmed.slice(1, -1))
      } catch {
        continue
      }
    }

    const fn = obj?.function ?? obj?.tool_call ?? obj
    const rawName = fn?.name ?? fn?.tool
    const name = typeof rawName === 'string' ? canonicalizeToolCall({ name: rawName }).name : rawName
    const definition = toolDefinitions.get(name)
    if (!definition) continue

    let args = fn?.arguments ?? fn?.parameters ?? fn?.args ?? {}
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args)
      } catch {
        continue
      }
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) continue
    if ((definition.parameters.required ?? []).some((key) => !(key in args))) continue

    const signature = JSON.stringify([name, args])
    if (seen.has(signature)) continue
    seen.add(signature)
    calls.push({
      position: text.indexOf(raw),
      call: { id: `salvaged_${name}_${calls.length}`, name, args, salvaged: true },
    })
  }

  for (const xmlCall of salvageXmlFunctionCalls(text, toolDefinitions)) {
    const signature = JSON.stringify([xmlCall.name, xmlCall.args])
    if (seen.has(signature)) continue
    seen.add(signature)
    calls.push(xmlCall)
  }

  for (const fileCall of salvageExplicitNewFile(text)) {
    const signature = JSON.stringify([fileCall.name, fileCall.args])
    if (seen.has(signature)) continue
    seen.add(signature)
    calls.push({ position: fileCall.position, call: fileCall })
  }

  return calls.sort((a, b) => a.position - b.position).map(({ call }) => call)
}

/**
 * Recover Qwen's XML-ish call form:
 *   <function name="write_file" arguments='{"path":"a.html","content":"..."}'/>
 * The chat template can leak this as plain text when tool parsing is unavailable.
 */
function salvageXmlFunctionCalls(text, toolDefinitions) {
  const calls = []
  const pattern = /<function\s+name=["']([^"']+)["']\s+arguments=(?:"([\s\S]*?)"|'([\s\S]*?)')\s*\/?>/g
  let match
  while ((match = pattern.exec(text)) !== null) {
    const name = canonicalizeToolCall({ name: match[1] }).name
    const definition = toolDefinitions.get(name)
    if (!definition) continue

    let args
    try {
      args = JSON.parse((match[2] ?? match[3] ?? '').trim())
    } catch {
      continue
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) continue
    if ((definition.parameters.required ?? []).some((key) => !(key in args))) continue

    calls.push({
      position: match.index,
      call: { id: `salvaged_${name}_${calls.length}`, name, args, salvaged: true },
    })
  }
  return calls
}

function salvageExplicitNewFile(text) {
  const calls = []
  const declaration = /\bcreate\s+a\s+new\s+file\s+[`'"]?([^`'"\s:]+)[`'"]?\s+inside\s+(?:the\s+)?[`'"]?([^`'".:]+)[`'"]?\s+folder\b/gi
  let match
  while ((match = declaration.exec(text)) !== null) {
    const fileName = match[1]
    const directory = match[2].replace(/[\\/]+$/, '')
    const path = `${directory}/${fileName}`.replace(/\\/g, '/')
    if (path.startsWith('/') || path.split('/').includes('..')) continue

    const fence = /```[^\r\n`]*\r?\n([\s\S]*?)```/g
    fence.lastIndex = declaration.lastIndex
    let block
    let selected
    while ((block = fence.exec(text)) !== null) {
      const code = block[1].trim()
      if (!code) continue
      try {
        const parsed = JSON.parse(code)
        if (parsed && (parsed.name || parsed.function?.name || parsed.tool)) continue
      } catch {
        // Most source blocks are not JSON.
      }

      const declaredPath = code.match(/^\s*(?:\/\/|#)\s*([^\r\n]+\.[\w.-]+)\s*$/m)?.[1]?.trim()
      if (declaredPath) {
        if (declaredPath.replace(/\\/g, '/') !== path) continue
      }
      selected = { code: `${code}\n`, position: block.index }
      break
    }
    if (!selected) continue

    calls.push({
      id: `salvaged_write_file_${calls.length}`,
      name: 'write_file',
      args: { path, content: selected.code },
      salvaged: true,
      position: selected.position,
    })
  }

  const mentionedPath = /\b(?:write|create|save|add|generate|implement|put)\b[^.\r\n]{0,180}?\b(?:in|to|at|as)\s+[`'"]?((?:[\w.-]+[\\/])*[\w.-]+\.[\w.-]+)[`'"]?/gi
  while ((match = mentionedPath.exec(text)) !== null) {
    const path = match[1].replace(/\\/g, '/')
    if (path.startsWith('/') || path.split('/').includes('..')) continue

    const fence = /```[^\r\n`]*\r?\n([\s\S]*?)```/g
    let block
    let selected
    while ((block = fence.exec(text)) !== null) {
      const code = block[1].trim()
      if (!code) continue
      try {
        const parsed = JSON.parse(code)
        if (parsed && (parsed.name || parsed.function?.name || parsed.tool)) continue
      } catch {
        // Most source blocks are not JSON.
      }

      const declaredPath = code.match(/^\s*(?:\/\/|#|<!--)\s*([^\r\n>]+\.[\w.-]+)\s*(?:-->)?\s*$/m)?.[1]?.trim()
      if (declaredPath?.replace(/\\/g, '/') !== path) continue
      selected = { code: `${code}\n`, position: block.index }
      break
    }
    if (!selected) continue

    calls.push({
      id: `salvaged_write_file_${calls.length}`,
      name: 'write_file',
      args: { path, content: selected.code },
      salvaged: true,
      position: selected.position,
    })
  }

  const codeFence = /```[^\r\n`]*\r?\n([\s\S]*?)```/g
  let block
  while ((block = codeFence.exec(text)) !== null) {
    const code = block[1].trim()
    if (!code) continue

    const declaration = text.slice(0, block.index).split(/```/).pop() ?? ''
    const explicitlyCreatesFile =
      /\b(?:create|write|save|add|generate|implement|build)\b[^.!?\r\n]{0,180}\b(?:file|script|module|component|page|game|program)\b/i.test(declaration) ||
      /\b(?:let['’]s|let us)\s+(?:call|name)\s+(?:it|this)\s+[`'"]?(?:[\w.-]+[\\/])*[\w.-]+\.[\w.-]+[`'"]?/i.test(declaration)
    if (!explicitlyCreatesFile) continue

    const headerPath = code.match(/^\s*(?:\/\/|#)\s*((?:[\w.-]+[\\/])*[\w.-]+\.[\w.-]+)\s*$/m)?.[1]
      ?? code.match(/^\s*<!--\s*((?:[\w.-]+[\\/])*[\w.-]+\.[\w.-]+)\s*-->\s*$/m)?.[1]
    if (!headerPath) continue

    const path = headerPath.replace(/\\/g, '/').replace(/^\.\//, '')
    if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || path.split('/').includes('..')) continue
    try {
      const parsed = JSON.parse(code)
      if (parsed && (parsed.name || parsed.function?.name || parsed.tool)) continue
    } catch {
      // Source code is normally not JSON.
    }

    calls.push({
      id: `salvaged_write_file_${calls.length}`,
      name: 'write_file',
      args: { path, content: `${code}\n` },
      salvaged: true,
      position: block.index,
    })
  }
  return calls
}

function extractBalancedJsonObjects(text) {
  const objects = []
  let start = -1
  let depth = 0
  let inString = false
  let escaped = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"' && depth > 0) {
      inString = true
    } else if (char === '{') {
      if (depth === 0) start = index
      depth += 1
    } else if (char === '}' && depth > 0) {
      depth -= 1
      if (depth === 0) {
        objects.push(text.slice(start, index + 1))
        if (objects.length >= 100) break
      }
    }
  }
  return objects
}

/** True if a local runtime answers on its /v1 endpoint (used to show a friendly hint). */
export async function probeLocalRuntime(baseUrl = PROVIDERS.javelin.baseUrl) {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/models`, {
      signal: AbortSignal.timeout(1500),
    })
    if (!res.ok) return { ok: false }
    const data = await res.json()
    return { ok: true, models: (data?.data ?? []).map((m) => m.id) }
  } catch {
    return { ok: false }
  }
}
