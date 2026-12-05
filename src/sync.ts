import { once } from 'node:events';
import { lstat, open } from 'node:fs/promises';
import { chmodSync, constants, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ApiError, retryDelay, WeComApi } from './api';
import { decrypt, gateway, type CallbackConfig } from './callback';
import { fromCallback, type Group, type Inbox, type Message } from './inbox';

export type ReceiveMode = 'callback' | 'relay';

export type Config = {
  mode?: ReceiveMode;
  corpId: string;
  corpSecret: string;
  token?: string;
  encodingAESKey?: string;
  port?: number;
  relay?: { url: string; bearer: string; notify?: string };
  appChatIds?: string[];
  customerGroups?: boolean;
};

export type SetupSummary = {
  configured: boolean;
  permissionIssue?: string;
  mode: ReceiveMode;
  corpId: string;
  port: number | null;
  relayUrl: string;
  relayNotify: string;
  appChatIds: string[];
  customerGroups: boolean;
  corpSecretMask: string | null;
  tokenMask: string | null;
  encodingAESKeyMask: string | null;
  relayBearerMask: string | null;
};

export type SetupInput = {
  mode: ReceiveMode;
  corpId: string;
  corpSecret?: string;
  token?: string;
  encodingAESKey?: string;
  port?: number | null;
  relayUrl?: string;
  relayBearer?: string;
  relayNotify?: string;
  appChatIds?: string[];
  customerGroups?: boolean;
};

export function maskSecret(value?: string): string | null {
  if (!value) return null;
  return value.length >= 6 ? '••••••' + value.slice(-2) : '••••••••';
}

function endpoint(value: string, protocol: 'https:' | 'wss:') {
  let url: URL;
  try { url = new URL(value); }
  catch { throw Error(protocol === 'https:' ? '授权中继地址格式无效，请填写完整的 https:// 地址。' : '实时唤醒地址格式无效，请填写完整的 wss:// 地址。'); }
  if (url.username || url.password || url.hash || (url.protocol !== protocol &&
      !(url.hostname === '127.0.0.1' && url.protocol === (protocol === 'https:' ? 'http:' : 'ws:')))) {
    throw Error('中继需使用获准的加密地址（https:// 或 wss://）或本机回环地址 127.0.0.1。');
  }
  return url;
}

function inferMode(raw: { mode?: unknown; relay?: { url?: unknown } }): ReceiveMode {
  if (raw.mode === 'relay' || raw.mode === 'callback') return raw.mode;
  return typeof raw.relay?.url === 'string' && raw.relay.url.trim().length > 0 ? 'relay' : 'callback';
}

