# GitHub 中文翻译助手

一个基于 Chrome Extension Manifest V3 的 GitHub 专用中文翻译插件。目标是帮助中文开发者阅读 README、Issue、Pull Request、Discussion、Release、Wiki、Commit message 等英文技术内容，同时尽量保留 GitHub 原页面结构、Markdown 语义和代码块内容。

## 1. 产品理解

这个插件不是通用网页翻译器，而是面向 GitHub 技术阅读场景的“开发者翻译层”。它的重点是：

- 只在 `github.com` 运行，避免打扰其他网页。
- 识别 GitHub 中真正值得翻译的内容区域，而不是把导航、按钮、用户名、代码都翻译掉。
- 将英文技术内容翻译成自然、专业的简体中文。
- 保留原文与译文的上下文关系，支持原文、中文、中英文对照三种模式。
- 默认不上传代码块内容，降低敏感代码、密钥、私有实现细节被发送到第三方 API 的风险。

## 2. 核心功能列表

- README、Markdown 文档、Issue、PR、Discussion、Release、Wiki、评论、Commit message 识别。
- 页面内悬浮工具条。
- 区块级局部翻译。
- 鼠标选中文本后翻译。
- 原文、中文翻译、中英文对照切换。
- Loading、失败提示、重新翻译、复制译文。
- OpenAI-compatible 翻译服务接口。
- API Key、Endpoint、Model、限速、重试、分段配置。
- SHA-256 翻译缓存。
- Markdown/HTML 结构保留。
- `pre`、`code`、`kbd`、`samp` 等代码内容占位符保护。

## 3. 用户使用流程

1. 打开 Chrome 扩展管理页，启用开发者模式。
2. 选择“加载已解压的扩展程序”，加载本项目目录。
3. 点击浏览器工具栏中的插件按钮，进入“API 与隐私设置”。
4. 填写 OpenAI-compatible API Endpoint、Model 和 API Key。
5. 打开任意 GitHub 页面。
6. 使用页面右上角工具条点击“翻译可见内容”，或悬停到内容区域点击“译”。
7. 通过工具条或 popup 切换“原文 / 中文 / 对照”。

## 4. 插件目录结构

```text
.
├── manifest.json
├── background.js
├── content.js
├── content.css
├── popup
│   ├── popup.html
│   ├── popup.css
│   └── popup.js
├── options
│   ├── options.html
│   ├── options.css
│   └── options.js
└── README.md
```

## 5. manifest.json 示例

当前插件使用 MV3：

- `content_scripts.matches` 只匹配 `https://github.com/*`。
- `background.service_worker` 负责翻译 API 调用、缓存、重试。
- `storage` 用于设置与缓存。
- `host_permissions` 内置 GitHub 与常见模型 API 域名。
- `optional_host_permissions` 用于用户配置自定义 API Endpoint 时按需申请。

核心配置见 `manifest.json`：

```json
{
  "manifest_version": 3,
  "permissions": ["storage", "activeTab"],
  "host_permissions": ["https://github.com/*", "https://api.openai.com/*"],
  "optional_host_permissions": ["https://*/*"]
}
```

## 6. 核心代码实现

### content script

`content.js` 负责：

- 扫描 GitHub DOM。
- 注册可翻译 block。
- 序列化 Markdown HTML。
- 用 `GH_KEEP_*` 占位符保护代码块。
- 渲染译文。
- 提供悬浮按钮、选区翻译、模式切换。

关键流程：

```js
scanPage();
translateVisibleBlocks();
serializeBlock(block);
chrome.runtime.sendMessage({ type: "TRANSLATE_BLOCKS", blocks });
renderTranslation(block);
```

### background service worker

`background.js` 负责：

- 读取和保存设置。
- 生成缓存 key。
- 分段请求模型。
- 限速队列。
- 失败重试。
- 调用 OpenAI-compatible Chat Completions API。

翻译入口：

```js
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  routeMessage(message, sender).then(sendResponse);
  return true;
});
```

### popup

`popup/` 提供快速操作：

- 翻译当前页面。
- 重新识别内容。
- 切换显示模式。
- 打开设置页。

### options

`options/` 提供配置：

- API Endpoint。
- API Key。
- Model。
- 请求字符上限。
- 请求间隔。
- 重试次数。
- 是否允许主动选中的代码文本发送翻译。

## 7. 翻译 prompt 设计

