<p align="center">
  <img src="resources/icons/app-icon.png" width="112" height="112" alt="MeowSora 应用图标">
</p>

<h1 align="center">MeowSora</h1>

<p align="center">MeowSora 是一款适用于 macOS 和 Windows 的桌面应用。你可以和一位 AI 助手一起写代码、跑测试，也可以把多位助手拉进群聊分工协作。</p>

<p align="center">
  <a href="https://github.com/meowsora/meowsora/releases"><strong>下载 MeowSora</strong></a> ·
  <a href="#安装">安装</a> ·
  <a href="#主要功能">主要功能</a> ·
  <a href="#快速上手">快速上手</a> ·
  <a href="README.md">English</a>
</p>

## 安装

从 [GitHub Releases](https://github.com/meowsora/meowsora/releases) 下载 MeowSora。搭载 Apple 芯片的 Mac 请选择 `.dmg`，Windows x64 请选择 `.exe`。

安装包已包含 Codex 引擎，无需另装 Codex。用浏览器登录 ChatGPT 后，即可选择账号可用的 OpenAI 模型。电脑上已有的 Codex 也可以照常使用。

## 主要功能

刚接手一个项目，可以让助手带你读懂代码。遇到问题，也可以直接描述你想修复的故障或添加的功能。每位助手做了什么、改了哪些文件、测试结果如何，都能在同一段对话里查看。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/group-chat-dark.png">
  <img src="docs/images/group-chat-light.png" width="100%" alt="群聊中，Nova 为搜索框添加 Esc 快捷键，Pip 报告三项测试通过，Sora 说明如何验证改动。">
</picture>

<p align="center"><em>在这个例子里，Nova 让 Esc 键清空搜索框，Pip 验证光标仍留在输入框内，Sora 汇总结果。</em></p>

| 你可以做什么           | 具体用法                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| **让助手直接处理项目** | 选好文件夹后，让助手查找代码、修改文件、执行命令或运行测试。也可以附上文件和截图来说明问题。           |
| **给助手分配不同角色** | 为每位助手设置独立的指令、OpenAI 模型和思考强度。                                                      |
| **让多位助手分工**     | 让协调者分配工作，或用 `@助手名` 指定谁来回复。互不依赖的步骤可以同时进行。                            |
| **查看进度和改动**     | 在对话里查看命令、测试输出和文件差异。回复过程中可以继续补充要求，也可以随时停止。                     |
| **分开讨论不同问题**   | 和同一位助手开启多段独立对话。在**记忆**里决定哪些偏好只对某位助手、群聊或项目生效，哪些可以全局共享。 |
| **添加技能和工具**     | 在**扩展**里安装技能、连接 MCP 服务器。所有助手都能使用已启用的扩展。                                  |
| **了解模型用量**       | 在**设置 → 用量**里按日期和模型查看 Token 用量。账号提供剩余额度时，侧边栏会显示额度环。               |

## 快速上手

> [!IMPORTANT]
> 助手使用当前系统账户的权限，可以直接读写文件、执行命令和使用已连接的服务，操作前不会逐项征求确认。工作文件夹只决定从哪里开始执行任务，无法限制助手的访问范围。第一次使用时，建议先拿项目副本试一试。

1. 打开 MeowSora，点击**使用 ChatGPT 登录**，在浏览器里完成授权。
2. 在**设置 → 账号与模型**中选择默认模型和思考强度，也可以保留账号默认值。
3. 按 **Esc** 回到默认助手 Sora 的对话。打开**对话菜单（⋯）→ 更改文件夹**，选中项目文件夹。可以先发下面这条消息。

> 这个项目是做什么的？请帮我选出最值得先读的三个文件，分别解释原因。先不要修改文件。

想试试群聊，可以通过**新建（+）→ 新建助手**添加一位名叫 Nova 的代码审查助手。再选择**新建（+）→ 新建群聊**，勾选 Sora 和 Nova，设置群聊的工作文件夹。输入 `@Nova` 可以单独请 Nova 回复，输入 `@everyone` 可以同时听听两位助手的意见。

## 数据与隐私

内置 Codex 将登录信息、配置和会话记录保存在 MeowSora 专用目录中，不会自动导入电脑上已有的 Codex 配置。群聊中的每位助手都有独立会话。MeowSora 在本机保存群聊时间线、对话搜索索引、附件、记忆和设置。退出账号后，本机数据仍会保留。

OpenAI 和你使用的工具可能会收到消息、相关记忆和文件内容。启用技能或 MCP 服务器前，请先确认来源和用途。MCP 密钥通过环境变量名引用，支持 OAuth 的服务器可以通过浏览器登录。

<details>
<summary>可以导出哪些数据？哪些改动能还原？</summary>

在**设置 → 数据 → 导出对话数据**中，可以导出联系人、对话文本和记忆。文件中可能包含助手指令和本地路径，不包含凭据、附件、用量、工具日志和扩展。导入前可以预览，已有的记录会自动跳过。

点击**查看更改**可以核对并还原已记录的文件改动。如果文件后来又被修改过，MeowSora 会保留后续修改。还原只影响文件内容，无法撤销外部服务上的操作。执行命令时，应用只能跟踪部分小型文本文件，重要项目请另行备份。

</details>

<details>
<summary>如何更新应用？</summary>

已签名的稳定版会在启动时检查更新，并在后台下载。打开**设置 → 关于**可以查看进度、重试或重启安装，也可以等退出应用时再安装。在**设置 → 通用**中可以关闭自动检查。预览版和测试版需要手动更新。

更新请求会发送到 GitHub Releases，不包含对话、项目文件或模型凭据。GitHub 会收到 IP 地址等网络信息。详情见 [GitHub 隐私声明](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)和 [MeowSora 代码签名政策](docs/CODE_SIGNING.md)。

</details>

## 使用帮助

在**设置 → 通用**中可以切换英语和简体中文，也可以更改主题。如果模型没有响应，请先到**设置 → 账号与模型**刷新模型列表。[反馈问题](https://github.com/meowsora/meowsora/issues/new)时，请提供操作系统、应用版本和复现步骤，并移除私人信息。

## 从源码构建

准备好 Node.js 24.23 或更高版本，以及 [package.json](package.json) 中指定的 pnpm 版本。

```sh
git clone https://github.com/meowsora/meowsora.git
cd meowsora
pnpm install --frozen-lockfile
pnpm dev
```

[构建与测试指南](docs/BUILDING.md) · [产品需求文档](docs/PRD.md) · [开发规范](AGENTS.md)

## 致谢与许可

MeowSora 使用 [OpenAI Codex](https://github.com/openai/codex) 运行编程助手，使用 [@meowsora/bloub](https://www.npmjs.com/package/@meowsora/bloub) 展示动态头像。

MeowSora 采用 [Apache License 2.0](LICENSE)。[Codex](resources/Codex-LICENSE.txt)、[ripgrep](resources/Ripgrep-LICENSE.txt)、[Bloub](resources/Bloub-LICENSE.txt)、[Lobe Icons](resources/LobeIcons-LICENSE.txt) 等第三方组件保留各自的许可证。发布非官方版本时，请明确标注来源，避免让用户误以为该版本由 MeowSora 官方发布或认可。
