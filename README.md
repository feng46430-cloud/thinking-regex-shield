# Thinking Regex Shield（思维链正则隔离盾）

一款零外部依赖（约 5 KB）的 SillyTavern 原生渲染管线扩展，利用 `messageFormatter` 首尾双钩子**在物理层隔离 `<thinking>` / `<think>` 思考块内部文本与全局/预设/角色业务正则**，同时无损保留外层标签供 CoT 折叠美化规则正常工作。

---

## 一、核心痛点与根因分析

在使用包含前端状态栏（如 MVU `<StatusPlaceHolderImpl/>`）、交互卡片或自定义 XML/宏标签的角色卡并开启 CoT 思维链时，模型常在思考阶段复述或规划目标标签（例如在 `<thinking>` 内写下 `末尾需要输出 <StatusPlaceHolderImpl/> 与 <UpdateVariable>`）：

- **根因**：宿主默认渲染管线对整条消息字符串无差别依次执行全局正则、预设正则、角色局部正则与 Markdown 解析，不区分“模型内部思考区”与“对外正文区”。
- **未隔离后果**：业务正则提前命中思考块内的标签草稿，导致前端状态栏或脚本组件在思考框内部异常渲染、闭合错位，甚至在流式输出（未闭合 `<thinking>`）阶段击穿整楼 DOM 结构。

---

## 二、双钩子“留壳藏芯”架构与关键工程权衡

```mermaid
flowchart LR
    RAW["原始消息 / 流式分片<br/>&lt;thinking&gt;草稿含业务标签&lt;/thinking&gt;正文"] --> H1["BEFORE_REGEX (EARLIEST)<br/>留壳藏芯：仅将思考芯替换为<br/>THSHIELDTOKEN{id}END"]
    H1 --> RX["全局 / 预设 / 角色正则 + Markdown<br/>CoT 外壳美化正常命中<br/>思考芯 0 误触"]
    RX --> H2["AFTER_MARKDOWN (LATEST)<br/>HTML 安全转义 (&amp; &lt; &gt;) +<br/>&lt;textarea&gt; 内外换行分治还原"]
    H2 --> DOM["DOMPurify 消毒与最终上屏"]
```

### 四项边界工程决策

1. **留壳藏芯（Shell-Preserved Stashing）**：`BEFORE_REGEX` 仅抽离标签内部正文替换为纯字母数字令牌 `THSHIELDTOKEN<id>END`，保留外层 `<thinking>...</thinking>` 壳体，使第三方 CoT 折叠框/`<details>`/`<textarea>` 美化正则无需任何改动即可照常匹配。
2. **三态全覆盖与防嵌套提前截断**：
   - **标准闭合态**（`CLOSED_PAIR_RE`）：贪婪匹配至**最后一个**闭合标签，防止模型在思考中引用字面量 `` `</thinking>` `` 时把后半段思考暴露给业务正则；
   - **Prefill 缺开标签态**（`CLOSED_ONLY_RE`）：兼容 Assistant Prefill 将 `<thinking>` 放在提示词末尾、返回正文直接以思考内容开头的场景；
   - **流式未闭合态**（`STREAMING_OPEN_RE`）：生成中途尚未输出 `</thinking>` 时全程保护流式分片不炸版。
3. **`<textarea>` 内外换行分治还原**：部分 CoT 美化正则会将思考块包裹进 `<textarea>`，部分则包裹进 `<details>/<div>`。`AFTER_MARKDOWN` 先定位 `<textarea>` 内部保留原始 `\n` 换行，再对容器外剩余令牌执行 `\r?\n -> <br>` 转换，兼顾两类美化方案的排版正确性且统一转义 `& / < / >` 阻断 XSS。
4. **异常中断防泄漏上限**：若第三方扩展在管线中途抛出未捕获异常导致某轮 `AFTER_MARKDOWN` 未触发，`stash` 哈希表设有 `32` 条硬上限自动清零保护，杜绝长程会话内存无限增长。

---

## 三、安装与生效验证

### 方式一：SillyTavern 扩展面板安装（推荐）
1. 打开 SillyTavern → 右上角 **扩展（Extensions）** → **安装扩展（Install extension）**。
2. 粘贴仓库地址 `https://github.com/feng46430-cloud/thinking-regex-shield` 并确认安装。
3. 按 **`Ctrl + F5`** 强制刷新页面即可自动挂载（零配置项）。

### 方式二：手动放入目录
将本仓库克隆或解压至 `SillyTavern/data/default-user/extensions/thinking-regex-shield/`（或 `SillyTavern/public/scripts/extensions/third-party/thinking-regex-shield/`），刷新浏览器即可。

### 验证挂载状态
打开浏览器开发者工具（`F12` → Console），出现以下日志即表示双钩子已挂载（要求支持 `SillyTavern.getContext().messageFormatter` 的 SillyTavern `1.13+` 版本）：

```text
[thinking-regex-shield] Registered BEFORE_REGEX + AFTER_MARKDOWN thinking shield hooks.
```

---

## 四、零依赖自动化单元测试（82 / 82）

仓库内置基于 Node.js 原生 `node:test` + `node:vm` 沙盒的 82 项断言测试套件，覆盖闭合块、Prefill 缺开标签、流式未闭合分片、思考内嵌闭合标签防截断、业务状态栏正则隔离、`<textarea>` 内外换行分治、HTML 转义防注入及 `stash > 32` 防泄漏保护：

```bash
npm test
```

---

## License

Released under the [MIT License](./LICENSE).