当前系统 prompt 的原则：

- 角色：专业软件工程技术翻译。
- 目标语言：简体中文。
- 风格：自然、准确、适合中文开发者阅读。
- 保留术语：React、TypeScript、middleware、hook、runtime、API、CLI 等。
- 不翻译：代码、命令、变量名、函数名、类名、文件名、路径、包名、API 名称。
- HTML 输入：保留标签结构、链接、表格、列表、引用、标题、图片，只翻译文本。
- 占位符：`GH_KEEP_*` 必须逐字保留。
- 输出：只返回译文，不解释策略，不加 Markdown fence。

Prompt 在 `background.js` 的 `buildMessages()` 中实现。

## 8. GitHub 页面内容识别策略

当前识别选择器包括：

- `article.markdown-body`
- `.markdown-body`
- `.js-issue-title`
- `.js-discussion-title`
- `.js-comment-body`
- `.comment-body`
- `.commit-title`
- `.commit-desc`
- `.release-header h1`
- `[data-testid='issue-title']`
- `[data-testid='pull-request-title']`

过滤规则：

- 不处理插件自身 UI。
- 不处理不可见元素。
- 不处理太短文本。
- 不处理没有明显英文字符的文本。
- 对嵌套内容去重，避免 README 或评论重复翻译。

页面是动态应用，插件使用 `MutationObserver` 延迟重新扫描，适配 GitHub 的 PJAX/动态渲染。

## 9. Markdown 与代码块保护策略

Markdown 在 GitHub 上已经渲染为 HTML，所以插件采用“翻译 HTML 文本节点、保留 HTML 结构”的方式。

保护流程：

1. clone 原始内容节点。
2. 移除插件 UI、复制按钮等噪声。
3. 遍历 DOM。
4. 遇到 `pre`、`code`、`kbd`、`samp`、`svg` 等保护节点时，替换为 `GH_KEEP_0` 这类占位符。
5. 只把带占位符的 HTML 发送给模型。
6. 模型返回译文后，先清洗返回 HTML，再在本地恢复原始代码块 HTML。

这样可以保留：

- 标题层级。
- 列表。
- 表格。
- 链接。
- 图片。
- 引用块。
- 代码块内容。

## 10. 缓存与性能优化方案

- 使用 `chrome.storage.local` 存储翻译缓存。
- 缓存 key 使用 `SHA-256`，包含 prompt 版本、provider、endpoint、model、目标语言、内容类型和原文。
- 默认最多保留 600 条缓存。
- 只翻译视口内前 12 个可见区块，避免一次性翻译整页。
- 悬停按钮支持单个区块翻译。
- 请求队列串行执行，避免触发 API 速率限制。
- 支持 `rateLimitMs` 控制请求间隔。
- 支持 `retryCount` 指数退避重试。
- 长文本按段落或块级 HTML 标签分段。

## 11. 隐私与安全设计

- content script 只运行在 `github.com`。
- 默认不发送代码块内容。
- 用户主动选中代码时，也默认不发送；需要在设置中开启。
- API Key 存储在 `chrome.storage.sync`，不会写入日志。
- 错误信息会过滤常见 API Key 形态。
- 不读取、不收集 GitHub 账号信息。
- 不上传页面中的隐藏内容。
- 不在控制台输出敏感内容。
- 自定义 API Endpoint 通过 `optional_host_permissions` 按需申请访问权限。
- 设置页明确提示哪些内容会发送到翻译服务。

## 12. 后续可扩展功能

- 支持多 provider 适配器：OpenAI、Azure OpenAI、DeepSeek、Gemini、Anthropic-compatible 网关。
- 支持术语表：例如 repository、workflow、runner、middleware 的固定译法。
- 支持私有仓库隐私模式：默认只翻译标题和用户选区。
- 支持页面级翻译进度队列。
- 支持译文质量反馈和单段重新生成。
- 支持“只翻译 README / 只翻译评论 / 只翻译 Release notes”的过滤器。
- 支持保留英文术语 hover 解释。
- 支持团队共享术语表。
- 支持本地模型或企业内网翻译网关。

## 开发与校验

这个版本不依赖构建工具，可直接加载为解压扩展。修改代码后，在 Chrome 扩展管理页点击刷新扩展，再刷新 GitHub 页面即可。

推荐静态检查：

```bash
node --check background.js
node --check content.js
node --check popup/popup.js
node --check options/options.js
```
