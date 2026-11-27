const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const MENU = {
  keyboard: [
    [{ text: "💬 My chats" }, { text: "➕ New chat" }],
    [{ text: "🔌 Plugins" }, { text: "👤 User Account" }]
  ],
  resize_keyboard: true,
  is_persistent: true
};

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8" }
});
const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();

async function telegram(env, method, body) {
  if (!env.BOT_TOKEN) throw new Error("BOT_TOKEN secret is not configured");
  const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!result.ok) throw new Error(result.description || "Telegram API error");
  return result.result;
}
async function send(env, chatId, text, extra = {}) {
  return telegram(env, "sendMessage", {
    chat_id: chatId, text, reply_markup: MENU, ...extra
  });
}
async function digest(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function newConversation(env, userId) {
  const conversationId = id();
  await env.DB.prepare(
    "INSERT INTO conversations (id, telegram_user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(conversationId, String(userId), "New chat", now(), now()).run();
  await env.DB.prepare(
    "INSERT INTO chat_sessions (telegram_user_id, conversation_id, updated_at) VALUES (?, ?, ?) ON CONFLICT(telegram_user_id) DO UPDATE SET conversation_id=excluded.conversation_id, updated_at=excluded.updated_at"
  ).bind(String(userId), conversationId, now()).run();
  return conversationId;
}
async function getConversation(env, userId) {
  const row = await env.DB.prepare(
    "SELECT c.id FROM chat_sessions s JOIN conversations c ON c.id=s.conversation_id WHERE s.telegram_user_id=?"
  ).bind(String(userId)).first();
  return row?.id || newConversation(env, userId);
}
async function chat(env, message) {
  const userId = String(message.from.id);
  const chatId = message.chat.id;
  const text = (message.text || "").trim();
  if (!text) return;
  if (text === "/start" || text === "/help") {
    await send(env, chatId, "Hello! I'm SURA GPT. Send me a message to chat with AI, or use the menu below.");
    return;
  }
  if (text === "/new" || text === "➕ New chat") {
    await newConversation(env, userId);
    await send(env, chatId, "Started a new chat. What would you like to do?");
    return;
  }
  if (text === "💬 My chats") {
    const rows = await env.DB.prepare(
      "SELECT id, title, updated_at FROM conversations WHERE telegram_user_id=? ORDER BY updated_at DESC LIMIT 10"
    ).bind(userId).all();
    const list = rows.results || [];
    await send(env, chatId, list.length
      ? "Your recent chats:\n" + list.map((r, i) => `${i + 1}. ${r.title} · ${new Date(r.updated_at).toLocaleString()}`).join("\n")
      : "You don't have any saved chats yet.");
    return;
  }
  if (text === "🔌 Plugins") {
    const rows = await env.DB.prepare(
      "SELECT plugin_id, scopes, connected_at FROM user_plugins WHERE telegram_user_id=? ORDER BY plugin_id"
    ).bind(userId).all();
    const list = rows.results || [];
    await send(env, chatId, list.length
      ? "Your connected plugins:\n" + list.map(x => "• " + x.plugin_id).join("\n")
      : "No plugins are connected yet. Plugin OAuth providers need to be configured before connections can be added.");
    return;
  }
  if (text === "👤 User Account") {
    const user = await env.DB.prepare("SELECT email, email_verified_at FROM users WHERE telegram_user_id=?").bind(userId).first();
    await send(env, chatId, user
      ? `Account: ${user.email}\nEmail verified: ${user.email_verified_at ? "Yes" : "No"}`
      : "Your account is not registered yet. Email OTP sign-up/login will be enabled after the email sender secrets are configured.");
    return;
  }

  const conversationId = await getConversation(env, userId);
  await env.DB.prepare(
    "INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)"
  ).bind(id(), conversationId, text, now()).run();

  const history = await env.DB.prepare(
    "SELECT role, content FROM messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 16"
  ).bind(conversationId).all();
  const messages = (history.results || []).reverse().map(x => ({ role: x.role, content: x.content }));
  let answer;
  try {
    const result = await env.AI.run(MODEL, { messages, max_tokens: 1200 });
    answer = result.response || result.output_text || "I couldn't generate a response. Please try again.";
  } catch (e) {
    answer = "AI service error: " + (e.message || "Please try again later.");
  }
  await env.DB.prepare(
    "INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)"
  ).bind(id(), conversationId, answer, now()).run();
  await env.DB.prepare("UPDATE conversations SET updated_at=? WHERE id=?").bind(now(), conversationId).run();
  await send(env, chatId, answer);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return json({ ok: true, service: "SURA GPT Telegram Worker", worker: "sura-gpt-telegram", ready: Boolean(env.DB && env.AI), telegramConfigured: Boolean(env.BOT_TOKEN) });
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, database: Boolean(env.DB), workersAI: Boolean(env.AI), telegramTokenConfigured: Boolean(env.BOT_TOKEN), webhookSecretConfigured: Boolean(env.WEBHOOK_SECRET) });
    }
    if (request.method === "GET" && url.pathname === "/setup") {
      if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET) return json({ ok: false, error: "Set BOT_TOKEN and WEBHOOK_SECRET secrets first." }, 503);
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) return json({ ok: false, error: "Unauthorized" }, 401);
      const webhookUrl = new URL("/telegram", url.origin).toString();
      const result = await telegram(env, "setWebhook", { url: webhookUrl, secret_token: env.WEBHOOK_SECRET, allowed_updates: ["message"] });
      return json({ ok: true, webhook: webhookUrl, telegram: result });
    }
    if (request.method === "POST" && url.pathname === "/telegram") {
      if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET) return json({ ok: false }, 503);
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) return json({ ok: false }, 401);
      const update = await request.json();
      if (update.message) {
        try { await chat(env, update.message); }
        catch (e) { console.error("Update failed", e); }
      }
      return json({ ok: true });
    }
    return json({ ok: false, error: "Not found" }, 404);
  }
};