const SETTINGS_KEY = "ghtr-settings-v1";
const CACHE_KEY = "ghtr-cache-v1";
const PROMPT_VERSION = "2026-07-06.1";
const MAX_CACHE_ITEMS = 600;

const DEFAULT_SETTINGS = {
  provider: "openai-compatible",
  endpoint: "https://api.openai.com/v1/chat/completions",
  model: "gpt-4o-mini",
  apiKey: "",
  targetLanguage: "简体中文",
  displayMode: "bilingual",
  maxCharsPerRequest: 7000,
  rateLimitMs: 800,
  retryCount: 2,
  translateCodeComments: false,
  sendSelectionFromCode: false
};

let queue = Promise.resolve();
let lastRequestAt = 0;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  routeMessage(message, sender)
    .then(sendResponse)
    .catch((error) => {
      sendResponse({ ok: false, error: readableError(error) });
    });
  return true;
});

async function routeMessage(message) {
  switch (message?.type) {
    case "GET_SETTINGS":
      return { ok: true, settings: await getSettings() };
    case "SAVE_SETTINGS":
      return { ok: true, settings: await saveSettings(message.settings || {}) };
    case "CLEAR_CACHE":
      await chrome.storage.local.set({ [CACHE_KEY]: {} });
      return { ok: true };
    case "TRANSLATE_BLOCKS":
      return translateBlocks(message.blocks || [], message.context || {});
    default:
      throw new Error("未知的插件消息。");
  }
}

async function getSettings() {
  const stored = await chrome.storage.sync.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  next.maxCharsPerRequest = clamp(Number(next.maxCharsPerRequest) || DEFAULT_SETTINGS.maxCharsPerRequest, 1500, 16000);
  next.rateLimitMs = clamp(Number(next.rateLimitMs) || DEFAULT_SETTINGS.rateLimitMs, 0, 10000);
  next.retryCount = clamp(Number(next.retryCount) || DEFAULT_SETTINGS.retryCount, 0, 5);
  await chrome.storage.sync.set({ [SETTINGS_KEY]: next });
  return next;
}

async function translateBlocks(blocks, context) {
  const settings = await getSettings();
  if (!settings.apiKey) {
    throw new Error("请先在扩展设置中配置翻译 API Key。");
  }

  const cache = await readCache();
  const results = [];
  const cacheWrites = {};

  for (const block of blocks) {
    if (!block?.source || !block.id) continue;

    const cacheKey = await buildCacheKey(block, settings);
    if (cache[cacheKey]) {
      results.push({ id: block.id, ok: true, translated: cache[cacheKey].translated, cached: true });
      continue;
    }

    const translated = await enqueue(() => translateOneBlock(block, settings, context));
    results.push({ id: block.id, ok: true, translated, cached: false });
    cacheWrites[cacheKey] = {
      translated,
      createdAt: Date.now(),
      sourceUrl: context.url || "",
      model: settings.model
    };
  }

  if (Object.keys(cacheWrites).length) {
    await writeCache({ ...cache, ...cacheWrites });
  }

  return { ok: true, results };
}

async function translateOneBlock(block, settings, context) {
  const chunks = splitPayload(block.source, block.format, settings.maxCharsPerRequest);
  const translatedChunks = [];

  for (const chunk of chunks) {
    const prompt = buildMessages({ ...block, source: chunk }, settings, context);
    const translated = await withRetry(
      () => callOpenAICompatible(settings, prompt),
      settings.retryCount
    );
    translatedChunks.push(cleanModelOutput(translated));
  }

  return translatedChunks.join(block.format === "html" ? "\n" : "\n\n");
}

