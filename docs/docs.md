# 文档总览

> 本目录是 `xiaoxiongmusic-api`（`NeteaseCloudMusicApiEnhanced/api-enhanced` 的 fork）的改造文档集。

## 目录结构

```
docs/
├── docs.md                          ← 本文件，文档总览
├── PLATFORM-EXTENSION-DESIGN.md     ← 三平台接口层改造方案（设计依据）
├── design/
│   └── explicit-tag-design.md       ← 脏标（Explicit）归一化设计方案
└── plans/
    └── explicit-tag-plan.md         ← 脏标（Explicit）归一化实施计划
```

## 文档清单

| 文档 | 说明 |
|---|---|
| `docs/PLATFORM-EXTENSION-DESIGN.md` | 把网易云 API 库升级为小熊音乐三平台（网易云 / QQ 音乐 / 酷狗）接口层的完整方案：与上游的关系、目录结构、**平台层契约**（所有实现者的唯一依据）、必须避开的坑、分阶段实施、验收标准 |
| `docs/design/explicit-tag-design.md` | 三平台脏标（Explicit）归一化设计：上游实测字段依据、共享纯函数接口、QQ 13 模块与酷狗 9 模块接入清单、契约与验证策略 |
| `docs/plans/explicit-tag-plan.md` | 脏标（Explicit）归一化分步实施计划：按共享工具、QQ 音乐、酷狗音乐、回归与实测抽样四步拆解的可执行任务与完整代码 |

## 相关资料（在「小熊音乐」工作区，不在本仓库）

| 资料 | 位置 | 说明 |
|---|---|---|
| 酷狗云歌单写协议规格 | `xiaoxiongmusic/docs/ops/KUGOU-WRITE-PROTOCOL.md` | 酷狗三套写协议（网关签名 / 云歌单 `key`+`p` 双因子 / 老协议）的精确口径与错误码语义标定表 |
| 3.x 三平台模块结构地图 | `xiaoxiongmusic/docs/ops/PLATFORM-MODULE-MAP.md` | 桌面端侧的平台能力代码地图 |
| 网易云后端来源调查 | `xiaoxiongmusic/docs/ops/NETEASE-BACKEND-PROVENANCE.md` | 网易云后端来源、两端版本差异、适配层分叉现状 |
| 服务端仓库勘察 | `xiaoxiongmusic/docs/ops/SERVER-REPO-MAP.md` | `xiaoxiongmusic-server` 的目录职责、账号体系、可搬迁性分析 |
| 平台能力可搬迁性勘察 | `xiaoxiongmusic/docs/ops/PLATFORM-PORTABILITY.md` | 3.x 侧 QQ / 酷狗能力搬到后端的技术评估：哪些可直接复制、状态作用域的改造点、多端共享登录态是否成立 |
| 上游扩展机制 | 本目录 `PLATFORM-EXTENSION-DESIGN.md` 第四节 | 上游 `main.js` / `server.js` 的模块加载与导出机制、为何平台层要独立目录 |

## 约定

- 本目录文档**只做本地维护**，不进入版本控制的发布流程。
- 上游原始文档在 `public/docs/home.md`（docsify 站点），**不在本目录**，不要重复。
