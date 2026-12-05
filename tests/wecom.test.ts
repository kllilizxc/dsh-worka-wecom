import { afterEach, expect, test } from 'bun:test';
import { createServer } from 'node:http';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WeComApi } from '../src/api';
import { encrypt, gateway, signature } from '../src/callback';
import { fromCallback, Inbox } from '../src/inbox';
import { Sync } from '../src/sync';
import { routing } from '../src/routing';
import { apply } from '../src/index';
import { appendSuccessMessage, findLinkedCaseSibling, formatAppendError, needsFollowUp } from '../template/follow-up';

const clean: (() => unknown | Promise<unknown>)[] = [];
afterEach(async () => { for (const dispose of clean.splice(0).reverse()) await dispose(); });
const config = { corpId: 'fictional', token: 'fixture', encodingAESKey: 'a'.repeat(43), corpSecret: 'fixture-only' };
const signal = () => AbortSignal.timeout(3000);
const xml = '<xml><MsgId>810001</MsgId><MsgType>text</MsgType><CreateTime>1790000000</CreateTime><FromUserName>demo</FromUserName><Content><![CDATA[补充 A&B]]></Content></xml>';
async function serve(server: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  clean.push(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  if (typeof address === 'string' || !address) throw Error('未取得测试端口');
  return 'http://127.0.0.1:' + address.port;
}
function signed(origin: string, data: string, echo = false, valid = true) {
  const url = new URL('/wecom/callback', origin);
  url.search = new URLSearchParams({ timestamp: '1790000000', nonce: 'test',
    msg_signature: signature(valid ? config.token : 'wrong', '1790000000', 'test', data), ...(echo && { echostr: data }) }).toString();
  return url;
}
function store() {
  const dir = mkdtempSync(join(tmpdir(), 'wecom-test-'));
  clean.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'inbox.json');
  return { inbox: new Inbox(path), path };
}
test('GET challenge returns raw bytes and validates CorpID', async () => {
  const origin = await serve(gateway(config, () => {}));
  const response = await fetch(signed(origin, encrypt(config, '挑战+'), true));
  expect(await response.text()).toBe('挑战+');
  expect((await fetch(signed(origin, encrypt({ ...config, corpId: 'other' }, '挑战'), true))).status).toBe(403);
});
test('POST decrypts and rejects tampered signature', async () => {
  const events: string[] = [];
  const origin = await serve(gateway(config, value => events.push(value)));
  const data = encrypt(config, xml);
  const post = (valid: boolean) => fetch(signed(origin, data, false, valid), { method: 'POST', body: '<xml><Encrypt><![CDATA[' + data + ']]></Encrypt></xml>' });
  expect(await (await post(true)).text()).toBe('success');
  expect((await post(false)).status).toBe(403);
  expect(events).toEqual([xml]);
});
test('60020 produces actionable diagnostic without raw server data', async () => {
  const origin = await serve(createServer((_req, res) => res.end(JSON.stringify({ errcode: 60020, errmsg: 'fixture-only' }))));
  const runtime = new Sync(config, store().inbox, 30, new WeComApi(config, origin));
  expect(await runtime.diagnose(signal())).toEqual({ ready: false, code: 60020, message: expect.stringContaining('可信 IP') });
});
for (const code of [42001, 40014]) {
  test(`${code} refreshes and retries once`, async () => {
    let tokens = 0, calls = 0;
    const origin = await serve(createServer((req, res) => {
      const url = new URL(req.url!, 'http://localhost');
      const result = url.pathname.endsWith('gettoken') ?
        { errcode: 0, access_token: 'token-' + ++tokens, expires_in: 7200 } :
        (++calls === 1 || code === 40014 ? { errcode: code } : { errcode: 0, chat_info: { name: 'Demo' } });
      res.end(JSON.stringify(result));
    }));
    const api = new WeComApi(config, origin);
    if (code === 40014) await expect(api.appChat('demo', signal())).rejects.toMatchObject({ code, message: expect.stringContaining('核对') });
    else {
      await expect(api.appChat('demo', signal())).resolves.toMatchObject({ chat_info: { name: 'Demo' } });
      await api.accessToken(signal());
    }
    expect([tokens, calls]).toEqual([2, 2]);
  });
}
test('duplicate MsgId and committed cursor survive reopen', () => {
  const { inbox, path } = store();
  const row = fromCallback(xml)!;
  inbox.commit([row], { source: 'relay', cursor: 'seq-2' });
  inbox.commit([{ ...row, text: 'changed' }]);
  const restored = new Inbox(path);
  expect(restored.messages()).toEqual([row]);
  expect(restored.cursor('relay')).toBe('seq-2');
});
test('same issue resolves follow-ups without merging unrelated group traffic', () => {
  const { inbox } = store();
  const first = { ...fromCallback(xml)!, issue: 'A-111' };
  const second = { ...first, id: '810002', text: 'new detail' };
  inbox.commit([first, second, { ...second, id: '810003', issue: undefined }, { ...second, id: '810004', room: 'other' }]);
  expect(inbox.followUps(first).map(row => row.id)).toEqual([first.id, second.id]);
});
test('relay honors Retry-After and reconnects WebSocket, pause and unload stop sync', async () => {
  let reads = 0, sockets = 0, closed = 0;
  const times: number[] = [];
  const archive = { ...fromCallback(xml)!, id: 'archive-1' };
  const mock = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req, server) {
      if (new URL(req.url).pathname === '/notifications') {
        if (server.upgrade(req)) return;
        return new Response('', { status: 400 });
      }
      expect(req.headers.get('authorization')).toBe('Bearer fixture-only');
      times.push(Date.now());
      if (++reads === 1) return new Response('', { status: 429, headers: { 'Retry-After': '1' } });
      return Response.json({ nextCursor: 'cursor-1', items: [{ kind: 'archive', message: archive }] });
    },
    websocket: {
      open(ws) { if (++sockets === 1) ws.close(); else ws.send('available'); },
      close() { closed++; },
    },
  });
  clean.push(() => mock.stop(true));
  const { inbox, path } = store();
  const runtime = new Sync({ ...config, relay: {
    url: 'http://127.0.0.1:' + mock.port + '/queue', bearer: 'fixture-only',
    notify: 'ws://127.0.0.1:' + mock.port + '/notifications',
  } }, inbox, 25);
  clean.push(() => runtime.stop());
  await runtime.start();
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 180 && !condition(); i++) await Bun.sleep(10);
    expect(condition()).toBe(true);
  };
  await until(() => inbox.cursor('relay') === 'cursor-1' && sockets >= 2);
  expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(950);
  await runtime.stop();
  await until(() => closed >= 2);
  const paused = reads;
  await Bun.sleep(100);
  expect(reads).toBe(paused);
  await runtime.start();
  await until(() => reads > paused);
  await runtime.stop();
  expect(runtime.status().running).toBe(false);
  expect(new Inbox(path).messages()).toHaveLength(1);
}, 4000);

