// src/index.ts
import { join } from "node:path";
import { mkdirSync as mkdirSync3, readFileSync as readFileSync2, writeFileSync as writeFileSync2 } from "node:fs";

// src/inbox.ts
import { createHash as createHash2 } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// src/callback.ts
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
function signature(token, timestamp, nonce, encrypted) {
  return createHash("sha1").update([token, timestamp, nonce, encrypted].sort().join("")).digest("hex");
}
function key(config) {
  if (!/^[A-Za-z0-9]{43}$/.test(config.encodingAESKey))
    throw Error("EncodingAESKey 格式无效");
  return Buffer.from(config.encodingAESKey + "=", "base64");
}
function decrypt(config, query, encrypted) {
  const signed = query.get("msg_signature") ?? "";
  const timestamp = query.get("timestamp") ?? "";
  const nonce = query.get("nonce") ?? "";
  if (!/^[a-f0-9]{40}$/.test(signed) || !/^\d+$/.test(timestamp) || !nonce || !timingSafeEqual(Buffer.from(signed), Buffer.from(signature(config.token, timestamp, nonce, encrypted)))) {
    throw Error("回调签名不匹配");
  }
  const aes = key(config);
  const decoder = createDecipheriv("aes-256-cbc", aes, aes.subarray(0, 16)).setAutoPadding(false);
  const data = Buffer.concat([decoder.update(Buffer.from(encrypted, "base64")), decoder.final()]);
  const pad = data.at(-1) ?? 0;
  if (pad < 1 || pad > 32 || data.length % 32 || data.length - pad < 20 || !data.subarray(-pad).every((value) => value === pad))
    throw Error("回调填充无效");
  const end = 20 + data.readUInt32BE(16);
  if (end > data.length - pad || !data.subarray(end, -pad).equals(Buffer.from(config.corpId))) {
    throw Error("回调接收方不匹配");
  }
  return data.subarray(20, end).toString("utf8");
}
function field(xml, name) {
  return xml.match(new RegExp("<" + name + ">(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))</" + name + ">"))?.slice(1).find((value) => value !== undefined) ?? "";
}
function gateway(config, receive) {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/wecom/callback") {
      response.writeHead(404).end();
      return;
    }
    response.setHeader("content-type", "text/plain; charset=utf-8");
    let encrypted = url.searchParams.get("echostr") ?? "";
    if (request.method === "POST") {
      let body = "";
      for await (const chunk of request) {
        body += chunk.toString();
        if (Buffer.byteLength(body) > 256 * 1024) {
          response.writeHead(413).end();
          return;
        }
      }
      encrypted = field(body, "Encrypt");
    } else if (request.method !== "GET") {
      response.writeHead(405).end();
      return;
    }
    let plain;
    try {
      plain = decrypt(config, url.searchParams, encrypted);
    } catch {
      response.writeHead(403).end();
      return;
    }
    if (request.method === "GET") {
      response.end(plain);
      return;
    }
    try {
      receive(plain);
    } catch {
      response.writeHead(503).end();
      return;
    }
    response.end("success");
  });
}

// src/inbox.ts
function fromCallback(xml) {
  const type = field(xml, "MsgType"), event = field(xml, "Event");
  const approval = event === "sys_approval_change";
  if (type !== "text" && !approval)
    return;
  const sender = field(xml, "FromUserName"), seconds = Number(field(xml, "CreateTime"));
  const number = approval ? field(xml, "SpNo") : "";
  const id = field(xml, "MsgId") || createHash2("sha256").update(xml).digest("hex");
  if (!sender || !Number.isSafeInteger(seconds) || seconds <= 0 || approval && !number)
    return;
  const reminded = approval && field(xml, "StatuChangeEvent") === "5";
  const text = approval ? reminded ? `审批 ${number} 催办` : `审批 ${number} 状态 ${field(xml, "SpStatus")}` : field(xml, "Content");
  return {
    id,
    room: approval ? "审批通知" : "发给自建应用",
    sender,
    time: seconds * 1000,
    text: text.slice(0, 4000),
    source: "callback",
    category: reminded ? "request" : "context",
    ...approval && { issue: "approval:" + number }
  };
}
function messageKey(message) {
  return message.source + ":" + message.id;
}
function normalizeIssue(issue) {
  const cleaned = issue?.trim().replace(/[\u2010-\u2015\u2212]/g, "-");
  return cleaned || undefined;
}
function issueKey(message) {
  const issue = normalizeIssue(message.issue);
  return issue ? JSON.stringify([message.source, message.room, issue]) : messageKey(message);
}

