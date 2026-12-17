# Ripple · 提交前漏改检查

改了接口实现，哪些测试、配置或文档值得再看一眼？Ripple 从本地 Git 历史找出经常一起修改的文件，每个建议都带提交号。默认只列前三项。

[下载 1.0.0 安装包](https://github.com/Ray-Huan/dsh-toolkit/releases/download/ripple-v1.0.0/dsh-ripple-1.0.0.tgz) · [查看命令行入口](cli.js) · [复测方法](#在自己的仓库复测)

在 [Repomix 的一次检验](https://github.com/yamadashy/repomix/tree/5db029fae127c52cd43a4018858fd58d2d69e3f3)中，假设只改了 `processZipFile.ts`，Ripple 找到了这两个文件。

| 建议复查 | 与目标文件共改 | 最近一次共改 |
| --- | ---: | --- |
| `website/server/tests/extractZipWithSecurity.test.ts` | 4 / 8 次 | [8b0349a025d7](https://github.com/yamadashy/repomix/commit/8b0349a025d712df7f0fda50b77148368870c42c) |
| `website/server/src/domains/pack/utils/zipDecompression.ts` | 2 / 8 次 | [5760a9933c3f](https://github.com/yamadashy/repomix/commit/5760a9933c3ff8b3b5af291b93068124be764492) |

## 在 DeepSeek Harness 使用

需要 Git。已在 Windows 的 DSH 0.2.1-rc.5 隔离 Web 和桌面配置中验证安装、卸载。工具调用使用真实 DSH 运行时和测试会话目录。未测试其他版本或真实模型自动选用工具。

桌面版首次使用请先打开 DeepSeek Harness 完成初始化，再完全退出。然后在能找到 `dsh` 的终端执行下列命令。使用 Web 版时将 `desktop` 改成 `web`。

~~~sh
dsh plugin --profile desktop add https://github.com/Ray-Huan/dsh-toolkit/releases/download/ripple-v1.0.0/dsh-ripple-1.0.0.tgz
~~~

重新加载对应配置，在 Git 仓库中打开会话，试着说「请用 ripple_review 检查这次可能漏改的文件，列出证据，先别修改」。需要检查暂存区时，指定 `staged=true`。要预演某个文件的修改，可以传 `files` 相对路径列表。

卸载用 `dsh plugin --profile desktop remove dsh-ripple`。远程安装不便时，可以先下载安装包，再把命令中的网址替换为带引号的本地绝对路径。

## 从命令行使用

需要 Node.js 22+ 和 Git。工具没有第三方运行时依赖。下载上方压缩包后，从包含该文件的目录安装。

~~~sh
npm install -g ./dsh-ripple-1.0.0.tgz
~~~

在待检查的仓库中运行。也可直接执行 `node /path/to/dsh-toolkit/plugins/ripple/cli.js`，无需全局安装。

~~~sh
ripple
ripple --staged
ripple --file src/client.ts --file src/types.ts
ripple --history 1000 --minimum 3 --limit 5 --json
ripple --backtest 50
~~~

- 无参数会对照 HEAD 检查已跟踪文件的最终变化。新建但未暂存的文件不参加分析。只查暂存区时，已在工作区改过但还没暂存的文件仍可能被提醒。
- `--file` 使用相对当前目录的已跟踪路径，可重复指定，不能与 `--staged` 同用。每次最多检查 100 个输入文件。
- `--history` 默认 500，范围 1–5000。共改次数门槛 `--minimum` 默认 2，范围 2–100。输出数量 `--limit` 默认 3，范围 1–30。
- `--json` 返回完整路径和最多三个近期提交的完整编号。普通查询的 `status` 有 `matches`、`clean`、`unborn` 和 `insufficient`。查询成功返回 0，无匹配也算成功。参数或 Git 错误返回 1。

## 在自己的仓库复测

`ripple --backtest 50` 沿当前分支第一父链回退 50 步，固定当时的文件清单和更早的历史。再用之后的每次单父提交逐一提问「只知道其中一个文件时，还能猜中哪些？」仅统计分界时已存在的路径。深度为 1–200，留出集最多 1000 次单父提交。

在上面的 Repomix 浅克隆样本中，分界点为 [d62821b4](https://github.com/yamadashy/repomix/commit/d62821b4c995e7a3fa9421c07ccb6fd7549a3f49)，可用历史 493 次，留出 89 次。251 次查询中有 155 次产生建议。下表第二列只计算有其他已知文件一起变更的 229 次查询，第三列按逐条建议计数。

| 每次最多建议 | 至少找回一项 | 确实一起改过的建议 |
| ---: | ---: | ---: |
| 1 | 103 / 229 | 103 / 155 |
| 3 | 110 / 229 | 194 / 347 |
| 8 | 114 / 229 | 263 / 634 |

从 3 条扩到 8 条，多找回 4 次，却多出 287 条建议，因此默认取 3。这个样本只衡量历史共改的可预测性，无法判断某次提交是否真的遗漏文件。

## 依据与限制

只统计单父提交。忽略空提交、一次改动超过 30 个路径的提交和合并提交。每对文件至少共改两次，且占输入文件修改次数的四分之一。排序时给小样本降权，也给经常在其他任务中变化的文件降权。多个输入支持同一文件时得分相加。可用 `git show --stat <提交编号>` 复查。

按路径统计，重命名前后的历史不自动合并。浅克隆、新项目或长期单文件提交可能没有足够证据。没有建议时仍需检查调用方和实际依赖。单次 Git 操作限 30 秒、32 MiB 输出。

分析在本机完成，不写 Git 索引，不请求远端，不将补丁正文交给模型。DSH 调用会把建议路径和短提交号放入工具结果，使用云端模型时这些内容可能进入会话请求。

## 开发与测试

在插件目录运行 `npm test`，测试会创建临时 Git 仓库。在装有 DSH 的机器，把环境变量 `DSH_MODULES` 指向它的 `node_modules`，运行 `node --test test/dsh.test.js` 检查工具注册、调用和卸载。

Ripple uses local Git history to suggest companion files before a commit. Use `ripple --staged` to review the index, or `ripple --backtest 50 --json` to measure how often the suggestions match your own history. No hosted service is required.

[MIT License](LICENSE)