test('loopback tunnel proxy preserves the signed callback path, query and body', async () => {
  const { inbox, path } = store();
  const backend = gateway(config, plaintext => {
    const message = fromCallback(plaintext);
    if (message) inbox.commit([message]);
  });
  const upstream = await serve(backend);
  const entrance = await serve(createServer(async (request, response) => {
    const destination = new URL(request.url!, upstream);
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const reply = await fetch(destination, {
        method: request.method,
        ...(request.method === 'POST' && { body: Buffer.concat(chunks) }),
      });
      response.writeHead(reply.status).end(Buffer.from(await reply.arrayBuffer()));
    } catch {
      response.writeHead(502).end();
    }
  }));
  const challenge = await fetch(signed(entrance, encrypt(config, '本地代理验证'), true));
  expect(await challenge.text()).toBe('本地代理验证');
  const encrypted = encrypt(config, xml);
  const callback = () => fetch(signed(entrance, encrypted), {
    method: 'POST', body: '<xml><Encrypt><![CDATA[' + encrypted + ']]></Encrypt></xml>',
  });
  expect(await (await callback()).text()).toBe('success');
  expect(await (await callback()).text()).toBe('success');
  expect(new Inbox(path).messages()).toEqual([fromCallback(xml)!]);
});

test('manual routing keeps automatic subscriptions off and writes relations through the user interface', async () => {
  const base = { key: 'demo:m1', sourceId: 'm1', room: '项目群', sender: '演示成员',
    time: 1790000000000, text: '初始证据', source: 'demo', issue: 'case1', demo: true };
  const relation = { id: 'relation', name: '企业微信 → 待办', nodeIds: ['wecom', 'todo'], revision: '1',
    enabled: false, subscriptions: [], nodes: [{ noteId: 'wecom', name: '企业微信 (WeCom)' }, { noteId: 'todo', name: '待办' }],
    links: [] as { source: { noteId: string; recordId: string }; target: { noteId: string; recordId: string }; label?: string }[],
  };
  const commands: string[] = [];
  let item: { title: string; description: string } | undefined;
  const route = routing({ app: {
    skillConnections: { list: async () => [relation], get: async () => relation },
    skillBindings: { forNote: async () => [] },
    async dispatch(method, input, caller) {
      expect(caller.kind).toBe('user');
      commands.push(method);
      if (method === 'note.query' && input.name === 'evidence') {
        return { data: (input.input as { id: string }).id === base.key ? base : { ...base, key: 'demo:m2', text: '后续证据' } };
      }
      if (method === 'note.query' && input.name === 'items') return { data: { item } };
      if (method === 'action.invoke') {
        item = input.input as typeof item;
        return { itemId: 'todo-1' };
      }
      if (method === 'connection.update') {
        expect(input.revision).toBe(relation.revision);
        expect(Object.keys(input.change as object)).toEqual(['links']);
        relation.links = (input.change as { links: typeof relation.links }).links;
        relation.revision = '2';
        return relation;
      }
      throw Error('用户入口调用了意外接口');
    },
  } });
  const caller = { kind: 'user', noteId: 'wecom' };
  expect(await route('appendTodo', 'desk', 'wecom', { id: base.key }, caller)).toEqual({ itemId: 'todo-1', noteId: 'todo' });
  expect(await route('appendTodo', 'desk', 'wecom', { id: 'demo:m2' }, caller)).toEqual({ itemId: 'todo-1', noteId: 'todo' });
  expect(item?.description).toContain('初始证据');
  expect(item?.description).toContain('后续证据');
  expect(commands.filter(value => value === 'connection.update')).toHaveLength(1);
  expect(relation.links).toHaveLength(1);
  expect(relation.enabled).toBe(false);
  expect(relation.subscriptions).toEqual([]);
});


