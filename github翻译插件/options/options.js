const form = document.getElementById("settingsForm");
const statusNode = document.getElementById("status");

init();

async function init() {
  const response = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
  if (response.ok) fillForm(response.settings);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const settings = readForm();
    const granted = await requestEndpointPermission(settings.endpoint);
    if (!granted) {
      setStatus("未授予 API 域名访问权限");
      return;
    }
    const saved = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings });
    setStatus(saved.ok ? "已保存" : saved.error);
  });

  document.getElementById("clearCache").addEventListener("click", async () => {
    const response = await chrome.runtime.sendMessage({ type: "CLEAR_CACHE" });
    setStatus(response.ok ? "缓存已清空" : response.error);
  });
}

function fillForm(settings) {
  for (const [key, value] of Object.entries(settings)) {
    const field = form.elements[key];
    if (!field) continue;
    if (field.type === "checkbox") field.checked = Boolean(value);
    else field.value = value;
  }
}

function readForm() {
  const data = new FormData(form);
  return {
    provider: data.get("provider"),
    endpoint: data.get("endpoint").trim(),
    model: data.get("model").trim(),
    apiKey: data.get("apiKey").trim(),
    displayMode: data.get("displayMode"),
    maxCharsPerRequest: Number(data.get("maxCharsPerRequest")),
    rateLimitMs: Number(data.get("rateLimitMs")),
    retryCount: Number(data.get("retryCount")),
    sendSelectionFromCode: data.has("sendSelectionFromCode")
  };
}

async function requestEndpointPermission(endpoint) {
  try {
    const url = new URL(endpoint);
    const origin = `${url.origin}/*`;
    const hasPermission = await chrome.permissions.contains({ origins: [origin] });
    if (hasPermission) return true;
    return chrome.permissions.request({ origins: [origin] });
  } catch {
    return false;
  }
}

function setStatus(text) {
  statusNode.textContent = text || "";
  window.clearTimeout(setStatus.timer);
  setStatus.timer = window.setTimeout(() => {
    statusNode.textContent = "";
  }, 2600);
}