class Inbox {
  path;
  data;
  constructor(path) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true, mode: 448 });
    try {
      this.data = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT")
        throw error;
      this.data = { messages: {}, cursors: {}, groups: [] };
    }
  }
  commit(messages, checkpoint, groups = this.data.groups) {
    const next = { messages: { ...this.data.messages }, cursors: { ...this.data.cursors }, groups };
    for (const message of messages)
      next.messages[messageKey(message)] ??= message;
    if (checkpoint)
      next.cursors[checkpoint.source] = checkpoint.cursor;
    const draft = this.path + ".next";
    writeFileSync(draft, JSON.stringify(next), { mode: 384 });
    renameSync(draft, this.path);
    this.data = next;
  }
  cursor(source) {
    return this.data.cursors[source] ?? "";
  }
  groups() {
    return this.data.groups;
  }
  messages() {
    return Object.values(this.data.messages).sort((a, b) => b.time - a.time);
  }
  followUps(message) {
    return this.messages().filter((item) => issueKey(item) === issueKey(message));
  }
}

// src/routing.ts
import { createHash as createHash3, randomUUID } from "node:crypto";
function routing(host) {
  let queue = Promise.resolve();
  return async (method, desktopId, noteId, input, caller) => {
    const role = ["appendTodo", "autoStatus", "setAuto"].includes(method) ? ["企业微信 → 待办", "待办"] : method === "knowledge" ? ["企业微信 ↔ 知识库", "知识库"] : ["企业微信 ↔ 功能进展", "功能进展"];
    const links = (await host.app.skillConnections.list(desktopId)).filter((link) => !link.archived && link.name === role[0] && link.nodeIds.includes(noteId));
    if (method === "autoStatus" && links.length !== 1)
      return { available: false, enabled: false };
    if (links.length !== 1)
      throw Error("找不到唯一的企业微信桌面连线。");
    const [link] = links;
    const targets = link.nodes.filter((node) => node.name === role[1] && node.noteId !== noteId);
    if (targets.length !== 1)
      throw Error("找不到连线中的目标便笺。");
    const target = targets[0].noteId;
    const request = (operation, payload) => host.app.dispatch(operation, payload, caller);
    const query = async (id, name, input) => {
      const result = await request("note.query", { noteId: id, name, input });
      return result?.data ?? result;
    };
    if (method === "autoStatus")
      return { available: true, enabled: Boolean(link.enabled) };
    if (method === "setAuto") {
      if (caller.kind !== "user" || typeof input.enabled !== "boolean")
        throw Error("请在便笺中明确选择自动分流。");
      const current = await host.app.skillConnections.get(link.id);
      await request("connection.update", { id: current.id, revision: current.revision, change: { enabled: input.enabled } });
      return { available: true, enabled: Boolean((await host.app.skillConnections.get(current.id)).enabled) };
    }
    if (method === "knowledge") {
      const rows = await query(target, "resources", {});
      return { noteId: target, titles: rows.map((row) => row.title) };
    }
    if (method === "feature") {
      const result = await query(target, "getFeaturePaged", { id: "worka-dsh-worka-wecom" });
      return { noteId: target, title: result.record?.title ?? null, next: result.record?.next ?? null };
    }
    const work = queue.then(async () => {
      const row = await query(noteId, "evidence", { id: input.id });
      if (!row)
        throw Error("消息未获追加授权。");
      const issue = normalizeIssue(row.issue);
      const caseKey = issue ? JSON.stringify([row.source, row.room, issue]) : row.key;
      const objectId = createHash3("sha256").update(caseKey).digest("hex");
      const relation = await host.app.skillConnections.get(link.id);
      if (relation.archived || !relation.nodeIds.includes(noteId) || !relation.nodeIds.includes(target)) {
        throw Error("待办连线已变更，请重新选择。");
      }
      const automatic = caller.kind !== "user" && !(row.demo && caller.controlNoteId === noteId);
      if (automatic) {
        const cause = caller.skillCause;
        if (row.demo || !relation.enabled || cause?.chain.at(-1) !== relation.id || !cause.eventId) {
          throw Error("请开启自动分流，或在便笺中手动追加。");
        }
        const event = await request("connection.event", { id: relation.id, eventId: cause.eventId });
        if (event.name !== "wecom.todoRequested" || event.noteId !== noteId || event.payload?.id !== row.key) {
          throw Error("自动分流只处理本连线收到的对应收件。");
        }
      }
      const recordLinks = relation.links ?? [];
      const matchesCase = (value) => value.source.noteId === noteId && value.source.recordId === objectId && value.target.noteId === target;
      const canonical = recordLinks.find(matchesCase);
      const legacy = canonical ? undefined : (await host.app.skillBindings.forNote(noteId)).find((value) => value.connectionId === relation.id && value.kind === "wecom-case" && value.source.noteId === noteId && value.source.objectId === objectId && value.target.noteId === target);
      const siblingItemId = row.todoNoteId === target && row.itemId ? row.itemId : undefined;
      const previousId = canonical?.target.recordId ?? legacy?.target.objectId ?? siblingItemId;
      let previous = null;
      if (previousId) {
        try {
          previous = (await query(target, "items", { itemId: previousId }))?.item ?? null;
        } catch {
          throw Error("无法读取已绑定的待办，请检查原事项后重试。");
        }
        if (!previous)
          throw Error("无法读取已绑定的待办，请检查原事项后重试。");
      }
      if (automatic && row.category === "context" && !previous)
        return { skipped: true };
      const marker = "[企业微信 " + row.key + "]";
      const packet = marker + " " + new Date(row.time).toISOString() + " · " + row.room + " · " + row.sender + `
` + row.text;
      const prior = previous?.description ?? "";
      const description = prior.includes(marker) ? prior : [prior, packet].filter(Boolean).join(`

`);
      const title = previous?.title ?? (row.demo ? "【演示】" : "") + row.text.slice(0, 80);
      const callScope = caller.originRequestId || caller.requestId || randomUUID();
      const requestId = "wecom-append-" + createHash3("sha256").update(JSON.stringify([relation.id, row.key, caller.kind, callScope, title, description])).digest("hex");
      const receipt = await request("action.invoke", { noteId: target, action: "upsertExternalItem", requestId, input: {
        title,
        description,
        source: { kind: row.demo ? "wecom-demo" : "wecom", itemId: objectId, taskKey: objectId, label: "企业微信" }
      } });
      if (typeof receipt?.itemId !== "string") {
        throw Error(typeof receipt?.error === "string" && receipt.error ? receipt.error : "待办没有返回写入回执，请点击「重试追加」。");
      }
      const latest = await host.app.skillConnections.get(relation.id);
      const latestCanonical = (latest.links ?? []).find(matchesCase);
      if (latestCanonical?.target.recordId !== receipt.itemId) {
        const writeLinks = (conn) => request("connection.update", {
          id: conn.id,
          revision: conn.revision,
          change: {
            links: [
              ...(conn.links ?? []).filter((value) => !matchesCase(value)),
              { source: { noteId, recordId: objectId }, target: { noteId: target, recordId: receipt.itemId }, label: "企业微信事项" }
            ]
          }
        });
        try {
          await writeLinks(latest);
        } catch {
          const refreshed = await host.app.skillConnections.get(relation.id);
          if ((refreshed.links ?? []).find(matchesCase)?.target.recordId !== receipt.itemId) {
            await writeLinks(refreshed);
          }
        }
      }
      return { itemId: receipt.itemId, noteId: target };
    });
    queue = work.then(() => {}, () => {});
    return work;
  };
}