test('approval callback classifies native reminders separately from status changes', () => {
  const approval = `<xml><MsgType>event</MsgType><Event>sys_approval_change</Event>
    <FromUserName>demo</FromUserName><CreateTime>1790000000</CreateTime>
    <ApprovalInfo><SpNo>1001</SpNo><SpStatus>1</SpStatus><StatuChangeEvent>5</StatuChangeEvent></ApprovalInfo></xml>`;
  expect(fromCallback(approval)).toMatchObject({ category: 'request', issue: 'approval:1001', text: '审批 1001 催办' });
  expect(fromCallback(approval.replace('>5<', '>1<'))).toMatchObject({ category: 'context', issue: 'approval:1001' });
});

test('provider pause and unload close the relay and retain persisted messages', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'wecom-provider-'));
  clean.push(() => rmSync(dataRoot, { recursive: true, force: true }));
  const credentialsDir = join(dataRoot, 'providers', 'wecom');
  mkdirSync(credentialsDir, { recursive: true });
  let pulls = 0;
  let opened = 0;
  let closed = 0;
  const mock = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    fetch(req, server) {
      if (new URL(req.url).pathname === '/notify') return server.upgrade(req) ? undefined : new Response(null, { status: 400 });
      pulls++;
      return Response.json({ nextCursor: '1', items: [{ kind: 'archive', message: fromCallback(xml) }] });
    },
    websocket: { open() { opened++; }, close() { closed++; } },
  });
  clean.push(() => mock.stop(true));
  writeFileSync(join(credentialsDir, 'credentials.json'), JSON.stringify({
    ...config, relay: { url: `http://127.0.0.1:${mock.port}/queue`, bearer: 'fixture-only', notify: `ws://127.0.0.1:${mock.port}/notify` },
  }), { mode: 0o600 });
  let provider: any;
  await apply({ effect() {}, worka: { dataRoot,
    app: { core: { getNote: async () => ({ value: { name: '企业微信 (WeCom)', desktopId: 'desk' } }), desktopRunnable: async () => true } },
    register: async (_name: string, value: unknown) => { provider = value; return async () => { await provider.beginClose(); await provider.close(); }; },
  } });
  clean.push(() => provider.beginClose());
  const invoke = (method: string) => provider.invoke(method, {}, { kind: 'user', noteId: 'wecom' });
  const until = async (condition: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 4000;
    do {
      if (await condition()) return;
      await Bun.sleep(10);
    } while (Date.now() < deadline);
    expect(await condition()).toBe(true);
  };
  await invoke('start');
  await until(async () => opened === 1 && (await invoke('snapshot')).messages.length === 1);
  await invoke('pause');
  await until(() => closed === 1);
  expect(await invoke('snapshot')).toMatchObject({ running: false, messages: [expect.objectContaining({ id: '810001' })] });
  await invoke('start');
  await until(() => opened === 2);
  await provider.beginClose();
  await provider.close();
  await until(() => closed === 2);
  const finalPulls = pulls;
  await Bun.sleep(60);
  expect(pulls).toBe(finalPulls);
  expect(new Inbox(join(credentialsDir, 'inbox.json')).messages()).toHaveLength(1);
}, 12_000);

