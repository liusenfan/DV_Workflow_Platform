# 项目 Bug 库接口

工作台的 `#/bugs` 通过当前用户的 Fastone 个人会话调用以下接口。项目库操作使用该 Fastone 用户的 Git 凭据和远端 `bach_core_bug_sys` 的 `main` 分支。工作台自己的 `/api/bugs` 继续存储个人草稿。

| 请求 | 用途 |
| --- | --- |
| `GET /api/project-bugs` | 返回 `commit`、按验证环境列出的可选 rsim 目录 `envs`，以及包含环境、编号、状态、模块、类型和现象的 `rows`。远端引用最多缓存 60 秒。 |
| `GET /api/project-bugs?refresh=1` | 重新读取远端 main。 |
| `GET /api/project-bugs?env=ts&id=BUG-0001` | 返回 YAML 对应的完整 `record`，以及当前文件的 `version` 和 Git `commit`。编号须带环境使用。 |
| `POST /api/project-bugs` | 提交 JSON 对象。成功返回 `env`、`id`、`commit`。 |

写请求通过个人会话已有的授权和同源检查，提交 `Content-Type: application/json`。所有操作都需要 `env`、`action` 和一个由客户端生成的 32 位小写十六进制 `request`。同一操作重试时复用相同的编号和内容。修改已有 Bug 还需要详情返回的 `version` 和 `id`。若其他人先更新，重新读取详情，核对后再提交。

| action | 字段 |
| --- | --- |
| `create` | `module`、`issue`、`types`、`rsim`，可选 `analysis`。多个类型以英文逗号分隔。 |
| `analysis` | `analysis` |
| `escape` | `stage`、`analysis` |
| `close` | `disposition` 为 `fixed` 时填 `resolvers`、`rsim`；为 `accepted` 时填 `resolvers`、`reason`；为 `invalid` 时填 `reason`。可选 `analysis`。 |
| `reopen` | `rsim` |

文本字段使用单行。现场由原工具从所选 rsim 采集，验证仓库取 Fastone 会话的 `VERIFY_REPO`，默认使用当前用户家目录下的 `proj_lsf/ai_core/dv_bachcore`。网页提交前显示确认。操作通过当前用户私有的临时 Git 副本执行；遇到超时或推送结果不明确时，先刷新正式库核对。
