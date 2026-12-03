# Ant Design 前端规范

以 Ant Design 的公开设计文档为参考，适用于列表、表单和多步骤业务原型。[设计规范](https://ant.design/docs/spec/introduce/)

## 颜色与尺寸

使用 Ant Design 的语义变量统一主色、文字、边框和反馈色。页面背景取 `colorBgLayout`，内容容器取 `colorBgContainer`，弹层取 `colorBgElevated`。从所用版本的主题解析变量，确保悬停、按下、禁用和聚焦状态与主题同步。[主题与设计变量](https://ant.design/docs/react/customize-theme/)

Ant Design 文档列出的基础值包括 `colorPrimary` 为 `#1677ff`、`fontSize` 为 14、`controlHeight` 为 32。原生 HTML 原型可用 CSS 自定义属性表达相同的语义，并在工作区记录实际采用的值。[设计变量默认值](https://ant.design/docs/react/customize-theme/#api)

## 组件与任务

| 场景 | 组件 | 原型应能验证的行为 |
| --- | --- | --- |
| 执行当前主要操作 | Button | 页面或独立任务区内突出主操作。提交中显示进度并避免重复提交。 |
| 录入和校验 | Form、Input、Select | 保留可读字段标签。错误信息靠近字段并给出修正方法。 |
| 搜索和浏览记录 | Table、Pagination、Empty | 显示加载、空结果和加载失败。筛选条件变化后从有效的分页位置开始。 |
| 确认或处理上下文任务 | Modal、Drawer | 核对取消、关闭、确认后的反馈，以及键盘焦点是否回到触发控件。 |
| 呈现多步骤任务 | Steps、Result | 显示当前步骤、可返回的步骤和完成结果。 |

以上是原型验收用法。组件可用属性和默认行为按采用的 Ant Design 版本查询。[组件总览](https://ant.design/components/overview/)

## 规格与复验

在对应页面规格记录正常操作、异常输入、状态变化和后续动作。把需要复验的控件连接到稳定的 `data-interaction-id`。在浏览器验证键盘操作、窄屏布局和核心状态，再用 `prototype-spec verify` 核对规格链接和标注锚点。[工作区指南](../../workspace-guide.md)