// src/sync.ts
import { once } from "node:events";
import { lstat, open } from "node:fs/promises";
import { chmodSync, constants, mkdirSync as mkdirSync2, renameSync as renameSync2, rmSync } from "node:fs";
import { dirname as dirname2 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// src/api.ts
var help = {
  60020: "可信 IP 未放行（60020）：请在企业微信后台「应用管理 → 目标自建应用 → 企业可信 IP」填入本机实际 API 出口公网 IP（含代理或网关出口 IP），保存后再检查连接。",
  40001: "凭据无效或无接口权限（40001）：请核对企业 ID 与对应自建应用的 Secret 是否一致且未重置；若勾选了同步客户群名称，需在「客户联系 → 可调用应用」中授权该应用。",
  40014: "访问令牌失效（40014）：已自动刷新重试一次仍无效，请核对自建应用是否启用、可见范围是否有效，并在便笺中重新填写 Secret 保存。",
  42001: "访问令牌过期（42001）：已自动刷新重试一次仍过期，请核对本机系统时间、应用 Secret 及企业微信接口状态后重试。",
  45009: "接口达到调用频率限制（45009），已按平台冷却时间退避，请稍后重试。"
};

class ApiError extends Error {
  code;
  retryMs;
  constructor(code, retryMs = 0) {
    super(help[code] ?? `企业微信接口错误 ${code}，请核对网络与接口权限。`);
    this.code = code;
    this.retryMs = retryMs;
  }
}
function retryDelay(header) {
  if (!header)
    return 0;
  return /^\d+$/.test(header) ? Number(header) * 1000 : Math.max(0, Date.parse(header) - Date.now()) || 0;
}

class WeComApi {
  credentials;
  origin;
  token;
  fetching;
  constructor(credentials, origin = "https://qyapi.weixin.qq.com") {
    this.credentials = credentials;
    this.origin = origin;
  }
  async json(path, params, signal, body) {
    const url = new URL("/cgi-bin/" + path, this.origin);
    url.search = new URLSearchParams(params).toString();
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      redirect: "error",
      ...body && { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }
    }).catch(() => {
      throw new ApiError(503);
    });
    if (!response.ok)
      throw new ApiError(response.status, retryDelay(response.headers.get("retry-after")));
    const result = await response.json().catch(() => {
      throw new ApiError(502);
    });
    if (typeof result?.errcode !== "number")
      throw new ApiError(502);
    if (result.errcode)
      throw new ApiError(result.errcode, retryDelay(response.headers.get("retry-after")));
    return result;
  }
  accessToken(signal) {
    if (this.token && Date.now() < this.token.expiresAt)
      return Promise.resolve(this.token.value);
    return this.fetching ??= this.json("gettoken", {
      corpid: this.credentials.corpId,
      corpsecret: this.credentials.corpSecret
    }, signal).then((result) => {
      if (typeof result.access_token !== "string" || !result.access_token || !(result.expires_in > 0))
        throw new ApiError(502);
      this.token = { value: result.access_token, expiresAt: Date.now() + result.expires_in * 1000 };
      return this.token.value;
    }).finally(() => {
      this.fetching = undefined;
    });
  }
  async read(path, signal, params = {}, body) {
    const token = await this.accessToken(signal);
    const send = (value) => this.json(path, { ...params, access_token: value }, signal, body);
    try {
      return await send(token);
    } catch (error) {
      if (!(error instanceof ApiError) || ![40014, 42001].includes(error.code))
        throw error;
      if (this.token?.value === token)
        this.token = undefined;
      const refreshed = await this.accessToken(signal);
      try {
        return await send(refreshed);
      } catch (retryError) {
        if (retryError instanceof ApiError && [40014, 42001].includes(retryError.code) && this.token?.value === refreshed)
          this.token = undefined;
        throw retryError;
      }
    }
  }
  appChat(id, signal) {
    return this.read("appchat/get", signal, { chatid: id });
  }
  customerGroups(cursor, signal) {
    return this.read("externalcontact/groupchat/list", signal, {}, { limit: 100, ...cursor && { cursor } });
  }
  customerGroup(id, signal) {
    return this.read("externalcontact/groupchat/get", signal, {}, { chat_id: id });
  }
}

