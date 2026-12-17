# Zackie 工作台

在 Obsidian 里打开一个主页，跟进今天的待办，浏览当前库的文件夹，接着读上次打开的笔记。可直接在空库启用，无需新建主页笔记或调整目录结构。

**[下载最新版](https://github.com/Zackie-D/obsidian-extend-zackie-hub/releases/latest)**  ·  [安装与升级](#安装与升级)  ·  [数据说明](#数据说明)  ·  [开发与发布](#开发与发布)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark.png">
  <img alt="Zackie 工作台的待办看板、文件夹、阅读频率和待办时间线" src="docs/home.png">
</picture>

*截图使用虚构的展览筹备项目和阅读记录。可切换查看 [浅色](docs/home.png) 和 [深色](docs/dark.png) 界面。*

## 安装与升级

支持 Obsidian 1.8.0 及以上版本，桌面和移动端共用一个安装包。

1. 到 [Releases](https://github.com/Zackie-D/obsidian-extend-zackie-hub/releases/latest) 下载附件 `zackie-workbench-版本号.zip`。标有 `Source code` 的文件是开发源码。
2. 解压后将整个 `zackie-workbench` 文件夹复制到当前笔记库的 `.obsidian/plugins/` 中。自定义过配置目录时，请用实际目录替换 `.obsidian`。
3. 重新打开 Obsidian，在「设置 → 第三方插件」中启用「Zackie 工作台」。下次打开库会自动进入工作台。也可以点击侧栏的晶石图标，或用命令面板执行「打开工作台」。

```text
.obsidian/plugins/zackie-workbench/
├── main.js
└── manifest.json
```

**升级旧版**时，先停用插件并备份 `data.json`，只替换上面的两个程序文件。页面和样式已经内嵌，旧的 `view.html` 可以保留。此版本与早期定制版使用相同的插件 ID，同一库只能启用其中一版。定制版用户可先用另一个库体验通用版。

## 使用

| 页面 | 常用操作 |
| --- | --- |
| 工作台 | 切换今天到期、已逾期或已完成的待办，查看最近阅读和 26 周阅读频率。 |
| 待办总览 | 设置 P0、P1、P2 优先级、执行人和日期。上下滚动时间线查看全部待办，点击超出当前周期的日期跳转。 |
| 工作文档 | 在当前库的 Markdown 文件中浏览目录、跳转章节，或在新标签页中阅读原文。 |
| 待读清单 | 给笔记加 `#待读` 或 `#read-later`，也可以直接放进「待读清单」文件夹。 |
| 设置中心 | 切换明暗外观、主题色和文件夹自动轮换。 |

### 从文件夹进入阅读

左右滑动或滚轮切换文件夹。点击后，选中的文件夹会移到中央并展开。左栏可查找目录与文档，右栏可阅读正文、切换篇目或打开新标签页。开启系统的减少动态效果后直接打开阅读窗口。

![双栏目录和只读文档](docs/reader.png)

折叠屏根据实际可用宽度排版。窄屏优先展示待办，阅读时点击左上角按钮展开目录。可用宽度达到 620 个 CSS 像素时，目录与正文并排显示。

### 可选功能

- **周报**　库里有名为「周报」的笔记或带 `#周报` 标签的笔记时，右上角会显示周报入口。其余情况显示最近更新。
- **全文检索**　可配合 Omnisearch 搜索。未安装时仍可使用内置搜索。
- **星系视图**　需要另行安装并启用兼容的 Galaxy View。它提供内嵌星系画布。
- **Codex 用量**　仅桌面端可用，默认关闭。右侧默认展示知识库概览。在设置中心确认开启后，插件才会从本机用户目录的 `.codex/sessions` 读取日志，在本机汇总用量和额度。无需 API 密钥。

## 数据说明

工作台只读浏览 Markdown 原文。看板待办独立保存，勾选待办不会改动笔记中的复选框。

插件会在自己的目录中生成 `data.json`，其中包含待办、笔记阅读路径与时间、外观偏好等信息。阅读记录在新增时保留最近 183 天，最多 5,000 条。Codex 开关按设备保存。插件不会自动向这个 GitHub 仓库上传笔记或使用数据。

若你的同步工具包含插件目录，`data.json` 也可能被同步。请勿把使用过的插件目录发给别人，分享时请使用 Releases 里的原始安装包。卸载前请备份需要保留的 `data.json`。

## 开发与发布

构建使用 Node.js 20 及以上版本和 npm，打包另需 Python 3.9 及以上版本。无需安装第三方构建依赖。

```sh
npm run build
npm test
npm run package
```

- `src/plugin.js` 包含插件入口、索引、视图和交互。`src/view.html` 与 `src/workbench.css` 提供界面。
- 构建将页面内嵌到 `dist/zackie-workbench/main.js`，同时复制 `manifest.json`。可将生成的整个文件夹放入测试库的插件目录。
- `npm test` 验证空库启动、目录和标签识别、已有数据与并发更新保护。`npm run package` 会先运行测试，再将两个程序文件打入 ZIP。
- 发布前同步更新 `package.json`、`manifest.json`、`versions.json` 和 `RELEASE.md`。推送与版本号一致的标签，例如 `1.8.0`。标签不加 `v` 前缀。[发布工作流](.github/workflows/release.yml)会构建、测试并核对上传的文件。

发布文件布局参考 [Obsidian 官方示例插件](https://github.com/obsidianmd/obsidian-sample-plugin#releasing-new-releases)。