test('40001 invalid credential produces actionable secret diagnostic without raw server data', async () => {
  const origin = await serve(createServer((_req, res) => res.end(JSON.stringify({ errcode: 40001, errmsg: 'raw-secret-error' }))));
  const runtime = new Sync(config, store().inbox, 30, new WeComApi(config, origin));
  const result = await runtime.diagnose(signal());
  expect(result).toEqual({ ready: false, code: 40001, message: expect.stringContaining('Secret') });
  expect(result.message).not.toContain('raw-secret-error');
});

test('in-note saveConfig enforces 0600 permissions, masks secrets, retains saved secrets on partial edit, and validates by receive mode', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'wecom-save-config-'));
  clean.push(() => rmSync(dataRoot, { recursive: true, force: true }));
  let provider: any;
  await apply({ effect() {}, worka: { dataRoot,
    app: { core: { getNote: async () => ({ value: { name: '企业微信 (WeCom)', desktopId: 'desk' } }), desktopRunnable: async () => true } },
    register: async (_name: string, value: unknown) => { provider = value; return async () => { await provider.beginClose(); await provider.close(); }; },
  } });
  clean.push(() => provider.beginClose());

  const userCaller = { kind: 'user', noteId: 'wecom' };
  await expect(provider.invoke('saveConfig', { mode: 'callback', corpId: 'ww-demo' }, { kind: 'agent', noteId: 'wecom', controlNoteId: 'wecom' }))
    .rejects.toThrow('便笺界面');

  const aesKey = 'AbCdEf1234567890AbCdEf1234567890AbCdEf12345';
  const savedCallback = await provider.invoke('saveConfig', {
    mode: 'callback',
    corpId: 'ww-corp-01',
    corpSecret: 'sec-value-9876',
    token: 'tok-value-5432',
    encodingAESKey: aesKey,
    port: 18780,
    appChatIds: ['chat-alpha'],
    customerGroups: true,
  }, userCaller);

  expect(savedCallback.running).toBe(false);
  expect(savedCallback.setup).toEqual({
    configured: true,
    mode: 'callback',
    corpId: 'ww-corp-01',
    port: 18780,
    relayUrl: '',
    relayNotify: '',
    appChatIds: ['chat-alpha'],
    customerGroups: true,
    corpSecretMask: '••••••76',
    tokenMask: '••••••32',
    encodingAESKeyMask: '••••••45',
    relayBearerMask: null,
  });
  const serialized = JSON.stringify(savedCallback);
  expect(serialized).not.toContain('sec-value-9876');
  expect(serialized).not.toContain('tok-value-5432');
  expect(serialized).not.toContain(aesKey);

  const credPath = join(dataRoot, 'providers', 'wecom', 'credentials.json');
  expect(statSync(credPath).mode & 0o777).toBe(0o600);

  const updatedPort = await provider.invoke('saveConfig', {
    mode: 'callback',
    corpId: 'ww-corp-01',
    port: 18900,
    appChatIds: ['chat-alpha', 'chat-beta'],
    customerGroups: false,
  }, userCaller);
  expect(updatedPort.setup.port).toBe(18900);
  expect(updatedPort.setup.corpSecretMask).toBe('••••••76');
  expect(JSON.parse(readFileSync(credPath, 'utf8'))).toMatchObject({
    corpId: 'ww-corp-01',
    corpSecret: 'sec-value-9876',
    token: 'tok-value-5432',
    encodingAESKey: aesKey,
    port: 18900,
  });

  const relayOnlyRoot = mkdtempSync(join(tmpdir(), 'wecom-relay-mode-'));
  clean.push(() => rmSync(relayOnlyRoot, { recursive: true, force: true }));
  let relayProvider: any;
  await apply({ effect() {}, worka: { dataRoot: relayOnlyRoot,
    app: { core: { getNote: async () => ({ value: { name: '企业微信 (WeCom)', desktopId: 'desk' } }), desktopRunnable: async () => true } },
    register: async (_name: string, value: unknown) => { relayProvider = value; return async () => { await relayProvider.beginClose(); await relayProvider.close(); }; },
  } });
  clean.push(() => relayProvider.beginClose());

  await expect(relayProvider.invoke('saveConfig', {
    mode: 'relay', corpId: 'ww-relay', corpSecret: 'relay-secret-11',
  }, userCaller)).rejects.toThrow('授权中继');

  const savedRelay = await relayProvider.invoke('saveConfig', {
    mode: 'relay',
    corpId: 'ww-relay',
    corpSecret: 'relay-secret-11',
    relayUrl: 'https://relay.example.com/wecom/pull',
    relayBearer: 'bearer-token-99',
    relayNotify: 'wss://relay.example.com/wecom/notify',
  }, userCaller);
  expect(savedRelay.setup).toMatchObject({
    configured: true,
    mode: 'relay',
    corpId: 'ww-relay',
    relayUrl: 'https://relay.example.com/wecom/pull',
    relayNotify: 'wss://relay.example.com/wecom/notify',
    corpSecretMask: '••••••11',
    relayBearerMask: '••••••99',
    tokenMask: null,
    encodingAESKeyMask: null,
  });
  const relayCredPath = join(relayOnlyRoot, 'providers', 'wecom', 'credentials.json');
  expect(statSync(relayCredPath).mode & 0o777).toBe(0o600);

  chmodSync(relayCredPath, 0o644);
  const brokenSnap = await relayProvider.invoke('snapshot', {}, userCaller);
  expect(brokenSnap.setup.configured).toBe(false);
  expect(brokenSnap.setup.permissionIssue).toContain('0600');
});

