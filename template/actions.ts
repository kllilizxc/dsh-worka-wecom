import { z } from '@realiz3r/worka-runtime';
import { findLinkedCaseSibling, normalizeIssue } from './follow-up';
import { auto, diagnostic, group, message, note, setup } from './model';
export { note } from './model';

const id = z.object({ id: z.string() });
const rows = z.array(message);
export const inbox = note.query({
  description: '读取最近收件、接入配置遮蔽摘要及分流状态', output: z.object({
    items: rows, running: z.boolean(), groups: z.array(group),
    auto: auto.optional(), diagnostic: diagnostic.optional(), setup: setup.optional(),
  }),
}, async ctx => ({ ...await ctx.state.get(), items: (await ctx.db.find('messages', { sort: [{ field: 'time', direction: 'desc' }], limit: 100 })).items }));

export const evidence = note.query({
  visibility: 'public', description: '读取明确被选中的消息来源证据', input: id, output: message.nullable(),
}, async (ctx, { id }) => {
  const row = await ctx.db.get('messages', id);
  if (!row || !['pending', 'linked'].includes(row.handling ?? '')) return null;
  if (row.itemId || !normalizeIssue(row.issue)) return row;
  const all = (await ctx.db.find('messages', { sort: [{ field: 'time', direction: 'desc' }], limit: 100 })).items;
  const sibling = findLinkedCaseSibling(row, all);
  return sibling ? { ...row, itemId: sibling.itemId, todoNoteId: sibling.todoNoteId } : row;
});

export const ingest = note.mutation({
  visibility: 'private', description: '幂等保存导入消息，保留已分流状态',
  input: z.object({ items: rows }),
}, async (ctx, { items }) => {
  for (const item of items) {
    if (await ctx.db.get('messages', item.key)) continue;
    const norm = normalizeIssue(item.issue);
    const normalized = norm ? { ...item, issue: norm } : item;
    await ctx.db.put('messages', normalized.key, normalized);
    if (!normalized.demo && (normalized.category !== 'context' || norm)) {
      await todoRequested.publish(ctx, { id: normalized.key, caseKey: norm ?? normalized.key }, { key: normalized.key });
    }
  }
});

export const updateStatus = note.mutation({
  visibility: 'private', description: '保存当前同步、遮蔽配置摘要和诊断结果',
  input: z.object({
    running: z.boolean().optional(),
    groups: z.array(group).optional(),
    auto: auto.optional(),
    diagnostic: diagnostic.nullable().optional(),
    setup: setup.optional(),
  }),
}, async (ctx, { diagnostic: nextDiag, ...rest }) => {
  const current = await ctx.state.get();
  const merged = { ...current, ...rest };
  if (nextDiag === null) delete merged.diagnostic;
  else if (nextDiag !== undefined) merged.diagnostic = nextDiag;
  await ctx.state.put(merged);
});