// src/sync.ts
function maskSecret(value) {
  if (!value)
    return null;
  return value.length >= 6 ? "••••••" + value.slice(-2) : "••••••••";
}
function endpoint(value, protocol) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw Error(protocol === "https:" ? "授权中继地址格式无效，请填写完整的 https:// 地址。" : "实时唤醒地址格式无效，请填写完整的 wss:// 地址。");
  }
  if (url.username || url.password || url.hash || url.protocol !== protocol && !(url.hostname === "127.0.0.1" && url.protocol === (protocol === "https:" ? "http:" : "ws:"))) {
    throw Error("中继需使用获准的加密地址（https:// 或 wss://）或本机回环地址 127.0.0.1。");
  }
  return url;
}
function inferMode(raw) {
  if (raw.mode === "relay" || raw.mode === "callback")
    return raw.mode;
  return typeof raw.relay?.url === "string" && raw.relay.url.trim().length > 0 ? "relay" : "callback";
}
function validateConfig(raw, requireListenPort = false) {
  const mode = inferMode(raw);
  const corpId = typeof raw.corpId === "string" ? raw.corpId.trim() : "";
  const corpSecret = typeof raw.corpSecret === "string" ? raw.corpSecret.trim() : "";
  if (!corpId || !corpSecret)
    throw Error("请填写企业 ID 和自建应用 Secret。");
  const token = typeof raw.token === "string" && raw.token.trim() ? raw.token.trim() : undefined;
  const encodingAESKey = typeof raw.encodingAESKey === "string" && raw.encodingAESKey.trim() ? raw.encodingAESKey.trim() : undefined;
  if (mode === "callback" && (!token || !encodingAESKey)) {
    throw Error("自建应用回调方式需填写回调校验 Token 和 43 位消息加密密钥。");
  }
  if (token && !encodingAESKey || !token && encodingAESKey) {
    throw Error("回调校验 Token 与 43 位消息加密密钥需成对填写。");
  }
  if (encodingAESKey && !/^[A-Za-z0-9]{43}$/.test(encodingAESKey)) {
    throw Error("消息加密密钥（EncodingAESKey）须为企业微信后台生成的 43 位字母或数字。");
  }
  let port;
  if (raw.port !== undefined && raw.port !== null && raw.port !== "") {
    const num = Number(raw.port);
    const minPort = requireListenPort ? 1024 : 0;
    if (!Number.isInteger(num) || num < minPort || num > 65535) {
      throw Error("本机回调监听端口请填写 1024–65535 之间的整数。");
    }
    port = num;
  } else if (mode === "callback" && requireListenPort) {
    throw Error("请填写本机回调监听端口（1024–65535，仅绑定 127.0.0.1）。");
  }
  let relay;
  if (mode === "relay" || raw.relay) {
    const relayUrl = typeof raw.relay?.url === "string" ? raw.relay.url.trim() : "";
    const relayBearer = typeof raw.relay?.bearer === "string" ? raw.relay.bearer.trim() : "";
    const relayNotify = typeof raw.relay?.notify === "string" && raw.relay.notify.trim() ? raw.relay.notify.trim() : undefined;
    if (mode === "relay" && (!relayUrl || !relayBearer)) {
      throw Error("企业授权中继方式需填写授权中继地址与中继访问令牌。");
    }
    if (relayUrl) {
      endpoint(relayUrl, "https:");
      if (!relayBearer)
        throw Error("请填写中继访问令牌。");
      if (relayNotify)
        endpoint(relayNotify, "wss:");
      relay = { url: relayUrl, bearer: relayBearer, ...relayNotify ? { notify: relayNotify } : {} };
    }
  }
  const appChatIds = Array.isArray(raw.appChatIds) ? [...new Set(raw.appChatIds.filter((item) => typeof item === "string").map((item) => item.trim()).filter(Boolean))].slice(0, 50) : undefined;
  const customerGroups = Boolean(raw.customerGroups);
  return {
    mode,
    corpId,
    corpSecret,
    ...token ? { token } : {},
    ...encodingAESKey ? { encodingAESKey } : {},
    ...port !== undefined ? { port } : {},
    ...relay ? { relay } : {},
    ...appChatIds?.length ? { appChatIds } : {},
    ...customerGroups ? { customerGroups: true } : {}
  };
}
async function credentials(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 511) !== 384) {
      throw Error("本机凭据文件需归当前用户所有且权限为 0600，请在便笺接入配置中重新保存以修复。");
    }
    const parsed = JSON.parse(await file.readFile("utf8"));
    if (!parsed || typeof parsed !== "object")
      throw Error("本机凭据内容格式无效，请在便笺接入配置中重新保存。");
    return validateConfig(parsed);
  } finally {
    await file.close();
  }
}
function emptySetup() {
  return {
    configured: false,
    mode: "callback",
    corpId: "",
    port: 18780,
    relayUrl: "",
    relayNotify: "",
    appChatIds: [],
    customerGroups: false,
    corpSecretMask: null,
    tokenMask: null,
    encodingAESKeyMask: null,
    relayBearerMask: null
  };
}
function summarizeConfig(config) {
  const mode = inferMode(config);
  return {
    configured: true,
    mode,
    corpId: config.corpId,
    port: config.port ?? 18780,
    relayUrl: config.relay?.url ?? "",
    relayNotify: config.relay?.notify ?? "",
    appChatIds: config.appChatIds ?? [],
    customerGroups: Boolean(config.customerGroups),
    corpSecretMask: maskSecret(config.corpSecret),
    tokenMask: maskSecret(config.token),
    encodingAESKeyMask: maskSecret(config.encodingAESKey),
    relayBearerMask: maskSecret(config.relay?.bearer)
  };
}
async function readSetup(path) {
  try {
    return summarizeConfig(await credentials(path));
  } catch (error) {
    if (error?.code === "ENOENT")
      return emptySetup();
    return {
      ...emptySetup(),
      permissionIssue: error instanceof Error ? error.message : "本机凭据状态异常，请重新保存配置。"
    };
  }
}
async function saveSetup(path, input) {
  const dir = dirname2(path);
  mkdirSync2(dir, { recursive: true, mode: 448 });
  chmodSync(dir, 448);
  let previous;
  const existing = await lstat(path).catch((error) => {
    if (error?.code === "ENOENT")
      return null;
    throw error;
  });
  if (existing) {
    if (!existing.isFile())
      throw Error("拒绝写入非常规凭据文件，请检查本机数据目录。");
    if (existing.uid === process.getuid?.() && (existing.mode & 511) === 384) {
      previous = await credentials(path).catch(() => {
        return;
      });
    }
  }
  const mode = input.mode === "relay" ? "relay" : "callback";
  const corpSecret = input.corpSecret?.trim() || previous?.corpSecret || "";
  const token = input.token?.trim() || previous?.token;
  const encodingAESKey = input.encodingAESKey?.trim() || previous?.encodingAESKey;
  const relayUrl = (input.relayUrl ?? previous?.relay?.url ?? "").trim();
  const relayBearer = input.relayBearer?.trim() || previous?.relay?.bearer || "";
  const relayNotify = input.relayNotify !== undefined ? input.relayNotify.trim() : previous?.relay?.notify ?? "";
  const candidate = validateConfig({
    mode,
    corpId: input.corpId,
    corpSecret,
    token,
    encodingAESKey,
    port: mode === "callback" ? input.port ?? previous?.port ?? 18780 : previous?.port,
    relay: mode === "relay" ? { url: relayUrl, bearer: relayBearer, ...relayNotify ? { notify: relayNotify } : {} } : previous?.relay,
    appChatIds: input.appChatIds ?? previous?.appChatIds ?? [],
    customerGroups: input.customerGroups ?? previous?.customerGroups ?? false
  }, mode === "callback");
  const draft = `${path}.next.${process.pid}.${Date.now()}`;
  rmSync(draft, { force: true });
  const handle = await open(draft, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 384);
  try {
    await handle.chmod(384);
    await handle.writeFile(JSON.stringify(candidate), "utf8");
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    rmSync(draft, { force: true });
    throw error;
  }
  await handle.close();
  renameSync2(draft, path);
  return summarizeConfig(await credentials(path));
}
function archive(row) {
  const { id, room, sender, time, text, category, issue } = row;
  if (![id, room, sender, text].every((value) => typeof value === "string" && value.length <= 4000) || !id || !room || !Number.isSafeInteger(time) || time <= 0 || !["mention", "request", "context"].includes(category) || issue !== undefined && (typeof issue !== "string" || issue.length > 200)) {
    throw Error("授权摘要格式无效");
  }
  return { id, room, sender, time, text, source: "archive", category, issue };
}
function callbackKeys(config) {
  if (!config.token || !config.encodingAESKey)
    return;
  return { corpId: config.corpId, token: config.token, encodingAESKey: config.encodingAESKey };
}

