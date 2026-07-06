(() => {
  const STATE = {
    settings: null,
    mode: "bilingual",
    blocks: new Map(),
    currentHover: null,
    selectionText: "",
    observer: null,
    isTranslating: false
  };

  const SELECTORS = [
    "article.markdown-body",
    ".markdown-body",
    ".js-issue-title",
    ".js-discussion-title",
    ".js-comment-body",
    ".comment-body",
    ".commit-title",
    ".commit-desc",
    ".release-header h1",
    "[data-testid='issue-title']",
    "[data-testid='pull-request-title']"
  ];

  const PROTECTED_TAGS = new Set(["PRE", "CODE", "KBD", "SAMP", "SCRIPT", "STYLE", "TEXTAREA", "SVG"]);
  const ALLOWED_TAGS = new Set([
    "A", "ABBR", "B", "BLOCKQUOTE", "BR", "CODE", "DD", "DEL", "DETAILS", "DIV", "DL", "DT", "EM",
    "H1", "H2", "H3", "H4", "H5", "H6", "HR", "I", "IMG", "LI", "OL", "P", "PRE", "S", "SPAN",
    "STRONG", "SUB", "SUMMARY", "SUP", "TABLE", "TBODY", "TD", "TH", "THEAD", "TR", "UL"
  ]);
  const ALLOWED_ATTRS = new Set(["href", "src", "alt", "title", "colspan", "rowspan"]);

  init();

  async function init() {
    const response = await sendMessage({ type: "GET_SETTINGS" });
    STATE.settings = response.settings || {};
    STATE.mode = STATE.settings.displayMode || "bilingual";

    createToolbar();
    createHoverButton();
    createSelectionPopover();
    scanPage();
    bindEvents();
    startObserver();
    applyMode();
  }

  function bindEvents() {
    document.addEventListener("mouseover", onMouseOver, true);
    document.addEventListener("mouseup", onMouseUp, true);

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      handleExternalMessage(message)
        .then(sendResponse)
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    });
  }

  async function handleExternalMessage(message) {
    if (message?.type === "ACTION_TRANSLATE_PAGE") {
      await translateVisibleBlocks();
      return { ok: true };
    }
    if (message?.type === "ACTION_SET_MODE") {
      STATE.mode = message.mode;
      await saveDisplayMode(message.mode);
      applyMode();
      return { ok: true };
    }
    if (message?.type === "ACTION_RESCAN") {
      scanPage();
      return { ok: true, count: STATE.blocks.size };
    }
    return { ok: false, error: "未知操作" };
  }

  function createToolbar() {
    if (document.getElementById("ghtr-toolbar")) return;

    const toolbar = document.createElement("div");
    toolbar.id = "ghtr-toolbar";
    toolbar.innerHTML = `
      <div class="ghtr-brand">译 GitHub</div>
      <button type="button" class="ghtr-btn" data-action="translate-visible">翻译可见内容</button>
      <div class="ghtr-segment" role="group" aria-label="翻译显示模式">
        <button type="button" data-mode="original">原文</button>
        <button type="button" data-mode="translated">中文</button>
        <button type="button" data-mode="bilingual">对照</button>
      </div>
      <button type="button" class="ghtr-icon-btn" data-action="rescan" title="重新识别页面">↻</button>
      <div class="ghtr-status" aria-live="polite"></div>
    `;
    document.documentElement.appendChild(toolbar);

    toolbar.addEventListener("click", async (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      const action = button.dataset.action;
      const mode = button.dataset.mode;
      if (mode) {
        STATE.mode = mode;
        await saveDisplayMode(mode);
        applyMode();
      } else if (action === "translate-visible") {
        await translateVisibleBlocks();
      } else if (action === "rescan") {
        scanPage();
        setStatus(`已识别 ${STATE.blocks.size} 段内容`);
      }
    });
  }

  function createHoverButton() {
    if (document.getElementById("ghtr-hover-button")) return;
    const button = document.createElement("button");
    button.id = "ghtr-hover-button";
    button.type = "button";
    button.title = "翻译此段";
    button.textContent = "译";
    document.documentElement.appendChild(button);
    button.addEventListener("click", async () => {
      if (STATE.currentHover) await translateElements([STATE.currentHover]);
    });
  }

  function createSelectionPopover() {
    if (document.getElementById("ghtr-selection-popover")) return;
    const popover = document.createElement("div");
    popover.id = "ghtr-selection-popover";
    popover.innerHTML = `
      <button type="button" data-action="translate-selection">翻译</button>
      <button type="button" data-action="copy-selection">复制译文</button>
    `;
    document.documentElement.appendChild(popover);
    popover.addEventListener("click", async (event) => {
      const action = event.target.closest("button")?.dataset.action;
      if (!action || !STATE.selectionText) return;
      const result = await translateAdHocText(STATE.selectionText);
      if (action === "translate-selection") showSelectionResult(result);
      if (action === "copy-selection") {
        await navigator.clipboard.writeText(result);
        setStatus("已复制选中文本译文");
      }
    });
  }

  function scanPage() {
    const found = [];
    for (const selector of SELECTORS) {
      document.querySelectorAll(selector).forEach((element) => found.push(element));
    }

    const unique = found
      .filter(isCandidate)
      .filter((element, index, list) => list.findIndex((item) => item === element) === index)
      .filter((element) => !found.some((other) => other !== element && other.contains(element) && isCandidate(other)));

    unique.forEach(registerBlock);
    applyMode();
  }

  function registerBlock(element) {
    if (element.dataset.ghtrId) return;
    const id = `ghtr-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    element.dataset.ghtrId = id;
    STATE.blocks.set(id, {
      id,
      element,
      kind: detectKind(element),
      format: isMarkdownElement(element) ? "html" : "text",
      status: "idle"
    });
  }

  function isCandidate(element) {
    if (!element || element.closest("#ghtr-toolbar, #ghtr-hover-button, #ghtr-selection-popover, .ghtr-translation")) return false;
    if (!isVisible(element)) return false;
    const text = normalizeText(element.innerText || element.textContent || "");
    if (text.length < 12) return false;
    if (/^(copy|edited|owner|member)$/i.test(text.trim())) return false;
    return /[a-zA-Z]{3,}/.test(text);
  }

  function isVisible(element) {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  }

  async function translateVisibleBlocks() {
    scanPage();
    const visible = Array.from(STATE.blocks.values())
      .filter((block) => isInViewport(block.element))
      .slice(0, 12);
    await translateElements(visible.map((block) => block.element));
  }

  async function translateElements(elements) {
    if (STATE.isTranslating) return;
    const blocks = elements
      .map((element) => STATE.blocks.get(element.dataset.ghtrId))
      .filter(Boolean)
      .filter((block) => block.status !== "done");

    if (!blocks.length) {
      setStatus("当前内容已翻译");
      return;
    }

    STATE.isTranslating = true;
    setStatus("翻译中...");
    blocks.forEach((block) => renderLoading(block));

    try {
      const payload = blocks.map(serializeBlock);
      const response = await sendMessage({
        type: "TRANSLATE_BLOCKS",
        blocks: payload,
        context: { url: location.href, title: document.title }
      });
      if (!response.ok) throw new Error(response.error);

      for (const result of response.results || []) {
        const block = STATE.blocks.get(result.id);
        if (!block) continue;
        block.status = "done";
        block.translated = result.translated;
        renderTranslation(block);
      }
      setStatus("翻译完成");
    } catch (error) {
      blocks.forEach((block) => renderError(block, error.message));
      setStatus(error.message || "翻译失败");
    } finally {
      STATE.isTranslating = false;
      applyMode();
    }
  }

  async function translateAdHocText(text) {
    setStatus("翻译选中文本...");
    const response = await sendMessage({
      type: "TRANSLATE_BLOCKS",
      blocks: [{ id: "selection", source: text, format: "text", kind: "selection" }],
      context: { url: location.href, title: document.title }
    });
    if (!response.ok) throw new Error(response.error);
    return response.results?.[0]?.translated || "";
  }

  function serializeBlock(block) {
    const source = block.format === "html"
      ? serializeHtml(block.element)
      : normalizeText(block.element.innerText || block.element.textContent || "");
    return {
      id: block.id,
      kind: block.kind,
      format: block.format,
      source
    };
  }

  function serializeHtml(element) {
    const clone = element.cloneNode(true);
    clone.querySelectorAll("#ghtr-toolbar, #ghtr-hover-button, #ghtr-selection-popover, .ghtr-translation, button, clipboard-copy").forEach((node) => node.remove());

    const protectedHtml = [];
    sanitizeForTranslation(clone, protectedHtml);
    const block = STATE.blocks.get(element.dataset.ghtrId);
    if (block) block.protectedHtml = protectedHtml;
    return clone.innerHTML.trim();
  }

  function sanitizeForTranslation(root, protectedHtml) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    const elements = [];
    while (walker.nextNode()) elements.push(walker.currentNode);

    for (const element of elements) {
      if (PROTECTED_TAGS.has(element.tagName)) {
        const token = `GH_KEEP_${protectedHtml.length}`;
        protectedHtml.push(element.outerHTML);
        element.replaceWith(document.createTextNode(token));
        continue;
      }

      if (!ALLOWED_TAGS.has(element.tagName)) {
        element.replaceWith(...Array.from(element.childNodes));
        continue;
      }

      for (const attr of Array.from(element.attributes)) {
        const name = attr.name.toLowerCase();
        if (!ALLOWED_ATTRS.has(name) || name.startsWith("on")) {
          element.removeAttribute(attr.name);
        }
      }
    }
  }

  function renderLoading(block) {
    const container = ensureTranslationContainer(block);
    container.className = "ghtr-translation ghtr-loading markdown-body";
    container.textContent = "正在翻译...";
  }

  function renderError(block, message) {
    const container = ensureTranslationContainer(block);
    container.className = "ghtr-translation ghtr-error";
    container.innerHTML = `
      <span>${escapeHtml(message || "翻译失败，请稍后重试。")}</span>
      <button type="button">重新翻译</button>
    `;
    container.querySelector("button").addEventListener("click", () => translateElements([block.element]));
  }

  function renderTranslation(block) {
    const container = ensureTranslationContainer(block);
    container.className = `ghtr-translation ${block.format === "html" ? "markdown-body" : ""}`;

    const actions = document.createElement("div");
    actions.className = "ghtr-translation-actions";
    actions.innerHTML = `
      <button type="button" data-action="copy">复制</button>
      <button type="button" data-action="retry">重译</button>
    `;
    actions.addEventListener("click", async (event) => {
      const action = event.target.closest("button")?.dataset.action;
      if (action === "copy") {
        await navigator.clipboard.writeText(container.innerText.trim());
        setStatus("已复制译文");
      }
      if (action === "retry") {
        block.status = "idle";
        await translateElements([block.element]);
      }
    });

    const body = document.createElement("div");
    body.className = "ghtr-translation-body";
    if (block.format === "html") {
      body.innerHTML = restoreProtectedHtml(sanitizeTranslatedHtml(block.translated || ""), block.protectedHtml || []);
    } else {
      body.textContent = block.translated || "";
    }
    container.replaceChildren(actions, body);
  }

  function ensureTranslationContainer(block) {
    let container = block.element.nextElementSibling;
    if (!container || !container.classList.contains("ghtr-translation")) {
      container = document.createElement("div");
      container.className = "ghtr-translation";
      block.element.insertAdjacentElement("afterend", container);
    }
    return container;
  }

  function sanitizeTranslatedHtml(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    sanitizeReturnedNode(template.content);
    return template.innerHTML;
  }

  function restoreProtectedHtml(html, protectedHtml) {
    let restored = String(html || "");
    protectedHtml.forEach((original, index) => {
      restored = restored.replaceAll(`GH_KEEP_${index}`, original);
    });
    return restored;
  }

  function sanitizeReturnedNode(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    const elements = [];
    while (walker.nextNode()) elements.push(walker.currentNode);

    for (const element of elements) {
      if (!ALLOWED_TAGS.has(element.tagName)) {
        element.replaceWith(...Array.from(element.childNodes));
        continue;
      }
      for (const attr of Array.from(element.attributes)) {
        const name = attr.name.toLowerCase();
        const value = attr.value || "";
        if (!ALLOWED_ATTRS.has(name) || name.startsWith("on") || /javascript:/i.test(value)) {
          element.removeAttribute(attr.name);
        }
      }
    }
  }

  function applyMode() {
    document.documentElement.dataset.ghtrMode = STATE.mode;
    document.querySelectorAll("#ghtr-toolbar [data-mode]").forEach((button) => {
      button.classList.toggle("is-active", button.dataset.mode === STATE.mode);
    });

    for (const block of STATE.blocks.values()) {
      const translated = block.element.nextElementSibling?.classList.contains("ghtr-translation")
        ? block.element.nextElementSibling
        : null;
      block.element.classList.toggle("ghtr-original-hidden", STATE.mode === "translated" && translated);
      if (translated) translated.hidden = STATE.mode === "original";
    }
  }

  async function saveDisplayMode(mode) {
    STATE.settings = { ...(STATE.settings || {}), displayMode: mode };
    await sendMessage({ type: "SAVE_SETTINGS", settings: { displayMode: mode } });
  }

  function onMouseOver(event) {
    const element = event.target.closest(SELECTORS.join(","));
    const button = document.getElementById("ghtr-hover-button");
    if (!element || !button || !isCandidate(element)) return;
    registerBlock(element);
    STATE.currentHover = STATE.blocks.get(element.dataset.ghtrId);
    const rect = element.getBoundingClientRect();
    button.style.left = `${Math.min(window.innerWidth - 42, Math.max(8, rect.right - 36)) + window.scrollX}px`;
    button.style.top = `${Math.max(8, rect.top + 6) + window.scrollY}px`;
    button.classList.add("is-visible");
  }

  function onMouseUp() {
    const selection = window.getSelection();
    const text = normalizeText(selection?.toString() || "");
    const popover = document.getElementById("ghtr-selection-popover");
    if (!popover) return;
    if (!text || text.length < 3) {
      popover.classList.remove("is-visible", "has-result");
      STATE.selectionText = "";
      return;
    }

    if (!STATE.settings?.sendSelectionFromCode && isSelectionInsideCode(selection)) {
      popover.classList.remove("is-visible", "has-result");
      STATE.selectionText = "";
      setStatus("代码选区默认不发送");
      return;
    }

    STATE.selectionText = text;
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    popover.style.left = `${Math.min(window.innerWidth - 180, Math.max(8, rect.left)) + window.scrollX}px`;
    popover.style.top = `${rect.bottom + 8 + window.scrollY}px`;
    popover.classList.add("is-visible");
    popover.classList.remove("has-result");
  }

  function showSelectionResult(result) {
    const popover = document.getElementById("ghtr-selection-popover");
    if (!popover) return;
    popover.classList.add("has-result");
    let resultNode = popover.querySelector(".ghtr-selection-result");
    if (!resultNode) {
      resultNode = document.createElement("div");
      resultNode.className = "ghtr-selection-result";
      popover.appendChild(resultNode);
    }
    resultNode.textContent = result;
  }

  function startObserver() {
    STATE.observer = new MutationObserver(() => {
      window.clearTimeout(STATE.scanTimer);
      STATE.scanTimer = window.setTimeout(scanPage, 500);
    });
    STATE.observer.observe(document.body, { childList: true, subtree: true });
  }

  function detectKind(element) {
    const url = location.pathname;
    if (element.matches(".commit-title, .commit-desc")) return "commit";
    if (url.includes("/pull/")) return "pull_request";
    if (url.includes("/issues/")) return "issue";
    if (url.includes("/discussions/")) return "discussion";
    if (url.includes("/releases")) return "release";
    if (url.includes("/wiki")) return "wiki";
    if (element.matches("article.markdown-body, .markdown-body")) return "markdown";
    return "github_content";
  }

  function isMarkdownElement(element) {
    return element.matches("article.markdown-body, .markdown-body, .js-comment-body, .comment-body");
  }

  function isInViewport(element) {
    const rect = element.getBoundingClientRect();
    return rect.bottom >= 0 && rect.top <= window.innerHeight && rect.right >= 0 && rect.left <= window.innerWidth;
  }

  function isSelectionInsideCode(selection) {
    if (!selection || selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    const start = range.startContainer.nodeType === Node.ELEMENT_NODE
      ? range.startContainer
      : range.startContainer.parentElement;
    const end = range.endContainer.nodeType === Node.ELEMENT_NODE
      ? range.endContainer
      : range.endContainer.parentElement;
    return Boolean(start?.closest("pre, code, kbd, samp") || end?.closest("pre, code, kbd, samp"));
  }

  function setStatus(text) {
    const status = document.querySelector("#ghtr-toolbar .ghtr-status");
    if (status) status.textContent = text;
  }

  function normalizeText(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function escapeHtml(text) {
    return String(text || "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#039;"
    }[char]));
  }

  function sendMessage(message) {
    return chrome.runtime.sendMessage(message);
  }
})();
