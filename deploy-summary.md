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
| `package.json` | 依赖声明（express, dotenv） |
| `server.js` | Express 后端，签名 cookie 方案（无 session），4 个路由 + OAuth 逻辑 |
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
Express App（零 session，全部签名 cookie）
├── HMAC-SHA256 签名工具
├── oauth_state cookie   ← 防 CSRF，10min TTL，回调后即焚
├── auth_user cookie     ← 用户信息，24h TTL，登出时清除
├── GET /login/github    → 生成 state → 签名写 cookie → 302 跳转 GitHub
├── GET /oauth/callback  → 验 cookie 签名 → code 换 token → 查用户 → 写 auth_user cookie → 302 首页
├── GET /logout          → 清除 auth_user cookie → 302 首页
├── GET /me              → 读取 auth_user cookie → 返回用户 JSON（未登录 401）
└── express.static       → 服务所有前端静态文件
```

### Cookie 体系

| Cookie | 内容 | TTL | 生命周期 |
|--------|------|-----|----------|
| `oauth_state` | `uuid.HMAC` | 10 分钟 | 登录流程中创建，回调后立即删除 |
| `auth_user` | `JSON{u,a}.HMAC` | 24 小时 | 登录成功创建，登出时删除 |

### 安全措施

- `state` 参数用 `crypto.randomUUID()` 生成，经 **HMAC-SHA256 签名存浏览器 cookie**，回调时验签 → 防 CSRF，无状态多实例安全
- 用户信息经 **HMAC-SHA256 签名存浏览器 cookie**，防篡改，无状态多实例安全
- `client_secret` 仅存环境变量，全项目搜不到
- token 交换在后端完成（服务端到服务端 POST）
- 回调 URL 通过 `BASE_URL` 环境变量控制，适配反代架构
- `timingSafeEqual` 做 HMAC 常量时间比对，防时序攻击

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

### 坑 7：退出登录后重新登录报 "Invalid state parameter"

- **现象：** 第一次登录正常，退出后再登录报 `Invalid state parameter — possible CSRF attack`
- **原因：** SCF 是多实例并行运行，Worker 反代后所有请求都来自 Cloudflare IP，SCF 负载均衡可能把 `/login/github` 和 `/oauth/callback` 分到不同实例。OAuth state 原本存在实例 A 的内存 session 里，回调打到实例 B 就找不到
- **解决：** OAuth state 改存浏览器 cookie + HMAC-SHA256 签名，完全无状态，任意 SCF 实例都能验证。cookie 在登录流程中短暂存在（10 分钟 TTL），回调成功后立即删除

### 坑 8：退出登录后 session 未真正删除

- **现象：** 点退出登录后刷新页面仍显示已登录，或点登录直接恢复上次账号
- **原因：** 生产环境 session cookie 设置了 `secure: true`，但 `res.clearCookie("connect.sid")` 没有带同样的 `secure` 属性。浏览器认为 cookie 属性不匹配，没有删除旧 cookie，旧 session 在 SCF 同一实例上依然存活
- **解决：** `clearCookie` 显式传入与 session 配置一致的属性：`{ secure: true, httpOnly: true, path: "/" }`

### 坑 9：GitHub API 触发 Too Many Requests

- **现象：** 反复调试登录流程后 GitHub 返回 429 Too Many Requests
- **原因：** GitHub 对 `/api.github.com/user` 限流——未认证请求每小时 60 次，每次 OAuth 回调要调用 1 次（换 token 不走限流），调试时频繁登录很快打满
- **解决：** 等 30-60 分钟自动重置。正常使用不会触发（用户一天只登一两次）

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

| 配置项 | 值 | 说明 |
|--------|-----|------|
| 函数类型 | Web 函数 | |
| 运行环境 | Nodejs 18.15 | |
| 启动命令 | `bash scf_bootstrap` | 避免依赖可执行权限 |
| 监听端口 | 9000 | 必须监听 `0.0.0.0:9000` |
| 执行超时 | 30 秒 | 默认 3 秒不够，OAuth 回调需请求 GitHub API |
| 内存 | 512 MB | |
| 函数 URL | 公网访问开启 | CORS 开启，授权类型开放，参数兼容关闭 |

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
