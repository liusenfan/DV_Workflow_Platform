# 源码交付范围

来源：本地 `fastone-monitor` 应用源码，加上现网基础前端/鉴权版本 `84a84113629740fdca55bcf77367af8a5ca0bd62`。

包含截至本次打包已部署的定时回归存储策略。完整文件清单及 SHA-256 见 `SOURCE_MANIFEST.json`。

## 明确不打包

- 生产 SQLite 数据库及备份、账号密码散列、GitHub 令牌、加密主密钥、TLS/SSH 私钥、绑定状态和激活凭据。
- 用户任务目录、日志、波形、报告原件、Case 运行数据。
- 外部 DV/RTL/Bug 仓库及 EDA/Verilator 二进制。
- `ts-reference.tsv`、`ts-whole.json`、`ts-credit-example.json`：这些是从私有工程生成的实测数据。保留对应采集、导出和展示代码。
- 旧 Windows ZIP 安装包：其源脚本在 `fastone-monitor/` 中，现内网版不依赖该包。

## 仅源码包的兼容调整

- 数据库 Python 路径支持 `WORKBENCH_DB_PYTHON`。
- 优先使用 `pysqlite3`，没有安装时可使用 SQLite >=3.35 的标准库。
- TS Reference 延迟加载：缺少私有实测导出不会阻止整个网关启动；请求该功能时会报告未配置。
- 旧 Sites 构建脚本不读取私有托管配置或旧 ZIP。该构建产物不是完整内网部署，启动内网版请使用 `deploy/run.sh`。

这些调整仅存在于交付源码副本，本次没有修改正在运行的工作台。