function validateConfig(raw: Record<string, any>, requireListenPort = false): Config {
  const mode = inferMode(raw);
  const corpId = typeof raw.corpId === 'string' ? raw.corpId.trim() : '';
  const corpSecret = typeof raw.corpSecret === 'string' ? raw.corpSecret.trim() : '';
  if (!corpId || !corpSecret) throw Error('请填写企业 ID 和自建应用 Secret。');

  const token = typeof raw.token === 'string' && raw.token.trim() ? raw.token.trim() : undefined;
  const encodingAESKey = typeof raw.encodingAESKey === 'string' && raw.encodingAESKey.trim() ? raw.encodingAESKey.trim() : undefined;

  if (mode === 'callback' && (!token || !encodingAESKey)) {
    throw Error('自建应用回调方式需填写回调校验 Token 和 43 位消息加密密钥。');
  }
  if ((token && !encodingAESKey) || (!token && encodingAESKey)) {
    throw Error('回调校验 Token 与 43 位消息加密密钥需成对填写。');
  }
  if (encodingAESKey && !/^[A-Za-z0-9]{43}$/.test(encodingAESKey)) {
    throw Error('消息加密密钥（EncodingAESKey）须为企业微信后台生成的 43 位字母或数字。');
  }

  let port: number | undefined;
  if (raw.port !== undefined && raw.port !== null && raw.port !== '') {
    const num = Number(raw.port);
    const minPort = requireListenPort ? 1024 : 0;
    if (!Number.isInteger(num) || num < minPort || num > 65535) {
      throw Error('本机回调监听端口请填写 1024–65535 之间的整数。');
    }
    port = num;
  } else if (mode === 'callback' && requireListenPort) {
    throw Error('请填写本机回调监听端口（1024–65535，仅绑定 127.0.0.1）。');
  }

  let relay: Config['relay'];
  if (mode === 'relay' || raw.relay) {
    const relayUrl = typeof raw.relay?.url === 'string' ? raw.relay.url.trim() : '';
    const relayBearer = typeof raw.relay?.bearer === 'string' ? raw.relay.bearer.trim() : '';
    const relayNotify = typeof raw.relay?.notify === 'string' && raw.relay.notify.trim() ? raw.relay.notify.trim() : undefined;
    if (mode === 'relay' && (!relayUrl || !relayBearer)) {
      throw Error('企业授权中继方式需填写授权中继地址与中继访问令牌。');
    }
    if (relayUrl) {
      endpoint(relayUrl, 'https:');
      if (!relayBearer) throw Error('请填写中继访问令牌。');
      if (relayNotify) endpoint(relayNotify, 'wss:');
      relay = { url: relayUrl, bearer: relayBearer, ...(relayNotify ? { notify: relayNotify } : {}) };
    }
  }

  const appChatIds = Array.isArray(raw.appChatIds)
    ? [...new Set(raw.appChatIds.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean))].slice(0, 50)
    : undefined;
  const customerGroups = Boolean(raw.customerGroups);

  return {
    mode,
    corpId,
    corpSecret,
    ...(token ? { token } : {}),
    ...(encodingAESKey ? { encodingAESKey } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(relay ? { relay } : {}),
    ...(appChatIds?.length ? { appChatIds } : {}),
    ...(customerGroups ? { customerGroups: true } : {}),
  };
}

export async function credentials(path: string): Promise<Config> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600) {
      throw Error('本机凭据文件需归当前用户所有且权限为 0600，请在便笺接入配置中重新保存以修复。');
    }
    const parsed = JSON.parse(await file.readFile('utf8'));
    if (!parsed || typeof parsed !== 'object') throw Error('本机凭据内容格式无效，请在便笺接入配置中重新保存。');
    return validateConfig(parsed as Record<string, any>);
  } finally { await file.close(); }
}

function emptySetup(): SetupSummary {
  return {
    configured: false,
    mode: 'callback',
    corpId: '',
    port: 18780,
    relayUrl: '',
    relayNotify: '',
    appChatIds: [],
    customerGroups: false,
    corpSecretMask: null,
    tokenMask: null,
    encodingAESKeyMask: null,
    relayBearerMask: null,
  };
}

export function summarizeConfig(config: Config): SetupSummary {
  const mode = inferMode(config);
  return {
    configured: true,
    mode,
    corpId: config.corpId,
    port: config.port ?? 18780,
    relayUrl: config.relay?.url ?? '',
    relayNotify: config.relay?.notify ?? '',
    appChatIds: config.appChatIds ?? [],
    customerGroups: Boolean(config.customerGroups),
    corpSecretMask: maskSecret(config.corpSecret),
    tokenMask: maskSecret(config.token),
    encodingAESKeyMask: maskSecret(config.encodingAESKey),
    relayBearerMask: maskSecret(config.relay?.bearer),
  };
}