test('follow-up append merges into existing Todo across dash variants, deduplicates repeated clicks, and recovers after transient failures', async () => {
  const originMsg = {
    key: 'demo:project-1', sourceId: 'project-1', room: '纸鸢项目群', sender: '云舟',
    time: 1795923900000, text: '@小岚 请催办纸鸢试运行的上线审批，审批单 ZY-17。',
    source: 'demo', category: 'mention' as const, issue: 'ZY-17', demo: true as const,
  };
  const followUpMsg = {
    key: 'demo:project-2', sourceId: 'project-2', room: '纸鸢项目群', sender: '云舟',
    time: 1795924020000, text: 'ZY–17 补充：复核已完成，审批请在周五前确认。',
    source: 'demo', category: 'context' as const, issue: 'ZY–17', demo: true as const,
  };

  const todos = new Map<string, { id: string; title: string; description: string; sourceKey: string }>();
  const bySource = new Map<string, string>();
  const seenFailedRequests = new Set<string>();
  let failNextUpsert = false;
  let conflictNextLinkWrite = false;

  const relation = {
    id: 'rel-wecom-todo',
    name: '企业微信 → 待办',
    nodeIds: ['wecom', 'todo'],
    revision: 'r1',
    enabled: false,
    nodes: [{ noteId: 'wecom', name: '企业微信 (WeCom)' }, { noteId: 'todo', name: '待办' }],
    links: [] as { source: { noteId: string; recordId: string }; target: { noteId: string; recordId: string }; label?: string }[],
  };

  let linkedPrimaryId: string | undefined;
  const route = routing({
    app: {
      skillConnections: { list: async () => [relation], get: async () => relation },
      skillBindings: { forNote: async () => [] },
      async dispatch(method, input) {
        if (method === 'note.query' && input.name === 'evidence') {
          const targetId = (input.input as { id: string }).id;
          if (targetId === originMsg.key) return { data: originMsg };
          return {
            data: linkedPrimaryId
              ? { ...followUpMsg, itemId: linkedPrimaryId, todoNoteId: 'todo' }
              : followUpMsg,
          };
        }
        if (method === 'note.query' && input.name === 'items') {
          const itemId = (input.input as { itemId: string }).itemId;
          return { data: { item: todos.get(itemId) ?? null } };
        }
        if (method === 'action.invoke') {
          const reqId = String(input.requestId);
          if (seenFailedRequests.has(reqId)) {
            return { executionId: 'command:' + reqId, status: 'failed', error: 'cached failure' };
          }
          if (failNextUpsert) {
            failNextUpsert = false;
            seenFailedRequests.add(reqId);
            return { executionId: 'command:' + reqId, status: 'failed', error: '待办服务繁忙，请稍后重试' };
          }
          const payload = input.input as { title: string; description: string; source: { kind: string; itemId: string } };
          const sourceKey = `${payload.source.kind}:${payload.source.itemId}`;
          const existingId = bySource.get(sourceKey);
          const id = existingId ?? `todo-${todos.size + 1}`;
          todos.set(id, { id, title: payload.title, description: payload.description, sourceKey });
          bySource.set(sourceKey, id);
          return { itemId: id };
        }
        if (method === 'connection.update') {
          if (conflictNextLinkWrite) {
            conflictNextLinkWrite = false;
            relation.revision = 'r2';
            throw Error('revision-conflict');
          }
          expect(input.revision).toBe(relation.revision);
          relation.links = (input.change as { links: typeof relation.links }).links;
          relation.revision = 'r3';
          return relation;
        }
        throw Error('unexpected dispatch ' + method);
      },
    },
  });

  conflictNextLinkWrite = true;
  const first = await route('appendTodo', 'desk', 'wecom', { id: originMsg.key }, { kind: 'user', noteId: 'wecom', requestId: 'click-1' }) as { itemId: string; noteId: string };
  expect(first).toEqual({ itemId: 'todo-1', noteId: 'todo' });
  linkedPrimaryId = first.itemId;
  expect(relation.links).toHaveLength(1);

  // Simulate dropped link entry to verify sibling itemId fallback + transient failure retry
  relation.links = [];
  failNextUpsert = true;
  await expect(route('appendTodo', 'desk', 'wecom', { id: followUpMsg.key }, { kind: 'user', noteId: 'wecom', requestId: 'click-2-fail' }))
    .rejects.toThrow('待办服务繁忙');

  // Retry with a fresh click requestId succeeds instead of wedging on cached failed receipt
  const merged = await route('appendTodo', 'desk', 'wecom', { id: followUpMsg.key }, { kind: 'user', noteId: 'wecom', requestId: 'click-2-retry' });
  expect(merged).toEqual({ itemId: 'todo-1', noteId: 'todo' });
  expect(todos.size).toBe(1);

  // Repeat clicks on both follow-up and original message produce zero duplicate todos or duplicate evidence
  const repeatFollowUp = await route('appendTodo', 'desk', 'wecom', { id: followUpMsg.key }, { kind: 'user', noteId: 'wecom', requestId: 'click-3-repeat' });
  const repeatOrigin = await route('appendTodo', 'desk', 'wecom', { id: originMsg.key }, { kind: 'user', noteId: 'wecom', requestId: 'click-4-repeat' });
  expect(repeatFollowUp).toEqual({ itemId: 'todo-1', noteId: 'todo' });
  expect(repeatOrigin).toEqual({ itemId: 'todo-1', noteId: 'todo' });
  expect(todos.size).toBe(1);

  const saved = todos.get('todo-1')!;
  expect(saved.title).toBe('【演示】@小岚 请催办纸鸢试运行的上线审批，审批单 ZY-17。');
  expect(saved.description.match(/\[企业微信 demo:project-1\]/g)).toHaveLength(1);
  expect(saved.description.match(/\[企业微信 demo:project-2\]/g)).toHaveLength(1);
  expect(saved.description).toContain('纸鸢项目群 · 云舟');
  expect(saved.description).toContain('复核已完成，审批请在周五前确认。');
});

