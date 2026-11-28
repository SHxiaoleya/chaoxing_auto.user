# 学习通章节测验 · 批量随机作答（油猴版）

一个跑在油猴（Tampermonkey / Violentmonkey）里的用户脚本：在学习通网页版课程章节页，点一次「开始」就自动逐章进入「章节测验」、随机勾选选项、提交并读取分数。

**它只随机蒙，不抓答案、不刷高分。** 均分通常落在 25–40，必然出现 0 分。

- 文件名：`chaoxing_auto.user.js`
- 版本：`1.0.0`
- 适用域：`*://*.chaoxing.com/*`
- 运行时机：`document-idle`

---

## ⚠️ 免责声明（请务必先读）

> **使用本脚本即表示你已阅读、理解并自行承担全部风险。**

1. **仅限学习与技术研究用途。** 本项目用于演示浏览器用户脚本、跨 iframe 通信（`postMessage` 多帧转发）、DOM 自动化等技术点，不得用于**替考、代刷、营利性代做**等行为。
2. **仅限你自己的账号。** 请勿在他人账号、他人设备上运行；脚本不读取、不保存、不上传任何密码、Cookie 或账号信息。
3. **提交是真实的、通常不可撤销。** 脚本点击的「提交」会真实写入你的学习记录，可能影响平时分、成绩与课程评定。**是否运行由你自行判断并承担全部后果。**
4. **分数完全不可控。** 选项是随机点的，脚本不解析题目、不获取正确答案、不保证及格，也做不到。
5. **可能违反课程或平台规则。** 许多课程明确要求独立完成。若课程/学校/平台禁止自动化操作，请**不要**使用本脚本。由此产生的学术诚信处理、成绩作废、账号处罚等风险，与本项目作者无关。
6. **无任何担保。** 学习通页面结构与接口随时可能改版，脚本可能失效、误点、甚至提交出错误答案。作者不对任何直接或间接损失（成绩、数据、时间、设备等）承担责任。
7. **合规责任自负。** 你应自行确认所在地区法律法规、学校规定与平台服务条款是否允许此类操作。

**如果你不接受以上任一条，请立即删除本文件并不使用本脚本。**

---

## 功能特性

| 功能 | 说明 |
| --- | --- |
| 总开关 | 默认关闭。首次运行会弹出注意事项弹窗，勾选后才启用，避免误触 |
| 预演模式 | 只扫描目录、打印章节计划，**不作答、不提交**，用来先看清会动几章 |
| 批量执行 | 逐章：点目录 → 点「章节测验」标签 → 随机作答 → 提交 → 二次确认 → 读分 |
| 随机作答 | 支持单选 `.num_option`、多选 `.num_option_dx`、判断题（`data=true/false`）、填空题（文本域/输入框） |
| 范围控制 | 可勾选「含已完成章节」；可指定起始章节（如 `4.1`）、指定最多处理章数 |
| 过程可见 | 面板内实时日志（带时间戳），结束后输出汇总与平均分 |
| 随时停止 | 「停止」按钮软中断，或在运行中关掉总开关即自动停止 |
| 可拖动面板 | 拖标题栏移动，点 `—` 收起/展开；所有状态写入本地存储，刷新后保留 |
| 调试接口 | 控制台可用 `__cxAutoKit` 手动调用各处理函数（见下文） |

---

## 安装

1. 浏览器安装 **Tampermonkey**（Chrome / Edge / Firefox / Safari）或 **Violentmonkey**。
2. 打开扩展管理页 → 新建脚本 → 清空模板。
3. 把 `chaoxing_auto.user.js` 的**全部内容**粘贴进去，`Ctrl+S` 保存。
4. 打开 `*.chaoxing.com` 并登录，进入任意课程的**章节学习页**（URL 含 `/mycourse/studentstudy`）。

> 也可以直接把 `.user.js` 文件拖进浏览器窗口，油猴会提示安装。
> 脚本不依赖任何 Node 环境、包管理器或构建步骤，单文件即全部。

---

## 使用

1. 进入课程章节页，右下角出现「学习通批量作答」面板，同时弹出**首次注意事项**。
2. 阅读后点「我已了解，启用」→ 打开总开关（显示「已启用」）。
3. 先点 **预演**：日志会列出目录项数、待完成章节数、本次计划处理的章节清单。确认无误再继续。
4. 点 **开始**，脚本自动逐章执行。日志会打印每章的作答结果、提交状态与得分。
5. 需要中断时点 **停止**（会在当前章节处理完后退出），或关闭总开关。

面板选项：

- **含已完成章节**：默认只处理「N 个待完成任务点」中 N > 0 的章节；勾选后全部章节都做。
- **起始**：从标题以此开头的章节开始，例如填 `4.1`。
- **最多**：最多处理几章，留空表示不限。

油猴菜单里还有：`显示/收起面板`、`查看注意事项`、`重置首次提示`。

---

## 工作原理

```
顶层框架（课程页）
  └─ 引擎：读目录、点章节、调度、汇总日志
       │  postMessage({__cx:'cx-cmd', rid, action, payload, target})
       ▼
  所有 iframe（脚本在每个 frame 各跑一份）
       ├─ 收到命令 → 先向下转发给自己的子框架（穿透多层 iframe）
       └─ target 为空或是自己 → 执行处理器 → 回传 {__cx:'cx-res', rid, from, data}
```