export async function readSetup(path: string): Promise<SetupSummary> {
  try {
    return summarizeConfig(await credentials(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return emptySetup();
    return {
      ...emptySetup(),
      permissionIssue: error instanceof Error ? error.message : '本机凭据状态异常，请重新保存配置。',
    };
  }
}

export async function saveSetup(path: string, input: SetupInput): Promise<SetupSummary> {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);

  let previous: Partial<Config> | undefined;
  const existing = await lstat(path).catch(error => {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  });
  if (existing) {
    if (!existing.isFile()) throw Error('拒绝写入非常规凭据文件，请检查本机数据目录。');
    if (existing.uid === process.getuid?.() && (existing.mode & 0o777) === 0o600) {
      previous = await credentials(path).catch(() => undefined);
    }
  }

  const mode: ReceiveMode = input.mode === 'relay' ? 'relay' : 'callback';
  const corpSecret = input.corpSecret?.trim() || previous?.corpSecret || '';
  const token = input.token?.trim() || previous?.token;
  const encodingAESKey = input.encodingAESKey?.trim() || previous?.encodingAESKey;
  const relayUrl = (input.relayUrl ?? previous?.relay?.url ?? '').trim();
  const relayBearer = input.relayBearer?.trim() || previous?.relay?.bearer || '';
  const relayNotify = input.relayNotify !== undefined ? input.relayNotify.trim() : (previous?.relay?.notify ?? '');

  const candidate = validateConfig({
    mode,
    corpId: input.corpId,
    corpSecret,
    token,
    encodingAESKey,
    port: mode === 'callback' ? (input.port ?? previous?.port ?? 18780) : previous?.port,
    relay: mode === 'relay' ? { url: relayUrl, bearer: relayBearer, ...(relayNotify ? { notify: relayNotify } : {}) } : previous?.relay,
    appChatIds: input.appChatIds ?? previous?.appChatIds ?? [],
    customerGroups: input.customerGroups ?? previous?.customerGroups ?? false,
  }, mode === 'callback');

  const draft = `${path}.next.${process.pid}.${Date.now()}`;
  rmSync(draft, { force: true });
  const handle = await open(draft, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.chmod(0o600);
    await handle.writeFile(JSON.stringify(candidate), 'utf8');
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    rmSync(draft, { force: true });
    throw error;
  }
  await handle.close();
  renameSync(draft, path);
  return summarizeConfig(await credentials(path));
}

function archive(row: Message): Message {
  const { id, room, sender, time, text, category, issue } = row;
  if (![id, room, sender, text].every(value => typeof value === 'string' && value.length <= 4000) ||
      !id || !room || !Number.isSafeInteger(time) || time <= 0 ||
      !['mention', 'request', 'context'].includes(category) || (issue !== undefined && (typeof issue !== 'string' || issue.length > 200))) {
    throw Error('授权摘要格式无效');
  }
  return { id, room, sender, time, text, source: 'archive', category, issue };
}

function callbackKeys(config: Config): CallbackConfig | undefined {
  if (!config.token || !config.encodingAESKey) return undefined;
  return { corpId: config.corpId, token: config.token, encodingAESKey: config.encodingAESKey };
}

export class Sync {
  private controller?: AbortController;
  private server?: ReturnType<typeof gateway>;
  private loop?: Promise<void>;
  private socket?: WebSocket;
  private notifyRetry?: ReturnType<typeof setTimeout>;
  private timer?: AbortController;
  private readonly api: WeComApi;
  private failure?: { code: number; message: string };
  private summaryAfter = 0;

  constructor(private config: Config, private inbox: Inbox, private interval = 3000, api?: WeComApi) {
    this.api = api ?? new WeComApi(config);
  }

  status() { return { running: Boolean(this.controller), failure: this.failure ?? null }; }

  async diagnose(signal: AbortSignal) {
    try {
      await this.api.accessToken(signal);
      if (this.config.appChatIds?.[0]) await this.api.appChat(this.config.appChatIds[0], signal);
      if (this.config.customerGroups) await this.api.customerGroups('', signal);
      const isRelay = inferMode(this.config) === 'relay';
      return {
        ready: true,
        code: null,
        message: isRelay
          ? '连接检查通过：企业微信访问令牌有效，可开启同步按只读方式拉取授权中继摘要。'
          : `连接检查通过：企业微信访问令牌有效。开启同步后本机监听 127.0.0.1:${this.config.port ?? 18780}/wecom/callback，请经 HTTPS 隧道在企微后台完成回调验证。`,
      };
    } catch (error) {
      const problem = error instanceof ApiError ? error : new ApiError(503);
      return { ready: false, code: problem.code, message: problem.message };
    }
  }

  private callback(xml: string) {
    const message = fromCallback(xml);
    if (message) this.inbox.commit([message]);
  }

  private async pull(signal: AbortSignal) {
    const config = this.config.relay;
    if (!config || this.config.mode === 'callback') return;
    const url = endpoint(config.url, 'https:');
    url.searchParams.set('cursor', this.inbox.cursor('relay'));
    const response = await fetch(url, { headers: { authorization: `Bearer ${config.bearer}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), redirect: 'error' });
    if (!response.ok) throw new ApiError(response.status, retryDelay(response.headers.get('retry-after')));
    const body = await response.json();
    if (!Array.isArray(body.items) || body.items.length > 200 || typeof body.nextCursor !== 'string') throw new ApiError(502);
    const messages: Message[] = [];
    for (const row of body.items) {
      if (row.kind === 'archive') messages.push(archive(row.message));
      else if (row.kind === 'callback') {
        const keys = callbackKeys(this.config);
        if (!keys) throw new ApiError(403);
        const message = fromCallback(decrypt(keys, new URLSearchParams(row.query), row.encrypted));
        if (message) messages.push(message);
      } else throw new ApiError(502);
    }
    signal.throwIfAborted();
    this.inbox.commit(messages, { source: 'relay', cursor: body.nextCursor });
  }

  private async summaries(signal: AbortSignal) {
    if (Date.now() < this.summaryAfter || (!this.config.appChatIds?.length && !this.config.customerGroups)) return;
    const groups: Group[] = [];
    for (const id of this.config.appChatIds ?? []) {
      const result = await this.api.appChat(id, signal);
      groups.push({ id, name: result.chat_info?.name || id, kind: 'app' });
    }
    if (this.config.customerGroups) {
      let cursor = '';
      const seen = new Set<string>();
      do {
        const page = await this.api.customerGroups(cursor, signal);
        for (const group of page.group_chat_list) {
          const detail = await this.api.customerGroup(group.chat_id, signal);
          groups.push({ id: group.chat_id, name: detail.group_chat.name || group.chat_id, kind: 'customer' });
        }
        seen.add(cursor);
        cursor = page.next_cursor || '';
        if (cursor && seen.has(cursor)) throw new ApiError(502);
      } while (cursor);
    }
    signal.throwIfAborted();
    if (JSON.stringify(groups) !== JSON.stringify(this.inbox.groups())) this.inbox.commit([], undefined, groups);
    this.summaryAfter = Date.now() + 5 * 60_000;
  }

  private listen(signal: AbortSignal, failures = 0) {
    const notify = this.config.mode === 'callback' ? undefined : this.config.relay?.notify;
    if (!notify || signal.aborted) return;
    const socket = new WebSocket(endpoint(notify, 'wss:'));
    this.socket = socket;
    socket.addEventListener('open', () => { failures = 0; });
    socket.addEventListener('message', () => { if (!this.failure) this.timer?.abort(); });
    socket.addEventListener('error', () => socket.close());
    socket.addEventListener('close', () => {
      if (signal.aborted) return;
      this.notifyRetry = setTimeout(() => this.listen(signal, failures + 1), Math.min(30_000, this.interval * 2 ** failures));
    });
  }

  async start() {
    if (this.controller) return;
    const isRelay = inferMode(this.config) === 'relay';
    if (isRelay && this.config.relay) {
      endpoint(this.config.relay.url, 'https:');
      if (this.config.relay.notify) endpoint(this.config.relay.notify, 'wss:');
    }
    const { signal } = this.controller = new AbortController();
    try {
      if (!isRelay && this.config.port !== undefined) {
        const keys = callbackKeys(this.config);
        if (!keys) throw Error('缺少回调校验 Token 或消息加密密钥。');
        this.server = gateway(keys, xml => this.callback(xml));
        this.server.listen(this.config.port, '127.0.0.1');
        await once(this.server, 'listening', { signal });
      }
      this.listen(signal);
      this.loop = this.poll(signal);
    } catch {
      await this.stop();
      throw Error('无法启动本地回调或授权中继，请核对配置和监听端口是否被占用。');
    }
  }

  private async poll(signal: AbortSignal) {
    let failures = 0;
    while (!signal.aborted) {
      let wait = this.interval;
      try {
        await this.pull(signal);
        await this.summaries(signal);
        this.failure = undefined;
        failures = 0;
      } catch (error) {
        if (signal.aborted) break;
        const problem = error instanceof ApiError ? error : new ApiError(503);
        this.failure = { code: problem.code, message: problem.message };
        wait = Math.max(problem.retryMs, Math.min(300_000, this.interval * 2 ** ++failures));
      }
      this.timer = new AbortController();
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
    const stopped = server && new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await Promise.all([stopped, this.loop]);
    this.controller = undefined;
  }
}
