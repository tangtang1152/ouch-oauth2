# Ouch + GitHub OAuth2 改造总结

## 项目概述

在 Ouch 纯前端项目基础上增加 GitHub OAuth2 授权码登录，用于课程设计演示。

**核心架构：** Express 后端 + 腾讯云 SCF Web 函数部署 + Cloudflare Worker 反代剥头

**最终访问地址：** `https://ouch-oauth2.3324601998.workers.dev`

---

## 文件清单

### 新增文件

| 文件 | 说明 |
|------|------|
| `package.json` | 依赖声明（express, express-session, dotenv） |
| `server.js` | Express 后端，静态文件 + 4 个 API 路由 + OAuth 逻辑 |
| `index.js` | 腾讯云 SCF Web 函数入口，`exports.main_handler` |
| `scf_bootstrap` | SCF 自定义运行时启动脚本（绝对路径 Node.js 18） |
| `.env.example` | 环境变量模板 |
| `.env` | 本地使用的环境变量（不入 git） |
| `.gitignore` | 排除 node_modules / .env |

### 修改文件

| 文件 | 变更内容 |
|------|----------|
| `index.html` | `.container` 顶部新增 `#auth-bar`（登录状态栏） |
| `script.js` | 新增 `checkLoginStatus()` / `login()` / `logout()` / UI 切换函数 |
| `style.css` | 新增 `#auth-bar` 系列样式 |
| `service-worker.js` | v0.4→v0.5，OAuth 路由（`/login/github` 等）不走缓存 |

### 未改动文件

`assets/`、`manifest.json` —— 原有 Ouch 功能全部保留。

---

## 关键代码

### server.js 核心架构

```
Express App
├── Session 中间件（express-session，内存存储）
├── GET /login/github  → 生成 state → 302 跳转 GitHub 授权页
├── GET /oauth/callback → 验 state → code 换 token → 查用户 → 存 session → 302 首页
├── GET /logout         → 销毁 session → 302 首页
├── GET /me             → 返回 session 用户信息 JSON（未登录 401）
└── express.static      → 服务所有前端静态文件
```

### 安全措施

- `state` 参数用 `crypto.randomUUID()` 生成，存 session 回调时校验 → 防 CSRF
- `client_secret` 仅存环境变量，全项目搜不到
- token 交换在后端完成（服务端到服务端 POST）
- 回调 URL 通过 `BASE_URL` 环境变量控制，适配反代架构

### 关键环境变量

```
GITHUB_CLIENT_ID     = OAuth App 的 Client ID
GITHUB_CLIENT_SECRET = OAuth App 的 Client Secret
SESSION_SECRET       = 任意随机字符串
NODE_ENV             = production
BASE_URL             = https://ouch-oauth2.3324601998.workers.dev
```

---

## 完整请求链路

```
浏览器
  │
  ▼
Cloudflare Worker (ouch-oauth2.3324601998.workers.dev)
  │  剥掉 Content-Disposition: attachment
  │  转发所有请求到 SCF
  ▼
腾讯云 SCF Web 函数 (1440346028-xxx.ap-nanjing.tencentscf.com)
  │  启动: bash scf_bootstrap → node server.js
  │  监听: 0.0.0.0:9000
  ▼
Express App
  ├── 静态文件: index.html, style.css, script.js, assets/*
  └── OAuth 路由: /login/github, /oauth/callback, /logout, /me
        │
        ▼
    GitHub OAuth API
```

---

## 部署踩坑记录

### 坑 1：API 网关已下线

- **现象：** 腾讯云 API 网关触发器 2025 年 6 月 30 日停服
- **解决：** 改用函数 URL（Function URL），Web 函数原生支持

### 坑 2：scf_bootstrap 格式问题

- **现象：** `fork/exec ./scf_bootstrap: exec format error`
- **原因：** Windows 打包 zip 会丢失文件的可执行权限，且 CRLF 换行导致 shebang 无法识别
- **解决：** 用 bash `printf` 生成 LF 换行的脚本，启动命令用 `bash scf_bootstrap` 避免依赖可执行权限

### 坑 3：scf_bootstrap 必须用绝对路径

- **现象：** 函数 443 错误，无法启动
- **原因：** SCF 文档要求 Node.js 路径必须写绝对路径
- **解决：** `/var/lang/node18/bin/node server.js`（不能写 `node server.js`）

### 坑 4：Content-Disposition: attachment

- **现象：** 浏览器访问 SCF 函数 URL 时自动下载 HTML 文件而非渲染
- **原因：** SCF OpenResty 代理层在响应返回后强行注入 `Content-Disposition: attachment`，Express 端无论如何设置都被覆盖
- **尝试过的无效方法：**
  - `res.setHeader("Content-Disposition", "inline")` — SCF 覆盖
  - 拦截 `res.writeHead` 强制写头 — SCF 覆盖
  - 开关 SCF 参数兼容模式 — 无效
- **最终解决：** Cloudflare Worker 做反向代理，在返回浏览器前剥掉 `Content-Disposition` 头

### 坑 5：OAuth 回调域名不匹配

- **现象：** GitHub 登录时报 404
- **原因：** `/login/github` 生成的回调地址基于 SCF 内部看到的 Host 头，而非 Worker 的公网域名
- **解决：** 新增 `BASE_URL` 环境变量，强制指定回调地址为 Worker 域名

### 坑 6：Cloudflare Workers.dev 国内访问

- **现象：** `workers.dev` 域名在国内可能被墙
- **解决：** 经测试 `ouch-oauth2.3324601998.workers.dev` 在国内可正常访问

---

## 本地开发

```bash
# 1. 安装依赖
npm install

# 2. 复制环境变量模板并填写
cp .env.example .env
# 编辑 .env 填入 GitHub OAuth App 的 client_id 和 client_secret

# 3. 启动
node server.js
# 访问 http://localhost:9000
```

本地开发时 GitHub OAuth App 的 callback URL 可以填 `http://localhost:9000/oauth/callback`，不需要 Worker 反代。

---

## SCF 配置速查

| 配置项 | 值 |
|--------|-----|
| 函数类型 | Web 函数 |
| 运行环境 | Nodejs 18.15 |
| 启动命令 | `bash scf_bootstrap` |
| 监听端口 | 9000 |
| 执行超时 | 30 秒 |
| 内存 | 512 MB |
| 函数 URL | 公网访问开启，CORS 开启，授权类型开放 |

---

## Cloudflare Worker 代码

```js
const TARGET = "https://1440346028-i6rsmjblnd.ap-nanjing.tencentscf.com";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    url.hostname = new URL(TARGET).hostname;

    const modified = new Request(url.toString(), {
      method: request.method,
      headers: request.headers,
      body: request.body,
      redirect: "manual",
    });

    let res = await fetch(modified);

    // 剥掉 SCF 强加的 Content-Disposition
    const headers = new Headers(res.headers);
    headers.delete("content-disposition");

    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  },
};
```