async function callOpenAICompatible(settings, messages) {
  await waitForRateLimit(settings.rateLimitMs);

  const response = await fetch(settings.endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${settings.apiKey}`
    },
    body: JSON.stringify({
      model: settings.model,
      temperature: 0.2,
      messages
    })
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`翻译服务返回 ${response.status}: ${safeResponseText(text)}`);
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error("翻译服务没有返回可用内容。");
  return content;
}

function buildMessages(block, settings, context) {
  const formatName = block.format === "html" ? "HTML 片段" : "纯文本";
  const system = [
    "你是一名专业的软件工程技术翻译。",
    `目标语言：${settings.targetLanguage}。`,
    "请将 GitHub 页面中的英文内容翻译为自然、准确、适合中文开发者阅读的中文。",
    "必须保留重要技术术语的英文原词，例如 React、TypeScript、middleware、hook、runtime、API、CLI。",
    "不要翻译代码、命令、变量名、函数名、类名、文件名、路径、包名、API 名称。",
    "不要添加原文没有的信息，不要营销化表达，不要解释你的翻译策略。",
    "如果输入包含 GH_KEEP_* 占位符，必须逐字保留占位符。",
    block.format === "html"
      ? "输入是 HTML 片段。必须保留原有标签结构、链接、表格、列表、引用、标题和图片，只翻译可读文本。只输出翻译后的 HTML 片段。"
      : "输入是纯文本。只输出翻译后的文本。"
  ].join("\n");

  const user = [
    `GitHub 页面：${context.url || "unknown"}`,
    `内容类型：${block.kind || "unknown"}`,
    `输入格式：${formatName}`,
    "待翻译内容：",
    block.source
  ].join("\n\n");

  return [
    { role: "system", content: system },
    { role: "user", content: user }
  ];
}

function splitPayload(source, format, maxChars) {
  if (!source || source.length <= maxChars) return [source || ""];
  if (format !== "html") return splitText(source, maxChars);

  const parts = source
    .split(/(?<=<\/(?:p|li|tr|blockquote|pre|h1|h2|h3|h4|h5|h6|details|summary)>)/i)
    .map((part) => part.trim())
    .filter(Boolean);

  const chunks = [];
  let current = "";
  for (const part of parts.length ? parts : splitText(source, maxChars)) {
    if ((current + part).length > maxChars && current) {
      chunks.push(current);
      current = "";
    }
    current += (current ? "\n" : "") + part;
  }
  if (current) chunks.push(current);
  return chunks.flatMap((chunk) => chunk.length > maxChars * 1.5 ? splitText(chunk, maxChars) : [chunk]);
}

function splitText(text, maxChars) {
  const chunks = [];
  let current = "";
  for (const line of text.split(/\n{2,}/)) {
    if ((current + line).length > maxChars && current) {
      chunks.push(current);
      current = "";
    }
    if (line.length > maxChars) {
      chunks.push(...line.match(new RegExp(`.{1,${maxChars}}`, "gs")));
    } else {
      current += (current ? "\n\n" : "") + line;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function enqueue(task) {
  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
}

async function waitForRateLimit(rateLimitMs) {
  const now = Date.now();
  const waitMs = Math.max(0, lastRequestAt + rateLimitMs - now);
  if (waitMs) await delay(waitMs);
  lastRequestAt = Date.now();
}

async function withRetry(task, retryCount) {
  let lastError;
  for (let attempt = 0; attempt <= retryCount; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (attempt < retryCount) await delay(600 * Math.pow(2, attempt));
    }
  }
  throw lastError;
}

async function readCache() {
  const stored = await chrome.storage.local.get(CACHE_KEY);
  return stored[CACHE_KEY] || {};
}

async function writeCache(cache) {
  const entries = Object.entries(cache)
    .sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0))
    .slice(0, MAX_CACHE_ITEMS);
  await chrome.storage.local.set({ [CACHE_KEY]: Object.fromEntries(entries) });
}

async function buildCacheKey(block, settings) {
  const text = [
    PROMPT_VERSION,
    settings.provider,
    settings.endpoint,
    settings.model,
    settings.targetLanguage,
    block.format,
    block.kind,
    block.source
  ].join("\n---\n");
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function cleanModelOutput(output) {
  return String(output || "")
    .replace(/^```(?:html|text|markdown)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

function readableError(error) {
  return error?.message || "翻译失败，请稍后重试。";
}

function safeResponseText(text) {
  return String(text || "")
    .replace(/sk-[a-zA-Z0-9_-]+/g, "sk-***")
    .slice(0, 500);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