export const saveConfig = note.action({
  description: '保存企业微信接收方式与凭据（本机 0600 独立存储，界面仅保留遮蔽摘要）',
  input: z.object({
    mode: z.enum(['callback', 'relay']),
    corpId: z.string().trim().max(128),
    corpSecret: z.string().max(256).optional(),
    token: z.string().max(256).optional(),
    encodingAESKey: z.string().max(128).optional(),
    port: z.number().int().min(1024).max(65535).nullable().optional(),
    relayUrl: z.string().max(1000).optional(),
    relayBearer: z.string().max(512).optional(),
    relayNotify: z.string().max(1000).optional(),
    appChatIds: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
    customerGroups: z.boolean().optional(),
  }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
}, async (ctx, input) => {
  try {
    const result = await ctx.host.extensions.request('wecom', 'saveConfig', input);
    const routing = await ctx.host.extensions.request('wecom', 'autoStatus', {}).catch(() => undefined);
    const parsedDiag = diagnostic.parse(result.diagnostic);
    await ctx.runMutation(updateStatus, {
      running: false,
      setup: setup.parse(result.setup),
      ...(routing ? { auto: auto.parse(routing) } : {}),
      diagnostic: parsedDiag,
    });
    return { ok: true, message: parsedDiag.message };
  } catch (error) {
    const msg = error instanceof Error && error.message ? error.message : '未能保存配置，请核对所填字段后重试。';
    await ctx.runMutation(updateStatus, { diagnostic: { code: null, ready: false, message: msg } });
    return { ok: false, message: msg };
  }
});

export const syncControl = note.action({
  description: '诊断、启动、暂停或读取本机企业微信同步', idempotent: true,
  input: z.object({ method: z.enum(['diagnose', 'start', 'pause', 'snapshot']) }),
}, async (ctx, { method }) => {
  try {
    const result = await ctx.host.extensions.request('wecom', method, {});
    if (method === 'diagnose') {
      const snap = await ctx.host.extensions.request('wecom', 'snapshot', {}).catch(() => undefined);
      await ctx.runMutation(updateStatus, {
        diagnostic: diagnostic.parse(result),
        ...(snap?.setup ? { setup: setup.parse(snap.setup) } : {}),
      });
      return;
    }
    const { running, groups, failure, messages, setup: rawSetup } = method === 'snapshot' ? result :
      await ctx.host.extensions.request('wecom', 'snapshot', {});
    const routing = await ctx.host.extensions.request('wecom', 'autoStatus', {});
    if (messages?.length) await ctx.runMutation(ingest, { items: messages.map(({ id, ...row }: Omit<z.infer<typeof message>, 'sourceId' | 'key'> & { id: string }) => ({ ...row, sourceId: id, key: row.source + ':' + id })) });
    const parsedSetup = rawSetup ? setup.parse(rawSetup) : undefined;
    const current = await ctx.runQuery(inbox, {});
    const clearLegacyDiag = !failure && current.diagnostic?.message.includes('凭据文件');
    await ctx.runMutation(updateStatus, {
      running,
      groups,
      auto: auto.parse(routing),
      ...(parsedSetup ? { setup: parsedSetup } : {}),
      ...(failure ? { diagnostic: { ...failure, ready: false } } : clearLegacyDiag ? { diagnostic: null } : {}),
    });
  } catch (error) {
    const value = error instanceof Error ? error.message : '';
    const message = value || '同步后台当前不可用，请检查便笺是否暂停或在上方核对接入配置。';
    await ctx.runMutation(updateStatus, { running: false, diagnostic: { code: null, ready: false, message } });
  }
});

export const refreshInbox = note.action({
  description: '把已同步的本机收件更新到便笺', visibility: 'private', idempotent: true,
}, async ctx => {
  const result = await ctx.host.extensions.request('wecom', 'snapshot', {});
  if (!result.running) return;
  const routing = auto.parse(await ctx.host.extensions.request('wecom', 'autoStatus', {}));
  await ctx.runMutation(ingest, { items: result.messages.map(({ id, ...row }: Omit<z.infer<typeof message>, 'sourceId' | 'key'> & { id: string }) =>
    ({ ...row, sourceId: id, key: row.source + ':' + id })) });
  await ctx.runMutation(updateStatus, {
    running: result.running,
    groups: result.groups,
    auto: routing,
    ...(result.setup ? { setup: setup.parse(result.setup) } : {}),
    ...(result.failure ? { diagnostic: { ...result.failure, ready: false } } : {}),
  });
});

export const triggers = note.triggers([
  { id: 'refresh-local-wecom', on: { type: 'interval', everyMs: 30_000 }, run: refreshInbox },
]);

export const setAuto = note.action({
  description: '开启或关闭企业微信到待办的自动分流', input: z.object({ enabled: z.boolean() }), idempotent: true,
}, async (ctx, input) => {
  const value = auto.parse(await ctx.host.extensions.request('wecom', 'setAuto', input));
  await ctx.runMutation(updateStatus, { auto: value });
});

export const markPending = note.mutation({
  visibility: 'private', description: '记录用户选择的消息以授权待办读取', input: id, output: z.boolean(),
}, async (ctx, { id }) => {
  const item = await ctx.db.get('messages', id);
  if (!item) throw Error('这条消息已不可用。');
  if (item.handling === 'linked' && item.itemId && item.todoNoteId) return false;
  const { lastError: _err, ...rest } = item;
  await ctx.db.put('messages', id, { ...rest, handling: 'pending' });
  return true;
});

export const append = note.action({
  visibility: 'public', description: '通过桌面连线追加用户选中或自动分流获授权的消息', input: id,
  output: z.union([z.object({ itemId: z.string(), noteId: z.string() }), z.object({ skipped: z.literal(true) })]),
  idempotent: true,
}, async (ctx, input) => {
  const before = await ctx.runQuery(evidence, input);
  if (before?.handling === 'linked' && before.itemId && before.todoNoteId) {
    return { itemId: before.itemId, noteId: before.todoNoteId };
  }
  await ctx.runMutation(markPending, input);
  try {
    const receipt = await ctx.host.extensions.request('wecom', 'appendTodo', input);
    if (receipt?.skipped) {
      await ctx.runMutation(clearPending, { id: input.id });
      return { skipped: true as const };
    }
    if (!receipt?.itemId || !receipt.noteId) throw Error('待办写入未得到确认，请点击「重试追加」再试一次。');
    await ctx.runMutation(linked, { id: input.id, itemId: receipt.itemId, todoNoteId: receipt.noteId });
    return { itemId: receipt.itemId, noteId: receipt.noteId };
  } catch (error) {
    const reason = error instanceof Error && error.message ? error.message : '追加到待办未完成，请检查桌面连线后重试。';
    await ctx.runMutation(clearPending, { id: input.id, error: reason }).catch(() => {});
    throw Error(reason);
  }
});

export const clearPending = note.mutation({
  visibility: 'private', description: '保留尚未绑定待办的补充消息',
  input: id.extend({ error: z.string().optional() }),
}, async (ctx, { id, error }) => {
  const item = await ctx.db.get('messages', id);
  if (item && item.handling !== 'linked') {
    const { handling: _h, lastError: _err, ...unlinked } = item;
    await ctx.db.put('messages', id, error ? { ...unlinked, lastError: error } : unlinked);
  }
});

export const linked = note.mutation({
  visibility: 'private', description: '保存真实待办写入回执',
  input: id.extend({ itemId: z.string(), todoNoteId: z.string() }),
}, async (ctx, { id, itemId, todoNoteId }) => {
  const item = await ctx.db.get('messages', id);
  if (!item) return;
  const { lastError: _err, ...rest } = item;
  await ctx.db.put('messages', id, { ...rest, handling: 'linked', itemId, todoNoteId });
});

export const related = note.action({
  description: '经桌面连线查询知识库目录或当前功能进展', idempotent: true,
  input: z.object({ kind: z.enum(['knowledge', 'feature']) }),
  output: z.object({ noteId: z.string(), titles: z.array(z.string()).optional(), title: z.string().nullable().optional(), next: z.string().nullable().optional() }),
}, (ctx, { kind }) => ctx.host.extensions.request('wecom', kind, {}));

export const ignore = note.mutation({
  description: '将该消息标记为无需跟进', input: id, output: z.boolean(),
}, async (ctx, { id }) => {
  const item = await ctx.db.get('messages', id);
  if (!item) return false;
  const { lastError: _err, ...rest } = item;
  await ctx.db.put('messages', id, { ...rest, handling: 'ignored' });
  return true;
});

export const saveDraft = note.mutation({
  description: '保存供手动审阅的企业微信回复草稿', output: z.string(),
  input: z.object({ recipient: z.string().trim().min(1).max(200), text: z.string().trim().min(1).max(4000) }),
}, (ctx, input) => ctx.db.insert('drafts', { ...input, createdAt: new Date().toISOString() }));

export const todoRequested = note.event({
  name: 'wecom.todoRequested', visibility: 'public', description: '新到的已授权提及、待办请求或带事项标识的补充',
  payload: z.object({ id: z.string(), caseKey: z.string() }), objectRef: '/id',
});
