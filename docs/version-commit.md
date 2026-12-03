# Git 提交前版本确认

本流程从 Git 暂存区读取页面和规格，生成版本变更说明。安装钩子后，普通 Git 提交会运行同一项检查。

```sh
node bin/version-commit.js preview "<业务仓库根目录>"
node bin/version-commit.js review "<业务仓库根目录>"
node bin/version-commit.js install-hook "<业务仓库根目录>"
```

先暂存准备提交的业务文件。 `preview` 可供 Agent 只读检查。确认人在交互终端运行 `review`，核对本次 Git 差异和业务版本差异，再选择版本操作并填写说明。程序只额外暂存一份新的 `.versions/<UUID>.json` 确认记录。安装钩子与审核可以分开执行，已有不同的预提交脚本需要在原脚本中串联 `check`。不同工作环境应指向同一套检查程序。

| 操作 | 结果 |
| --- | --- |
| 更新最近版本 | 保留草稿版本号。本版的累积修改始终与前一个已保存版本比较。 |
| 生成新版本 | 使用新编号。原草稿固定留存，已冻结版本继续可回看。首次登记保存当前快照，并说明缺少已确认版本基线。 |
| 无功能版本变化 | 仅适用于已明确登记为维护事项的提交。 |

记录保留每个版本的 Markdown 与标注快照。新增、修改和退出项按页面及稳定标注 ID 匹配，保留前后完整字段。命令显示的日期为审核日期，测试和上线状态以业务登记为准。确认后暂存内容变化时，先处理旧确认文件再审核。可以仅取消暂存属于本次的确认文件，保留其余业务暂存。

## 变更归属

使用 `prototype.json` 的工作区自动识别已登记的规格和页面入口。共享脚本、样式或维护材料等文件用仓库根目录的 `version-impact.json` 逐个登记路径及依据。模块使用 `prototype.json` 的 `module` 值，缺省时用规格路径。下例中的路径和依据需按实际业务核实。

```json
{
  "assets/shared.js": { "modules": ["registration"], "reason": "登记页使用该脚本处理送审" },
  "README.md": { "maintenance": true, "reason": "维护本地运行说明" }
}
```

未登记的改动会列出具体路径并阻断。

## 提交后检查

```sh
node bin/version-commit.js check-commit "<业务仓库根目录>" .versions HEAD
node bin/version-commit.js check-range "<业务仓库根目录>" .versions "<已接受的基准提交>" "<待验收提交>"
```

CI 拉取完整历史，使用受信任版本的检查程序运行 `check-range`，基准取目标分支已接受的提交。可在代码托管平台将该任务设为合并前检查。人工确认身份由项目流程确认。当前检查覆盖单父提交和首次提交，含合并节点的范围会报错，项目启用前须与现有合并策略核对。