关键设计点：

1. **全帧运行 + 逐层转发**：跨域 iframe 拿不到 `contentDocument`，所以脚本在所有 frame 各注册一份，靠 `postMessage` 下发命令并由子框架继续下传，自动穿透多层嵌套。
2. **定向执行避免重复提交**：需要回话的命令带 `target=<帧实例 id>`，只有那一帧动手。测验提交后 iframe 会跳转到批阅页、帧实例更换，所以「读分」改回广播方式收集。
3. **去重**：每个 frame 用 `rid|MYID` 标记已处理命令，`handled` 集合挡住重复投递与自身广播回环。
4. **可见性判断**：`#workpop` 是 `position: fixed`（`offsetParent` 恒为 null），因此一律用 `getBoundingClientRect()` + `getComputedStyle()` 判断元素是否真正可见；提交按钮、确认弹窗都依赖它。
5. **写入校验**：点选后检查隐藏域 `input[name=answer<qid>]` 的值，没写入就再点一轮（最多 2 轮），仍失败记为 `写入失败`。
6. **无 eval**：学习通页面带 CSP，脚本内部不使用字符串表达式求值，全部为真实函数引用。
7. **存储降级**：优先 `GM_getValue / GM_setValue`，直接注入（无油猴 API）时退化为 `localStorage`（键前缀 `cxauto_`）。

### 支持的题型

| 题型 | 识别方式 | 处理 |
| --- | --- | --- |
| 单选 | `.num_option` | 随机点 1 项 |
| 多选 | `.num_option_dx`、`li[role=checkbox]` 或 `answertype=1` | 随机点 2~n 项 |
| 判断 | `data=true / false` | 随机点 1 项 |
| 填空 | `textarea`、`input[type=text]` | 空框填入 `略` 并触发 `input/change` 事件 |

---

## 与 Node / CDP 版脚本的差异

油猴版与原 CDP（Chrome DevTools Protocol）方案的区别：

| | CDP 版 | 油猴版（本脚本） |
| --- | --- | --- |
| 注入方式 | 浏览器外部用 `Page.createIsolatedWorld` 深入任意 iframe | 页面内脚本，每个 frame 各跑一份 |
| 跨域 iframe | 可直接操作 | 不能读 `contentDocument`，改用 `postMessage` 逐级转发 |
| 前置条件 | 需 `--remote-debugging-port`、另起浏览器实例 | 装油猴即可 |
| 接触面 | 可能触碰 Cookie 库等浏览器数据 | 不读密码、不碰 Cookie、不上传数据 |

---

## 调试接口

脚本会把接口挂到 `window.__cxAutoKit`（优先 `unsafeWindow`），便于控制台自查：

```js
__cxAutoKit.version          // 版本号
__cxAutoKit.id               // 当前帧实例 id
__cxAutoKit.isTop            // 是否顶层框架
__cxAutoKit.state()          // 当前帧的测验状态（题目数、是否有提交按钮、分数…）
__cxAutoKit.scan()           // 向所有帧收集状态
__cxAutoKit.readCatalog()    // 读取并规范化章节目录
__cxAutoKit.call(action, payload, { target, waitMs })  // 手动下发命令
__cxAutoKit.exec(action, payload)                       // 本地直接执行处理器
__cxAutoKit.runBatch(opts, log)                          // 直接跑批量流程
__cxAutoKit.flags            // { running, stop, enabled }
```

调试接口在非课程页也会挂载；面板 UI 只在**顶层框架 + URL 含 `/mycourse/studentstudy`** 时创建。

---

## 已知限制

- 页面改版、章节页 DOM 变化会导致「未找到」「作答失败」，需同步更新选择器。
- 提交后需等待跳转与评分，脚本内置若干固定等待（约 1.2–4.5 秒/步）；网络慢时可能读不到分数。
- 只处理章节页内联测验，不处理考试、讨论、视频观看等其他任务点。
- 多选题的随机组合与「至少 2 项」策略纯属瞎猜，命中率没有保证。
- 单次批量上限 120 章的计划打印，超出部分仅执行不逐条打印。
- 脚本按顺序串行执行，不做并发——这是刻意设计，避免风控与状态错乱。

---

## 常见问题

**Q：点了「开始」没反应？**
A：先确认总开关已打开（显示「已启用」）。若刚运行过仍在跑，`running` 保护会拦下重复启动。

**Q：日志显示「目录 0 项」？**
A：页面还没加载完，或当前不是课程章节页。刷新后再试。

**Q：分数很低 / 全是 0 分？**
A：正常现象。随机作答不做任何题目理解，这是设计上的取舍。

**Q：能改造成抓正确答案吗？**
A：不能。本脚本不包含、也不计划包含任何答案获取逻辑。

---

## 许可证

本项目基于 **MIT License** 发布，完整文本见 [LICENSE](LICENSE)。

```
MIT License

Copyright (c) 2026 chaoxing-auto-kit

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

> MIT 许可只覆盖**代码**的使用与分发，**不构成**对使用行为的合法性背书。上文免责声明与许可条款并行有效：许可条款中的「AS IS」与责任免除，同样适用于因使用本脚本产生的一切后果。
