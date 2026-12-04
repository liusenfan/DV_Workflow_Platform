# Linux 内网部署

本仓库保留 Fastone 的 Linux/Slurm 集成，不能直接作为纯静态站点部署。不要把现网数据库、令牌或 TLS 私钥放进源码目录或 Git。

## 1. 环境

- Node 18+；运行 Node 隔离测试使用 24。
- `/usr/bin/python3` 可执行（个人执行端兼容 3.6）；数据库 Python 建议 3.12，SQLite 必须 >=3.35。也可在私有 Python 环境安装 `pysqlite3` 并配置 `PYTHONPATH`。
- Linux Unix socket、Slurm CLI、每个用户本人可用的工作区及 Git 权限。
- 真正运行仿真还需 CGen、DV/RTL 源码、EDA 工具和许可证。以上不在此仓库中。

## 2. 创建独立配置

```sh
cp deploy/.env.example deploy/.env
# 编辑所有路径、监听地址和端口。WORKBENCH_SAMPLER 应以运行网关的 UID 区分。
set -a
. deploy/.env
set +a
python3 deploy/init-empty.py
```

初始化工具仅允许新的数据库路径，交互输入初始密码，不导入任何现网账号。管理员用户名沿用现网源码约定 `senfan.liu`；若需要修改，请统一调整 `base/worker/access.js` 中的 `OWNER`、初始化工具及页面上的默认值。

为配置目录安装公司签发的 TLS `tls/cert.pem` / `tls/key.pem`，私钥权限设为 600。仅本机验收可自行生成临时自签名证书，不能把私钥提交到 Git。

## 3. 启动

```sh
sh deploy/run.sh
```

初次启动会应用 SQL 迁移并创建功能表。网关以其 UID 发布不可变执行端版本，默认不代替普通用户提交仿真。生产环境应使用服务管理器托管 `deploy/run.sh`，设置独立日志和开机自启。

从 HTTPS 地址登录，进入「版本与配置 → 个人配置」。每位用户第一次绑定仍需在本人 Linux 终端完成身份验证；之后可从网页诊断环境和更新执行端。详见 [执行端管理](../fastone-monitor/intranet/ENVIRONMENT.md)。

## 4. 现有部署迁移

源码与私有运行数据分开。先备份数据库和私有配置，在隔离副本验收，再替换应用；不要对现有数据库运行初始化工具。更新执行端使用管理服务的 update 协议，不直接终止 Slurm 作业。

当前部分默认路径仍针对 Fastone，例如 `/fastone/users`、DV 同级 `ai_core_50p_temp`、`st/bach_dv`、`st/rvcore_dv`、`compute`。迁往 IDC 前需逐项核对这些集成约定，不能仅换监听 IP。

## 5. TS 蓝图可选依赖

蓝图 UI、模型及生成代码已包含，但私有 RTL、实测 JSON/TSV、编译出的 `ts-blueprint-sim` 没有上传。生成过程依赖设计工程与原有工具目录约定：

- `ts-blueprint-build.py` / `ts-blueprint-driver.cpp`：对选定 RTL 构建驱动；需自行准备脚本要求的构建目录和 Verilator 工具。
- `ts-reference-export.sv`：在对应私有 TS 单元验证环境导出 `ts-reference.tsv`。
- `ts-whole-capture.py` / `ts-credit-example.py`：生成实测 JSON。

生成物放在 `fastone-monitor/intranet/`，由 `.gitignore` 排除。未配置时显示功能不可用；不影响登录、任务、Case、Bug 等其他模块。不要用示例数字冒充真实仿真。
