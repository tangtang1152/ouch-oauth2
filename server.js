require("dotenv").config();

const express = require("express");
const session = require("express-session");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 9000;

// 信任反向代理（SCF / Render 等平台需要）
app.set("trust proxy", 1);

// ── Session ──────────────────────────────────────────────
app.use(
  session({
    secret: process.env.SESSION_SECRET || "ouch-dev-secret-change-me",
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: process.env.NODE_ENV === "production",
      httpOnly: true,
      maxAge: 24 * 60 * 60 * 1000, // 24h
    },
  })
);

// ══════════════════════════════════════════════════════════
//  OAuth 路由
// ══════════════════════════════════════════════════════════

const GITHUB_AUTH = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN = "https://github.com/login/oauth/access_token";
const GITHUB_USER = "https://api.github.com/user";

// GET /login/github — 重定向到 GitHub 授权页
app.get("/login/github", (req, res) => {
  const state = crypto.randomUUID();
  req.session.oauth_state = state;

  const params = new URLSearchParams({
    client_id: process.env.GITHUB_CLIENT_ID,
    redirect_uri: resolveCallbackURL(req),
    scope: "read:user",
    state,
  });

  res.redirect(`${GITHUB_AUTH}?${params.toString()}`);
});

// GET /oauth/callback — GitHub 回调
app.get("/oauth/callback", async (req, res) => {
  const { code, state } = req.query;

  // 1. 校验 state → 防 CSRF
  if (!state || state !== req.session.oauth_state) {
    return res.status(403).send("Invalid state parameter — possible CSRF attack.");
  }
  delete req.session.oauth_state;

  if (!code) {
    return res.status(400).send("Missing authorization code.");
  }

  try {
    // 2. code 换 access_token（服务端到服务端）
    const tokenRes = await fetch(GITHUB_TOKEN, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        client_id: process.env.GITHUB_CLIENT_ID,
        client_secret: process.env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: resolveCallbackURL(req),
      }),
    });

    const tokenData = await tokenRes.json();

    if (tokenData.error) {
      return res.status(400).send(`Token exchange failed: ${tokenData.error_description || tokenData.error}`);
    }

    // 3. 获取用户信息
    const userRes = await fetch(GITHUB_USER, {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: "application/json",
      },
    });

    const userData = await userRes.json();

    if (!userRes.ok) {
      return res.status(400).send(`User fetch failed: ${userData.message}`);
    }

    // 4. 存入 session
    req.session.user_id = userData.id;
    req.session.username = userData.login;
    req.session.avatar_url = userData.avatar_url;

    res.redirect("/");
  } catch (err) {
    console.error("OAuth callback error:", err);
    res.status(500).send("OAuth callback error. Please try again.");
  }
});

// GET /logout — 销毁 session
app.get("/logout", (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      console.error("Logout error:", err);
      return res.status(500).send("Logout failed.");
    }
    res.clearCookie("connect.sid");
    res.redirect("/");
  });
});

// GET /me — 返回当前用户信息
app.get("/me", (req, res) => {
  if (!req.session.user_id) {
    return res.status(401).json({ logged_in: false });
  }

  res.json({
    logged_in: true,
    username: req.session.username,
    avatar_url: req.session.avatar_url,
  });
});

// ══════════════════════════════════════════════════════════
//  静态文件（放在路由之后，确保 API 路由优先匹配）
// ══════════════════════════════════════════════════════════

// SCF 代理层绕过 Express 的 setHeader，直接通过 res.writeHead 在
// 响应行写入阶段锁定 Content-Disposition，阻止代理层追加 attachment。
app.use((req, res, next) => {
  const origWriteHead = res.writeHead;
  res.writeHead = function (statusCode, statusMessage, headers) {
    // 确保 Content-Disposition 出现在 writeHead 的 headers 参数里
    if (typeof statusMessage === "object") {
      headers = statusMessage;
      statusMessage = undefined;
    } else if (typeof statusCode === "object") {
      headers = statusCode;
      statusCode = this.statusCode;
      statusMessage = undefined;
    }
    headers = headers || {};
    if (!headers["Content-Disposition"] && !headers["content-disposition"]) {
      headers["Content-Disposition"] = "inline";
    }
    return origWriteHead.call(this, statusCode, statusMessage, headers);
  };
  next();
});

app.use(express.static(__dirname));

// ── 辅助函数 ─────────────────────────────────────────────
function resolveCallbackURL(req) {
  // 优先用环境变量 BASE_URL（套了 CDN/Worker 反代时用外层域名）
  if (process.env.BASE_URL) {
    return `${process.env.BASE_URL}/oauth/callback`;
  }
  const protocol = req.headers["x-forwarded-proto"] || req.protocol;
  const host = req.headers["x-forwarded-host"] || req.get("Host");
  return `${protocol}://${host}/oauth/callback`;
}

// ── 启动（仅本地运行时监听端口，云函数忽略） ─────────────
if (require.main === module) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`ouch-oauth2 server running at http://localhost:${PORT}`);
    if (!process.env.GITHUB_CLIENT_ID) {
      console.warn("⚠  GITHUB_CLIENT_ID not set — OAuth login will not work.");
    }
  });
}

module.exports = app;