class Sync {
  config;
  inbox;
  interval;
  controller;
  server;
  loop;
  socket;
  notifyRetry;
  timer;
  api;
  failure;
  summaryAfter = 0;
  constructor(config, inbox, interval = 3000, api) {
    this.config = config;
    this.inbox = inbox;
    this.interval = interval;
    this.api = api ?? new WeComApi(config);
  }
  status() {
    return { running: Boolean(this.controller), failure: this.failure ?? null };
  }
  async diagnose(signal) {
    try {
      await this.api.accessToken(signal);
      if (this.config.appChatIds?.[0])
        await this.api.appChat(this.config.appChatIds[0], signal);
      if (this.config.customerGroups)
        await this.api.customerGroups("", signal);
      const isRelay = inferMode(this.config) === "relay";
      return {
        ready: true,
        code: null,
        message: isRelay ? "连接检查通过：企业微信访问令牌有效，可开启同步按只读方式拉取授权中继摘要。" : `连接检查通过：企业微信访问令牌有效。开启同步后本机监听 127.0.0.1:${this.config.port ?? 18780}/wecom/callback，请经 HTTPS 隧道在企微后台完成回调验证。`
      };
    } catch (error) {
      const problem = error instanceof ApiError ? error : new ApiError(503);
      return { ready: false, code: problem.code, message: problem.message };
    }
  }
  callback(xml) {
    const message = fromCallback(xml);
    if (message)
      this.inbox.commit([message]);
  }
  async pull(signal) {
    const config = this.config.relay;
    if (!config || this.config.mode === "callback")
      return;
    const url = endpoint(config.url, "https:");
    url.searchParams.set("cursor", this.inbox.cursor("relay"));
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${config.bearer}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      redirect: "error"
    });
    if (!response.ok)
      throw new ApiError(response.status, retryDelay(response.headers.get("retry-after")));
    const body = await response.json();
    if (!Array.isArray(body.items) || body.items.length > 200 || typeof body.nextCursor !== "string")
      throw new ApiError(502);
    const messages = [];
    for (const row of body.items) {
      if (row.kind === "archive")
        messages.push(archive(row.message));
      else if (row.kind === "callback") {
        const keys = callbackKeys(this.config);
        if (!keys)
          throw new ApiError(403);
        const message = fromCallback(decrypt(keys, new URLSearchParams(row.query), row.encrypted));
        if (message)
          messages.push(message);
      } else
        throw new ApiError(502);
    }
    signal.throwIfAborted();
    this.inbox.commit(messages, { source: "relay", cursor: body.nextCursor });
  }
  async summaries(signal) {
    if (Date.now() < this.summaryAfter || !this.config.appChatIds?.length && !this.config.customerGroups)
      return;
    const groups = [];
    for (const id of this.config.appChatIds ?? []) {
      const result = await this.api.appChat(id, signal);
      groups.push({ id, name: result.chat_info?.name || id, kind: "app" });
    }
    if (this.config.customerGroups) {
      let cursor = "";
      const seen = new Set;
      do {
        const page = await this.api.customerGroups(cursor, signal);
        for (const group of page.group_chat_list) {
          const detail = await this.api.customerGroup(group.chat_id, signal);
          groups.push({ id: group.chat_id, name: detail.group_chat.name || group.chat_id, kind: "customer" });
        }
        seen.add(cursor);
        cursor = page.next_cursor || "";
        if (cursor && seen.has(cursor))
          throw new ApiError(502);
      } while (cursor);
    }
    signal.throwIfAborted();
    if (JSON.stringify(groups) !== JSON.stringify(this.inbox.groups()))
      this.inbox.commit([], undefined, groups);
    this.summaryAfter = Date.now() + 5 * 60000;
  }
  listen(signal, failures = 0) {
    const notify = this.config.mode === "callback" ? undefined : this.config.relay?.notify;
    if (!notify || signal.aborted)
      return;
    const socket = new WebSocket(endpoint(notify, "wss:"));
    this.socket = socket;
    socket.addEventListener("open", () => {
      failures = 0;
    });
    socket.addEventListener("message", () => {
      if (!this.failure)
        this.timer?.abort();
    });
    socket.addEventListener("error", () => socket.close());
    socket.addEventListener("close", () => {
      if (signal.aborted)
        return;
      this.notifyRetry = setTimeout(() => this.listen(signal, failures + 1), Math.min(30000, this.interval * 2 ** failures));
    });
  }
  async start() {
    if (this.controller)
      return;
    const isRelay = inferMode(this.config) === "relay";
    if (isRelay && this.config.relay) {
      endpoint(this.config.relay.url, "https:");
      if (this.config.relay.notify)
        endpoint(this.config.relay.notify, "wss:");
    }
    const { signal } = this.controller = new AbortController;
    try {
      if (!isRelay && this.config.port !== undefined) {
        const keys = callbackKeys(this.config);
        if (!keys)
          throw Error("缺少回调校验 Token 或消息加密密钥。");
        this.server = gateway(keys, (xml) => this.callback(xml));
        this.server.listen(this.config.port, "127.0.0.1");
        await once(this.server, "listening", { signal });
      }
      this.listen(signal);
      this.loop = this.poll(signal);
    } catch {
      await this.stop();
      throw Error("无法启动本地回调或授权中继，请核对配置和监听端口是否被占用。");
    }
  }
  async poll(signal) {
    let failures = 0;
    while (!signal.aborted) {
      let wait = this.interval;
      try {
        await this.pull(signal);
        await this.summaries(signal);
        this.failure = undefined;
        failures = 0;
      } catch (error) {
        if (signal.aborted)
          break;
        const problem = error instanceof ApiError ? error : new ApiError(503);
        this.failure = { code: problem.code, message: problem.message };
        wait = Math.max(problem.retryMs, Math.min(300000, this.interval * 2 ** ++failures));
      }
      this.timer = new AbortController;
      await delay(wait, undefined, { signal: AbortSignal.any([signal, this.timer.signal]) }).catch(() => {});
    }
  }
  async stop() {
    this.controller?.abort();
    clearTimeout(this.notifyRetry);
    this.socket?.close();
    this.socket = undefined;
    const server = this.server;
    this.server = undefined;
    const stopped = server && new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await Promise.all([stopped, this.loop]);
    this.controller = undefined;
  }
}

