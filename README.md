# 🛡️ 思维链正则隔离盾 (Thinking Regex Shield)

一款超轻量（约 5 KB、零外部依赖）的 SillyTavern 原生扩展，**彻底阻止全局正则、预设正则与角色局部正则误触发 `<thinking>` / `<think>` 思考块内部内容**。

---

## 🎯 解决什么痛点？

玩带有 **前端状态栏（如 MVU `<StatusPlaceHolderImpl/>`）、前端交互界面、小剧场或自定义标签正则** 的角色卡时，如果开启了 CoT 思维链（`<thinking>...</thinking>` / `<think>...</think>`），模型经常会在思考过程里“提到”或“复述”这些标签（比如思考里写了 `等会儿末尾记得输出 <StatusPlaceHolderImpl/>` 或 `<UpdateVariable>`）：

- **安装前**：正则引擎不区分思考块和正文，会直接把思考块里的标签提前匹配替换，导致**状态栏/前端卡片在思考框里炸出来、代码错乱、甚至破坏整楼 DOM 排版**。
- **安装后**：思考块内部正文在正则与 Markdown 渲染期间被自动隔离，**任何全局/预设/角色正则都不会误伤思考内容**；同时保留外层 `<thinking>` / `<think>` 标签，**各类 CoT 折叠/美化正则照常生效**，流式输出（未闭合思考块）期间同样全程保护。

---

## ⚙️ 工作原理（SillyTavern 原生渲染钩子）

利用 SillyTavern 原生 `messageFormatter` 渲染管线（零侵入、不改原始聊天记录）：

1. **`BEFORE_REGEX (EARLIEST)`**：在所有正则执行之前，将 `<thinking>...</thinking>` / `<think>...</think>`（含预填充无开头标签、流式输出未闭合状态）内部正文暂存，并替换为无害的纯字母数字占位符，保留外层标签供 CoT 美化正则正常匹配。
2. **`AFTER_MARKDOWN (LATEST)`**：在所有正则与 Markdown 解析完毕、进入最终渲染前，安全转义（`&`, `<`, `>`）并无损还原思考正文（自动兼容 `<textarea>` 内保留原始换行与普通容器内转 `<br>`）。

---

## 🚀 安装方法

### 方式一：SillyTavern 一键安装（推荐）
1. 打开 SillyTavern → 右上角 **扩展（Extensions）** → **安装扩展（Install extension）**。
2. 粘贴本仓库的 GitHub URL，点击安装。
3. 按 **`Ctrl + F5`** 强刷页面即可生效（无需任何额外配置）。

### 方式二：手动安装
1. 下载本仓库代码并解压为 `thinking-regex-shield` 文件夹。
2. 放入 `SillyTavern/data/default-user/extensions/`（或全用户目录 `SillyTavern/public/scripts/extensions/third-party/`）。
3. 重启酒馆或按 `Ctrl + F5` 刷新即可生效。

---

## 🔍 如何验证已生效

打开浏览器开发者工具（`F12` → Console），看到以下日志即代表隔离盾已成功挂载：

```text
[thinking-regex-shield] Registered BEFORE_REGEX + AFTER_MARKDOWN thinking shield hooks.
```

> **版本要求**：需要支持 `SillyTavern.getContext().messageFormatter` 的 SillyTavern 版本（1.13+ 近期版本均已原生内置）。

---

## 🧪 自动化单元测试（82/82）

仓库内置基于 Node.js 原生 `node:test` 的零依赖测试套件，覆盖闭合块、Prefill 缺开标签、流式未闭合块、嵌套闭合标签防截断、恶意业务正则隔离、`<textarea>` 内外分治还原、XSS 转义与 32 条防泄漏上限：

```bash
npm test
```

---

## 📄 License

MIT
