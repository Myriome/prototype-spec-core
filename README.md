# 原型规格核心 · Prototype Spec Core

**在可操作的 HTML 原型上评审需求。点一条规格，直接找到对应的控件。**

评审一个「提交」按钮时，大家可以在同一页看清触发条件、预期反馈和异常处理，马上操作一遍。产品把规则写在 Markdown 里，原型作者把规则绑定到控件，开发和测试用同一份规格核对实际行为。

![待办示例中，左侧页面显示空值提示，右侧标注列出添加按钮的操作和预期结果](docs/assets/review-demo.png)

## 先跑一个例子

Windows x64 可在 [GitHub Releases](https://github.com/Myriome/prototype-spec-core/releases) 下载便携 ZIP，全部解压后双击「启动原型.cmd」。

命令行安装需要 Node.js 22 或以上版本。从 [GitHub Releases](https://github.com/Myriome/prototype-spec-core/releases) 下载 `.tgz`，在下载目录运行：

```sh
npm install --global ./prototype-spec-core-8.1.1.tgz
prototype-spec serve --demo --port 0
```

打开终端显示的地址，进入「待办清单」。留空点「添加」，页面会提示输入待办名称。再填一条名称提交，待办就会出现在列表中。点击「查看规格与标注」，找到「添加按钮」的预期结果，点「定位」回到按钮。

## 什么时候适合用

- **走查复杂操作。** 把权限、状态变化和异常反馈写在控件旁，评审时能边试边核对。
- **交付跨页流程。** 报名、核对、结果页可以共用一份模块规格。打开任一页先看到本页相关内容，也可以跨章查阅并下载同一版本的全文。
- **在交付前发现断链。** `verify` 检查重复或缺失的标注锚点、章节链接和本地资源。团队还可以用 `verify-delivery` 核对规则、验收项、来源与独立复核记录。实际业务行为继续在浏览器里走查。
- **给编码 Agent 精确上下文。** `context` 按页面返回适用的规则、验收和标注。后续按章节取材时可沿用版本指纹。

## 用到自己的原型

从三页报名示例开始。也可以将下面两条 `--workspace` 命令指向已有的原型目录。

```sh
prototype-spec init "./报名原型" --template journey
prototype-spec verify --workspace "./报名原型"
prototype-spec serve --workspace "./报名原型" --port 0
```

最小工作区由 `prototype.json`、一个 HTML 页面和一份 Markdown 规格组成。清单登记页面与规格的对应关系。页面加载抽屉的样式和脚本，再给需要核对的控件设置 ID：

```html
<link rel="stylesheet" href="/_prototype/ui.css">
<script defer src="/_prototype/drawer.js"></script>
<button data-interaction-id="submit">提交</button>
```

用同一个 ID 在规格里记录操作和预期：

```markdown
## 交互标注点

| ID | 名称 | 操作说明 | 预期结果 |
| --- | --- | --- | --- |
| submit | 提交按钮 | 填完表单后点击提交 | 保存成功后显示结果 |
```

HTML 页面无需构建。预览服务只监听本机，团队成员可分别启动同一份工作区。

- [工作区指南](docs/workspace-guide.md) · 接入已有 HTML、多页规格、标注分类和排错。
- [Ant Design 参考](docs/design-systems/ant-design/DESIGN.md) · 设计变量、常用组件与操作状态。
- [模块交付检查](docs/module-delivery.md) · 核对规格、来源和验收回执。
- [Git 版本确认](docs/version-commit.md) · 提交前核对暂存规格、生成变更记录。
- [变更记录](CHANGELOG.md) · [升级指南](docs/upgrading.md)。

## 从源码运行

```sh
npm ci
npm start -- --demo --port 0
npm test
```

制作安装包时，先用 `npx playwright install --with-deps --only-shell chromium firefox` 准备浏览器，再运行 `npm run release:package -- ./release-output`。命令通过核心、浏览器和安装验收后在新目录写入安装包，并打印 SHA-512 完整性标识。

## 许可证

[MIT](LICENSE)
