require("dotenv").config();

const express = require("express");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 9000;

// 信任反向代理（SCF / Render 等平台需要）
app.set("trust proxy", 1);

// ══════════════════════════════════════════════════════════
//  签名 Cookie 工具（无状态，SCF 多实例安全）
// ══════════════════════════════════════════════════════════

const SECRET = process.env.SESSION_SECRET || "ouch-dev-change-me";
const OAUTH_STATE_KEY = "oauth_state";
const OAUTH_STATE_TTL = 10 * 60 * 1000;   // 10 分钟
const AUTH_USER_KEY = "auth_user";
const AUTH_USER_TTL = 24 * 60 * 60 * 1000; // 24 小时
const COOKIE_OPTS = {
  secure: process.env.NODE_ENV === "production",
  httpOnly: true,
  sameSite: "lax",
  path: "/",
};

function getCookie(req, name) {
  if (!req.headers.cookie) return undefined;
  const match = req.headers.cookie.match(
    new RegExp(`(?:^|; )${name}=([^;]*)`)
  );
  return match ? decodeURIComponent(match[1]) : undefined;
}

function hmac(payload) {
  return crypto.createHmac("sha256", SECRET).update(payload).digest("hex");
}

function verifyHMAC(payload, sig) {
  const expected = hmac(payload);
  if (sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

// ── OAuth state cookie ────────────────────────────────────
function setOAuthStateCookie(res, state) {
  res.cookie(OAUTH_STATE_KEY, `${state}.${hmac(state)}`, {
    ...COOKIE_OPTS,
    maxAge: OAUTH_STATE_TTL,
  });
}

function verifyOAuthStateCookie(res, req, state) {
  const cookieVal = getCookie(req, OAUTH_STATE_KEY);
  if (!cookieVal) return false;
  res.clearCookie(OAUTH_STATE_KEY, COOKIE_OPTS); // 用后即焚
  const parts = cookieVal.split(".");
  if (parts.length !== 2) return false;
  const [cookieState, sig] = parts;
  return cookieState === state && verifyHMAC(state, sig);
}

// ── Auth user cookie ──────────────────────────────────────
function setAuthUserCookie(res, username, avatar_url) {
  const payload = JSON.stringify({ u: username, a: avatar_url });
  res.cookie(AUTH_USER_KEY, `${payload}.${hmac(payload)}`, {
    ...COOKIE_OPTS,
    maxAge: AUTH_USER_TTL,
  });
}

function getUserFromCookie(req) {
  const cookieVal = getCookie(req, AUTH_USER_KEY);
  if (!cookieVal) return null;
  const idx = cookieVal.lastIndexOf(".");
  if (idx < 0) return null;
  const payload = cookieVal.slice(0, idx);
  const sig = cookieVal.slice(idx + 1);
  if (!verifyHMAC(payload, sig)) return null;
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

function clearAuthUserCookie(res) {
  res.clearCookie(AUTH_USER_KEY, COOKIE_OPTS);
}

// ══════════════════════════════════════════════════════════
//  OAuth 路由
// ══════════════════════════════════════════════════════════

const GITHUB_AUTH = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN = "https://github.com/login/oauth/access_token";
const GITHUB_USER = "https://api.github.com/user";
const FETCH_TIMEOUT = 8000; // 8 秒超时

function fetchWithTimeout(url, options, timeoutMs = FETCH_TIMEOUT) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() =>
    clearTimeout(timer)
  );
}

// GET /login/github — 重定向到 GitHub 授权页
app.get("/login/github", (req, res) => {
  const state = crypto.randomUUID();
  setOAuthStateCookie(res, state);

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
  const { code, state, error } = req.query;

  // 0. 用户点 Cancel → 清 state cookie，回登录页
  if (error === "access_denied") {
    res.clearCookie(OAUTH_STATE_KEY, COOKIE_OPTS);
    return res.redirect("/login");
  }

  // 1. 校验 state → 防 CSRF
  if (!state || !verifyOAuthStateCookie(res, req, state)) {
    // state 缺失可能是用户直接访问 callback URL，回登录页
    res.clearCookie(OAUTH_STATE_KEY, COOKIE_OPTS);
    return res.redirect("/login");
  }

  if (!code) {
    return res.redirect("/login");
  }

  try {
    // 2. code 换 access_token
    const tokenRes = await fetchWithTimeout(GITHUB_TOKEN, {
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
    const userRes = await fetchWithTimeout(GITHUB_USER, {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: "application/json",
      },
    });

    const userData = await userRes.json();

    if (!userRes.ok) {
      return res.status(400).send(`User fetch failed: ${userData.message}`);
    }

    // 4. 写签名 auth_user cookie（无状态，多实例安全）
    setAuthUserCookie(res, userData.login, userData.avatar_url);

    res.redirect("/");
  } catch (err) {
    console.error("OAuth callback error:", err.message || err);
    console.error("Stack:", err.stack);
    res.status(500).send("OAuth callback error. Please try again.");
  }
});

// GET /logout — 清除登录 cookie，回到登录页
app.get("/logout", (req, res) => {
  clearAuthUserCookie(res);
  res.redirect("/login");
});

// GET /me — 从 cookie 读取当前用户信息
app.get("/me", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const user = getUserFromCookie(req);
  if (!user) {
    return res.status(401).json({ logged_in: false });
  }

  res.json({
    logged_in: true,
    username: user.u,
    avatar_url: user.a,
  });
});

// GET /login — 登录门禁页（公开）
app.get("/login", (req, res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  // 已登录就直接进主页面
  if (getUserFromCookie(req)) {
    return res.redirect("/");
  }
  res.sendFile(path.join(__dirname, "login.html"));
});

// ══════════════════════════════════════════════════════════
//  登录门禁：未登录无法访问主页面
// ══════════════════════════════════════════════════════════

app.get(["/", "/index.html"], (req, res, next) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  if (!getUserFromCookie(req)) {
    return res.redirect("/login");
  }
  next();
});

// ══════════════════════════════════════════════════════════
//  静态文件
// ══════════════════════════════════════════════════════════

app.use((req, res, next) => {
  const origWriteHead = res.writeHead;
  res.writeHead = function (statusCode, statusMessage, headers) {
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
  if (process.env.BASE_URL) {
    return `${process.env.BASE_URL}/oauth/callback`;
  }
  const protocol = req.headers["x-forwarded-proto"] || req.protocol;
  const host = req.headers["x-forwarded-host"] || req.get("Host");
  return `${protocol}://${host}/oauth/callback`;
}

// ── 启动 ─────────────────────────────────────────────────
if (require.main === module) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`ouch-oauth2 server running at http://localhost:${PORT}`);
    if (!process.env.GITHUB_CLIENT_ID) {
      console.warn("⚠  GITHUB_CLIENT_ID not set — OAuth login will not work.");
    }
  });
}

module.exports = app;