test('follow-up UI helpers count issue-tagged supplements, match same-room siblings, and format retryable failure messages', () => {
  const linkedOrigin = {
    key: 'demo:project-1', source: 'demo', room: '纸鸢项目群', category: 'mention' as const,
    issue: 'ZY-17', handling: 'linked' as const, itemId: 'todo-zy17', todoNoteId: 'todo-note',
  };
  const unlinkedSupplement = {
    key: 'demo:project-2', source: 'demo', room: '纸鸢项目群', category: 'context' as const, issue: 'ZY–17',
  };
  const plainChatter = {
    key: 'demo:chat-0', source: 'demo', room: '纸鸢项目群', category: 'context' as const,
  };
  const otherRoomSameCode = {
    key: 'demo:other-1', source: 'demo', room: '白鹭客户群', category: 'context' as const, issue: 'ZY-17',
  };

  expect(needsFollowUp(unlinkedSupplement)).toBe(true);
  expect(needsFollowUp(plainChatter)).toBe(false);
  expect(needsFollowUp(linkedOrigin)).toBe(false);

  expect(findLinkedCaseSibling(unlinkedSupplement, [linkedOrigin])?.itemId).toBe('todo-zy17');
  expect(findLinkedCaseSibling(otherRoomSameCode, [linkedOrigin])).toBeUndefined();

  expect(appendSuccessMessage(true)).toContain('同一条待办');
  expect(appendSuccessMessage(false)).toContain('来源证据');
  expect(formatAppendError(new Error('The computer is temporarily unreachable'))).toContain('重试追加');
  expect(formatAppendError(new Error('找不到唯一的企业微信桌面连线。'))).toContain('企业微信 → 待办');
  expect(formatAppendError(new Error('自定义业务异常'))).toContain('重试追加');
});
