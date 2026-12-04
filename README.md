# Bach Core DV 工程工作台

当前 Fastone 内网版的完整应用源码：前端、HTTPS 网关、账户审批与权限、个人执行端、任务和 Case 数据、Bug 接口、报告、定时回归，以及部署与隔离测试。

此仓库是 **源码交付**，不包含生产账户、密码、令牌、证书、运行数据库、用户任务日志、DV/RTL 工程仓库或真实仿真快照。部署不会自动获得公司的 Git、Slurm 或 EDA 许可证权限。

## 目录

| 路径 | 内容 |
|---|---|
| `base/ui/` | 工作台基础页面、登录与管理员页面 |
| `base/worker/access.js` | 注册、登录、会话与审批逻辑；内网网关加载并扩展 |
| `base/db/`、`base/drizzle/` | 数据结构和初始 SQL 迁移，不含数据 |
| `fastone-monitor/intranet/` | Node HTTPS 网关、功能页面、Python 个人执行端 |
| `fastone-monitor/*.py` | Slurm 采样、回归提交、Case 结果与报告处理 |
| `fastone-monitor/tests/` | 隔离测试；不需要真实提交回归 |
| `deploy/` | Linux 启动模板、空环境初始化工具 |
| `docs/` | 架构、部署与源码交付范围 |

## 已包含的功能

- W1 设计分析与 TS 蓝图工具、W3 单跑与 Git 回归、W5 场景开发和 CGen 手册。
- 多用户审批、角色隔离、个人 Fastone 绑定、环境诊断与执行端更新。
- 我的任务看板、任务列表、运行历史、统一 Case 记录与可复现信息。
- 项目周报、回归报告、Bug 读写、统计曲线和 HTML 导出。
- 多套定时配置、N 轮 / Always online、每轮结果归档与旧轮仿真文件清理。
- 节点与磁盘资源监控、本人任务目录占用及受控清理。

## 部署与测试

部署平台是 Linux / Fastone，使用 Unix socket、Linux UID 和 Slurm。Node 运行版支持 18+；Node 测试使用 24（内建 `node:sqlite`）。网关数据库需要 Python 3.12 或其他带 SQLite 3.35+ 的 Python，个人执行端兼容 Python 3.6。

详见 [部署说明](docs/DEPLOYMENT.md)、[架构说明](docs/ARCHITECTURE.md) 和 [交付范围](docs/SOURCE_PACKAGE.md)。

运行 JavaScript 隔离测试：

```sh
node --test fastone-monitor/tests/*.mjs
```

Linux 下运行 Python 隔离测试：

```sh
python3 -m unittest discover -s fastone-monitor/tests -p 'test_*.py' -v
```

测试不等同于真实 RTL 仿真验收。TS 实测蓝图需要在有权限的私有设计环境中重新生成数据和仿真程序；缺少数据时相应功能明确返回未配置，不显示伪造结果。

当前部分 Fastone 地址、工程相对目录和管理员用户名仍是现网约定。迁移前需按部署说明核对；本次打包没有改变线上部署。
