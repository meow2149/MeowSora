<p align="center">
  <img src="resources/icons/app-icon.png" width="112" height="112" alt="MeowSora 应用图标">
</p>

<h1 align="center">MeowSora</h1>

<p align="center">MeowSora 是一款适用于 macOS 和 Windows 的桌面应用。你可以和一位 AI 助手一起写代码、跑测试，也可以把多位助手拉进群聊分工协作。</p>

<p align="center">
  <a href="https://github.com/meow2149/MeowSora/releases"><strong>下载 MeowSora</strong></a> ·
  <a href="#安装">安装</a> ·
  <a href="#主要功能">主要功能</a> ·
  <a href="#快速上手">快速上手</a> ·
  <a href="README.md">English</a>
</p>

## 安装

打开 [GitHub 下载页面](https://github.com/meow2149/MeowSora/releases)，在 **Assets** 下找到适合你电脑的安装包。文件名中的 `<version>` 代表版本号。MeowSora 不支持 Linux。

| 你的电脑              | 下载文件                       | 安装方法                                         |
| --------------------- | ------------------------------ | ------------------------------------------------ |
| 搭载 Apple 芯片的 Mac | `MeowSora-<version>-arm64.dmg` | 打开磁盘映像，把 MeowSora 拖入“应用程序”文件夹。 |
| Windows x64 电脑      | `MeowSora-<version>-x64.exe`   | 双击安装包，按提示完成安装。                     |

**Windows 用户**请在发布列表中查找带有 `.exe` 文件的版本。Windows 安装包完成签名后会单独发布。如果需要助手执行命令，请安装 [Git for Windows](https://gitforwindows.org/) 并启用 Bash。

你无需注册 MeowSora 账号。开始对话前，可以连接你常用的模型服务，也可以用 [Ollama](https://ollama.com/download) 或 [LM Studio](https://lmstudio.ai/download) 在电脑上运行本地模型。

## 主要功能

刚接手一个项目，可以让助手带你读懂代码。遇到问题，也可以直接描述你想修复的故障或添加的功能。每位助手做了什么、改了哪些文件、测试结果如何，都能在同一段对话里查看。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/group-chat-dark.png">
  <img src="docs/images/group-chat-light.png" width="100%" alt="群聊中，Nova 为搜索框添加 Esc 快捷键，Pip 报告三项测试通过，Sora 说明如何验证改动。">
</picture>

<p align="center"><em>在这个例子里，Nova 让 Esc 键清空搜索框，Pip 验证光标仍留在输入框内，Sora 汇总结果。</em></p>

| 你可以做什么           | 具体用法                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **让助手直接处理项目** | 选好文件夹后，让助手查找代码、修改文件、执行命令或运行测试。也可以附上文件和截图来说明问题。                        |
| **给助手分配不同角色** | 为每位助手单独设置指令、模型和工具。同一个群聊可以同时使用在线模型和本地模型。                                      |
| **让多位助手分工**     | 可以让协调者分配任务，让应用自动选择合适的助手，或用 `@助手名` 指定谁来回复。互不依赖的任务可以同时进行。           |
| **查看进度和改动**     | 在对话里查看命令、测试输出和文件差异。打开**任务**页面，可以暂停、继续、停止任务，或只重试未完成的步骤。            |
| **分开讨论不同问题**   | 和同一位助手开启多段独立对话。在**记忆**里决定哪些偏好只对某位助手、某个群聊或某个项目生效，哪些可以全局共享。      |
| **添加技能和工具**     | 用**技能**保存可重复使用的指令，通过 **MCP** 连接外部工具。浏览网页需要自行配置 Playwright MCP 服务器并分配给助手。 |
| **了解模型用量**       | 在**用量**页面按日期和模型查看消耗的 Token 数量。有定价信息时，还能查看预估费用。                                   |

## 快速上手

> [!IMPORTANT]
> 助手使用当前系统账户的权限，可以直接读写文件、执行命令和使用已连接的服务，操作前不会逐项征求确认。工作文件夹只决定从哪里开始执行任务，无法限制助手的访问范围。第一次使用时，建议先拿项目副本试一试。

1. 打开 MeowSora，点击**连接模型**，选择模型服务、兼容 OpenAI 的 API、Ollama 或 LM Studio。使用本地模型时，请先启动对应的模型服务。
2. 根据提示登录或输入 API 密钥，选择或填写模型 ID。点击**测试连接**，确认成功后点击**保存连接**。
3. 按 **Esc** 回到默认助手 Sora 的对话。打开**对话菜单（⋯）→ 更改文件夹**，选中项目文件夹。可以先发下面这条消息。

> 这个项目是做什么的？请帮我选出最值得先读的三个文件，分别解释原因。先不要修改文件。

想试试群聊，可以通过**新建（+）→ 新建助手**添加一位名叫 Nova 的代码审查助手。再选择**新建（+）→ 新建群聊**，勾选 Sora 和 Nova，设置群聊的工作文件夹。输入 `@Nova` 可以单独请 Nova 回复，输入 `@everyone` 可以同时听听两位助手的意见。

## 数据与隐私

对话、附件、任务、记忆和设置保存在你的电脑上。你连接的模型和工具可能会收到消息、相关记忆和文件内容。启用技能或 MCP 服务器前，请先确认其来源和用途。

<details>
<summary>可以导出哪些数据？哪些改动能还原？</summary>

在**设置 → 数据 → 导出对话数据**中，可以导出联系人、对话文本和记忆。文件中可能包含助手指令和本地路径，不包含凭据、附件、任务、用量、工具日志、模型连接和扩展。导入前可以预览，已有的记录会自动跳过。

点击**查看更改**可以核对并还原已记录的文件改动。如果文件后来又被修改过，MeowSora 会保留后续修改。还原只影响文件内容，无法撤销外部服务上的操作。执行命令时，应用只能跟踪部分小型文本文件，重要项目请另行备份。

</details>

<details>
<summary>如何更新应用？</summary>

已签名的稳定版会在启动时检查更新，并在后台下载。打开**设置 → 关于**可以查看进度、重试或重启安装，也可以等退出应用时再安装。在**设置 → 通用**中可以关闭自动检查。预览版和测试版需要手动更新。

更新请求会发送到 GitHub Releases，不包含对话、项目文件或模型凭据。GitHub 会收到 IP 地址等网络信息。详情见 [GitHub 隐私声明](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)和 [MeowSora 代码签名政策](docs/CODE_SIGNING.md)。

</details>

## 使用帮助

在**设置 → 通用**中可以切换英语和简体中文，也可以更改主题。如果模型没有响应，请先到**设置 → 模型服务**检查连接。[反馈问题](https://github.com/meow2149/MeowSora/issues/new)时，请提供操作系统、应用版本和复现步骤，并移除私人信息。

## 从源码构建

准备好 Git、Node.js 24.23 或更高版本，以及 [package.json](package.json) 中指定的 pnpm 版本。

```sh
git clone https://github.com/meow2149/MeowSora.git
cd MeowSora
pnpm install --frozen-lockfile
pnpm dev
```

[构建与测试指南](docs/BUILDING.md) · [产品需求文档](docs/PRD.md) · [开发规范](AGENTS.md)

## 致谢与许可

MeowSora 使用 [Pi](https://github.com/earendil-works/pi) 运行编程助手，使用 [Bloub](https://github.com/NorbertBodziony/bloub) 展示动态头像。

MeowSora 采用 [Apache License 2.0](LICENSE)。[Pi](resources/Pi-LICENSE.txt)、[Bloub](resources/Bloub-LICENSE.txt)、[Lobe Icons](resources/LobeIcons-LICENSE.txt) 等第三方组件保留各自的许可证。发布非官方版本时，请明确标注来源，避免让用户误以为该版本由 MeowSora 官方发布或认可。