// src/index.ts
var name = "dsh-worka-wecom";
var inject = ["worka"];
async function apply(ctx) {
  const host = ctx.worka;
  const route = routing(host);
  const root = join(host.dataRoot, "providers", "wecom");
  mkdirSync3(root, { recursive: true, mode: 448 });
  const ownerFile = join(root, "owner");
  const credFile = join(root, "credentials.json");
  let owner;
  try {
    owner = readFileSync2(ownerFile, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT")
      throw error;
  }
  const inbox = new Inbox(join(root, "inbox.json"));
  let sync;
  let monitor;
  let checking = false;
  let closed = false;
  let generation = 0;
  const configure = () => credentials(credFile).then((config) => new Sync(config, inbox));
  const allowed = async (noteId) => {
    const note = await host.app.core.getNote(noteId);
    return note?.value.name === "企业微信 (WeCom)" && !note.value.archived && !note.value.followingPaused && await host.app.core.desktopRunnable(note.value.desktopId);
  };
  const stop = async () => {
    generation++;
    clearInterval(monitor);
    monitor = undefined;
    const running = sync;
    sync = undefined;
    await running?.stop();
  };
  const dispose = await host.register("wecom", {
    async invoke(method, input, caller) {
      const id = caller.noteId;
      if (closed || !id || owner && id !== owner)
        throw Error("此操作只供所属企业微信便笺使用。");
      if (["appendTodo", "knowledge", "feature", "autoStatus", "setAuto"].includes(method)) {
        const note = await host.app.core.getNote(id);
        if (!note?.value.desktopId || note.value.name !== "企业微信 (WeCom)" || note.value.archived)
          throw Error("企业微信便笺不可用。");
        if (method === "appendTodo" && !await allowed(id))
          throw Error("企业微信便笺已暂停。");
        return route(method, note.value.desktopId, id, input, caller);
      }
      if (method === "snapshot") {
        return {
          ...sync?.status(),
          running: Boolean(sync?.status().running),
          groups: owner ? inbox.groups() : [],
          messages: owner ? inbox.messages().slice(0, 100) : [],
          setup: await readSetup(credFile)
        };
      }
      const ownerDiagnosis = method === "diagnose" && caller.kind === "agent" && caller.controlNoteId === id;
      if (caller.kind !== "user" && !ownerDiagnosis)
        throw Error("请直接在企业微信便笺界面操作。");
      if (method === "pause") {
        await stop();
        return { running: false };
      }
      if (!["diagnose", "start", "saveConfig"].includes(method) || !await allowed(id))
        throw Error("请先恢复企业微信便笺。");
      if (checking)
        throw Error("企业微信连接正在处理，请稍后重试。");
      checking = true;
      const attempt = generation;
      try {
        if (method === "saveConfig") {
          const setup = await saveSetup(credFile, input);
          await stop();
          if (!owner) {
            writeFileSync2(ownerFile, id, { mode: 384 });
            owner = id;
          }
          return {
            setup,
            running: false,
            diagnostic: {
              ready: false,
              code: null,
              message: "凭据已遮蔽并按 0600 权限保存在本机（默认只读，未开启同步）。请点击「检查连接」验证令牌与可信 IP。"
            }
          };
        }
        let configError = "";
        const candidate = sync ?? await configure().catch((error) => {
          configError = error?.code === "ENOENT" ? "尚未保存接入凭据：请在便笺上方选择接收方式，填写所需字段并点击「保存本机配置」。" : error instanceof Error ? error.message : "请在便笺上方填写并保存有效的企业微信接入配置。";
          return;
        });
        if (!candidate) {
          const message = configError || "请在便笺上方填写并保存有效的企业微信接入配置。";
          if (method === "diagnose")
            return { ready: false, code: null, message };
          throw Error(message);
        }
        if (method === "diagnose")
          return await candidate.diagnose(AbortSignal.timeout(12000));
        if (sync)
          return { running: true };
        if (!await allowed(id) || closed || attempt !== generation)
          throw Error("企业微信便笺当前已暂停。");
        sync = candidate;
        await candidate.start();
        if (attempt !== generation)
          return { running: false };
        if (!owner) {
          writeFileSync2(ownerFile, id, { mode: 384 });
          owner = id;
        }
        monitor = setInterval(() => {
          allowed(id).then((active) => {
            if (!active)
              return stop();
          }).catch(() => stop());
        }, 500);
        return { running: true };
      } catch (error) {
        if (method === "start")
          await stop();
        throw error;
      } finally {
        checking = false;
      }
    },
    beginClose() {
      closed = true;
      return stop();
    },
    close: stop
  });
  ctx.effect(() => dispose, "WeCom read-only provider");
}
export {
  apply,
  inject,
  name
};
