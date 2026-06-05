# Ouch + GitHub OAuth2 改造计划

## Context

当前 Ouch 是一个纯前端静态项目（HTML + CSS + vanilla JS + PWA），部署在 GitHub Pages。upgrade.md 要求在此基础上增加 GitHub OAuth2 授权码模式登录，用于课程设计 D/E 部分的演示。

**核心矛盾：** GitHub Pages 是静态托管，OAuth2 授权码模式必须要有后端（client_secret 不能暴露在前端，token 交换是服务端到服务端的 POST，session 需要服务端存储）。

**解决思路：** 加一个最小化的 Express 后端，同时保留所有现有 Ouch 功能不变。

---

## 可行性结论

**完全可行。** 当前 Ouch 代码结构简单、职责清晰，非常适合作为"内容物"改造：

| 维度 | 评估 |
|------|------|
| 现有代码侵入性 | 极低 — 只需在 HTML 加一个顶部状态栏，JS 加少量 auth 逻辑 |
| 现有功能影响 | 无 — ouch 按钮、方向键、动作模式、debug 面板全部保留 |
| 技术栈兼容 | 良好 — Express 可同时服务静态文件和 API 路由 |
| 部署变更 | 需要从 GitHub Pages 迁移到支持 Node.js 的平台（Render/Railway 免费） |
| 工作量 | 约 2-3 小时（含调试） |

---

## 实施计划

### 第一步：项目基础设施

**新增文件：**
- `package.json` — 依赖声明（express, express-session, node-fetch, dotenv）
- `server.js` — Express 后端入口，约 80 行
- `.env` — GitHub OAuth App 的 client_id / client_secret
- `.env.example` — 脱敏模板
- `.gitignore` — 排除 node_modules / .env

### 第二步：后端 OAuth 路由（server.js）

Express 服务器同时做两件事：
1. 服务现有的静态文件（index.html, style.css, script.js, assets/* 等）
2. 提供 4 个 API 路由：

| 路由 | 方法 | 功能 |
|------|------|------|
| `/login/github` | GET | 构造 GitHub 授权 URL → 302 重定向，state 存入 session |
| `/oauth/callback` | GET | 接收 code，验证 state → POST 换 token → GET 用户信息 → 存 session → 302 到首页 |
| `/logout` | GET | 销毁 session → 302 到首页 |
| `/me` | GET | 返回当前 session 中的用户信息 JSON（未登录返回 401） |

**Session 配置：**
- 使用 `express-session`，内存存储即可（课程演示用途）
- session 字段：`oauth_state`, `user_id`, `username`, `avatar_url`

**安全措施：**
- `state` 参数随机生成（`crypto.randomUUID()`），存入 session 并在回调时校验 → 防 CSRF
- `client_secret` 仅在 `.env` 中，不在任何前端代码中出现
- GitHub token 交换在后端完成

### 第三步：前端改造（最小侵入）

**修改 [index.html](index.html)：**
- 在 `.container` 最顶部新增 `<div id="auth-bar">` 作为登录状态栏
- 未登录态：显示 `[GitHub 登录]` 按钮
- 已登录态：显示用户名 + 头像 + `[退出登录]` 按钮
- 原有 Ouch 按钮、debug 面板全部保留不动

**修改 [script.js](script.js)：**
- 新增 3 个函数：
  - `checkLoginStatus()` — 页面加载时调 `GET /me`，更新 auth-bar UI
  - `login()` — `window.location.href = '/login/github'`
  - `logout()` — `window.location.href = '/logout'`
- 在文件末尾调用 `checkLoginStatus()`
- 原有函数（playSound, handleMotion, toggleMotionMode, updateDebug 等）**零改动**

**修改 [style.css](style.css)：**
- 新增 `#auth-bar` 样式
- 不影响现有任何 CSS 规则

### 第四步：部署

- 平台建议：**Render**（免费，支持 Node.js，部署简单）
- 或者 **Railway** / **Vercel**
- 需要在 GitHub 注册一个 OAuth App：
  - Homepage URL: 部署后的域名
  - Authorization callback URL: `https://<域名>/oauth/callback`
- 将 `.env` 中的配置填入部署平台的环境变量

---

## 不改动的文件

以下文件完全不动，保证 Ouch 原有功能零回归：
- `assets/` — 所有音频文件和图标
- `manifest.json` — PWA 配置
- `service-worker.js` — 离线缓存（可能需要小幅调整缓存策略以兼容新路由）
- `screenshots/` — 截图

---

## 文件变更汇总

| 文件 | 操作 | 变更量 |
|------|------|--------|
| `package.json` | **新增** | ~15 行 |
| `server.js` | **新增** | ~100 行 |
| `.env` / `.env.example` | **新增** | ~5 行 |
| `.gitignore` | **新增** | ~3 行 |
| `index.html` | **修改** | +15 行（auth-bar） |
| `script.js` | **修改** | +25 行（auth 函数） |
| `style.css` | **修改** | +20 行（auth-bar 样式） |
| `service-worker.js` | **可能微调** | 排除 /login, /oauth, /logout, /me 不被 SW 缓存 |

---

## 验证方案

1. **本地验证：** `node server.js` 启动，访问 `http://localhost:3000`
   - 确认 Ouch 原有按钮和音频正常
   - 点击 "GitHub 登录" → 跳转到 GitHub 授权页
   - 授权后回调 → 显示用户名和头像
   - 点击退出 → 恢复未登录状态
   - 确认动作模式和 debug 面板正常

2. **安全验证：**
   - 浏览器 DevTools 搜索 `client_secret` → 不应出现在任何前端文件中
   - 手动修改 callback URL 的 state 参数 → 应被拒绝
   - 未登录访问 `/me` → 应返回 401

3. **部署后验证：**
   - 部署到 Render → 用手机访问确认全流程
   - 录制演示视频（课程设计需要）
