const statusNode = document.getElementById("status");
const modeNode = document.getElementById("mode");

init();

async function init() {
  const settings = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
  if (settings.ok) modeNode.value = settings.settings.displayMode || "bilingual";

  document.getElementById("translatePage").addEventListener("click", async () => {
    await sendToActiveTab({ type: "ACTION_TRANSLATE_PAGE" }, "翻译中", "已发送");
  });

  document.getElementById("rescan").addEventListener("click", async () => {
    await sendToActiveTab({ type: "ACTION_RESCAN" }, "识别中", "已识别");
  });

  modeNode.addEventListener("change", async () => {
    await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: { displayMode: modeNode.value } });
    await sendToActiveTab({ type: "ACTION_SET_MODE", mode: modeNode.value }, "切换中", "已切换");
  });

  document.getElementById("openOptions").addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });
}

async function sendToActiveTab(message, pendingText, doneText) {
  setStatus(pendingText);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.startsWith("https://github.com/")) {
    setStatus("仅支持 GitHub");
    return;
  }
  const response = await chrome.tabs.sendMessage(tab.id, message);
  setStatus(response?.ok ? doneText : "失败");
}

function setStatus(text) {
  statusNode.textContent = text;
}
