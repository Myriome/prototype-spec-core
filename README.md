# 原型规格核心

在本机运行 HTML 原型，在页面里查看 Markdown 规格和交互标注。页面无需构建。核心使用 Node.js、浏览器原生 API、parse5 和 Markdown-it。

## 创建并预览

需要 Node.js 22 或以上版本。

```sh
npm ci
node bin/prototype.js init "./我的原型"
node bin/prototype.js verify --workspace "./我的原型"
npm start -- --workspace "./我的原型"
```

打开终端显示的地址。已有原型可直接从 `verify` 或 `serve` 开始。安装 tarball 后，可用 `prototype-spec` 执行同样的子命令。省略 `--workspace` 时使用当前目录。

用 `init "./报名原型" --template journey` 创建可运行的多页流程。多页接入、独立端口和排错见[工作区指南](docs/workspace-guide.md)。

业务原型仓可启用[Git 提交前版本确认](docs/version-commit.md)，按暂存规格生成版本变更并记录人工确认。

## 工作区契约

原型目录由 `prototype.json` 注册页面。可参考[清单样例](example/prototype.json)和[编辑器 schema](prototype.schema.json)。

- 清单使用 `schemaVersion: 1`、工作区 `title` 和 `pages`。每页填写唯一 `id`、`title`、`entry` 和 `spec`。ID 使用小写字母开头，可包含数字和连字符。
- 完整模块可给页面登记相同的 `module` 和 `spec`。规格抽屉按页面读取，支持跨章查看和同版本全文下载。编写格式见[模块规格接入](docs/workspace-guide.md#模块规格接入)，审核和交付命令见[模块交付检查](docs/module-delivery.md)。
- HTML 入口放在 `pages/`，Markdown 规格放在 `specs/`，共享页面资源可放在 `assets/`。预览服务仅监听 `127.0.0.1`，页面脚本和样式从同源文件加载。启动时会提示登记了缺失入口或规格的页面。修改清单后重启预览。
- 页面用 `<link rel="stylesheet" href="/_prototype/ui.css">` 和 `<script defer src="/_prototype/drawer.js"></script>` 加载规格入口。可在页面上用 `data-prototype-tools` 指定按钮容器。
- 带有标注的规格使用 `## 交互标注点` 和 `ID | 名称 | 操作说明 | 预期结果` 四列表。每个 ID 在页面上对应唯一的 `data-interaction-id`。可以把锚点放在按业务状态显示的元素上，定位时抽屉会提示当前不可见或重复的锚点。
- 可在四列表前加一列 `标注编码`，为标注固定页内短码，如 `F01`。流水在每页每类独立计算，从 `01` 开始，至少两位，同页显式编码须唯一。缺省时沿用原七类自动编码。`E` 录入与配置、`S` 状态与反馈、`N` 导航与跳转通过显式短码登记。十类的选用规则与详情字段见[工作区指南](docs/workspace-guide.md#交互标注分类与详情)。
- 可在表格末尾添加 `全局编号`，填入已登记的 `AN-系统代码-六位流水`。例如内置待办示例使用合成编号 `AN-DEMO-000002`。抽屉读取规格中的固定编号，`verify` 检查格式和原型工作区内的重复编号。未登记全局编号的条目显示页内分类编码。
- 「页内徽标」为视口内可定位的控件显示短码。点击页内徽标直达对应卡片。抽屉也显示短码，悬停或键盘聚焦可查看已登记的完整编号，点击复制完整 `AN`。「复制描述」复制名称和该类型实际展示的字段。桌面定位时抽屉可换边避让，空间不足时可先操作目标，再点「返回标注」回到原条目。规格正文可从「页面规格」打开。

最小工作区可参考 [内置示例](example/)。独立工作区至少需要下面三个文件。

```text
prototype.json
pages/index.html
specs/index.md
```

在清单中把页面的 `entry` 指向 `pages/index.html`，`spec` 指向 `specs/index.md`。使用 `node bin/prototype.js verify --workspace "<原型目录>"` 检查规格、抽屉资源、静态 HTML 锚点、同文档章节和本地文件链接。抽屉样式须面向所有屏幕宽度。校验会按浏览器 HTML 解析规则解码属性值，忽略注释、模板内容和启用脚本时惰性的 `noscript` 内容。按条件渲染、焦点、滚动和业务行为可通过浏览器操作验证。

## 规格正文和资源边界

- 正文支持 Markdown 标题、嵌套列表、表格、强调、链接和代码块。反引号和波浪线围栏均须闭合。原始 HTML 作为文字显示，资源可用普通链接引用。
- 相对链接以 Markdown 文件所在目录为基准。例如 `specs/detail.md` 中的 `../assets/sample.json` 指向预览服务的 `/assets/sample.json`。同一份规格可用 `#操作规则` 链向同名标题。片段使用小写，空白合并为连字符，重复标题依次附加 `-2`、`-3`。外部链接可使用 HTTP、HTTPS 和 mailto。
- 预览服务提供已登记的 HTML 入口、已登记的 Markdown 规格，以及 `pages/` 和 `assets/` 中受支持的非 HTML 资源。这两个目录里的合规资源可通过本机 HTTP 直接读取，包括未单独登记的公开 mock。项目资料、凭据和内部笔记请放在预览目录之外。
- 非 HTML 资源目前支持 `.css`、`.js`、`.mjs`、`.json`、`.md`、`.svg`、`.png`、`.jpg`、`.jpeg`、`.gif`、`.webp`、`.ico` 和 `.woff2`。以点开头的路径段和符号链接不会作为预览资源提供。

## 常见问题

| 现象 | 检查 |
| --- | --- |
| 页面或资源返回 404 | 确认 HTML 已在 `prototype.json` 注册，资源在可预览目录且扩展名受支持。修改清单后重启。 |
| 抽屉按钮未出现，或页面样式与脚本未生效 | 检查页面接入的 `/_prototype/drawer.js` 和 `/_prototype/ui.css`。查看控制台的 CSP 提示，把内联脚本、样式和事件处理器移到同源外部文件。 |
| 点击标注提示当前不可定位 | 先进入能显示目标的业务状态。检查同一 ID 的现行 DOM 元素是否重复。 |
| 默认端口已占用 | 使用 `--port 3001` 指定独立端口，或用 `--port 0` 自动分配并打开终端输出的地址。 |

## 前端设计规范

[Ant Design 参考](docs/design-systems/ant-design/DESIGN.md)是本项目随附的前端设计规范，涵盖设计变量、常用组件及交互状态。

## 可选示例

`npm start -- --demo` 打开用于自测的内置示例。

## 打包

在源代码检出目录运行交付命令。将最后一个参数设为已有父目录下的新目录。

```sh
npm ci
npx playwright install --with-deps --only-shell chromium firefox
npm run release:package -- ./release-8.1.0
```

命令依次运行核心、浏览器和发包验收。三项均通过后，才在指定目录写入已验收的 tarball，并输出 SHA-512 完整性标识。交付时附上该标识。CI 的 Windows 和 Ubuntu 作业执行同一门禁命令。需要安装 CLI 时，可在本机运行 `npm install --global "<tarball 路径>"`。版本变化和升级见[变更记录](CHANGELOG.md)及[升级指南](docs/upgrading.md)。

可单独运行 `npm test`、`npm run test:browser` 和 `npm run test:package` 排查失败。`test:package` 检查文件白名单，在空目录解包和安装，并从无关目录用绝对路径调用解包后的 CLI 创建、校验和预览合成原型。`npm pack --dry-run --json` 可用于预检白名单。发行包解包后可用 `npm ci --omit=dev` 和 `npm test` 运行核心回归。
