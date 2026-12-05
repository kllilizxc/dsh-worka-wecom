import { createHash, randomUUID } from 'node:crypto';
import { normalizeIssue } from './inbox';

type PublicCaller = {
  kind: string;
  noteId?: string;
  controlNoteId?: string;
  requestId?: string;
  originRequestId?: string;
  skillCause?: { chain: string[]; eventId?: string };
};
type RecordLink = { source: { noteId: string; recordId: string }; target: { noteId: string; recordId: string }; label?: string };
type LegacyBinding = { connectionId: string; kind: string; source: { noteId: string; objectId: string }; target: { noteId: string; objectId: string } };
type Route = { id: string; name: string; archived?: boolean; enabled?: boolean; revision: string; nodeIds: string[];
  nodes: { noteId: string; name: string }[]; links?: RecordLink[] };
type Host = { app: {
  dispatch(method: string, input: Record<string, unknown>, caller: PublicCaller): Promise<any>;
  skillConnections: { list(desktopId: string): Promise<Route[]>; get(id: string): Promise<Route> };
  skillBindings: { forNote(id: string): Promise<LegacyBinding[]> };
} };
type Evidence = {
  key: string; sourceId: string; room: string; sender: string; time: number; text: string;
  source: string; category?: string; issue?: string; itemId?: string; todoNoteId?: string; demo?: boolean;
};

export function routing(host: Host) {
  let queue = Promise.resolve();
  return async (method: string, desktopId: string, noteId: string, input: { id?: string; enabled?: boolean }, caller: PublicCaller) => {
    const role = ['appendTodo', 'autoStatus', 'setAuto'].includes(method) ? ['企业微信 → 待办', '待办'] :
      method === 'knowledge' ? ['企业微信 ↔ 知识库', '知识库'] : ['企业微信 ↔ 功能进展', '功能进展'];
    const links = (await host.app.skillConnections.list(desktopId))
      .filter(link => !link.archived && link.name === role[0] && link.nodeIds.includes(noteId));
    if (method === 'autoStatus' && links.length !== 1) return { available: false, enabled: false };
    if (links.length !== 1) throw Error('找不到唯一的企业微信桌面连线。');
    const [link] = links;
    const targets = link!.nodes.filter(node => node.name === role[1] && node.noteId !== noteId);
    if (targets.length !== 1) throw Error('找不到连线中的目标便笺。');
    const target = targets[0]!.noteId;
    const request = (operation: string, payload: Record<string, unknown>) => host.app.dispatch(operation, payload, caller);
    const query = async (id: string, name: string, input: object) => {
      const result = await request('note.query', { noteId: id, name, input });
      return result?.data ?? result;
    };
    if (method === 'autoStatus') return { available: true, enabled: Boolean(link!.enabled) };
    if (method === 'setAuto') {
      if (caller.kind !== 'user' || typeof input.enabled !== 'boolean') throw Error('请在便笺中明确选择自动分流。');
      const current = await host.app.skillConnections.get(link!.id);
      await request('connection.update', { id: current.id, revision: current.revision, change: { enabled: input.enabled } });
      return { available: true, enabled: Boolean((await host.app.skillConnections.get(current.id)).enabled) };
    }
    if (method === 'knowledge') {
      const rows = await query(target, 'resources', {});
      return { noteId: target, titles: rows.map((row: { title: string }) => row.title) };
    }
    if (method === 'feature') {
      const result = await query(target, 'getFeaturePaged', { id: 'worka-dsh-worka-wecom' });
      return { noteId: target, title: result.record?.title ?? null, next: result.record?.next ?? null };
    }
    const work = queue.then(async () => {
      const row: Evidence | null = await query(noteId, 'evidence', { id: input.id });
      if (!row) throw Error('消息未获追加授权。');
      const issue = normalizeIssue(row.issue);
      const caseKey = issue ? JSON.stringify([row.source, row.room, issue]) : row.key;
      const objectId = createHash('sha256').update(caseKey).digest('hex');
      const relation = await host.app.skillConnections.get(link!.id);
      if (relation.archived || !relation.nodeIds.includes(noteId) || !relation.nodeIds.includes(target)) {
        throw Error('待办连线已变更，请重新选择。');
      }
      const automatic = caller.kind !== 'user' && !(row.demo && caller.controlNoteId === noteId);
      if (automatic) {
        const cause = caller.skillCause;
        if (row.demo || !relation.enabled || cause?.chain.at(-1) !== relation.id || !cause.eventId) {
          throw Error('请开启自动分流，或在便笺中手动追加。');
        }
        const event = await request('connection.event', { id: relation.id, eventId: cause.eventId });
        if (event.name !== 'wecom.todoRequested' || event.noteId !== noteId || event.payload?.id !== row.key) {
          throw Error('自动分流只处理本连线收到的对应收件。');
        }
      }
      const recordLinks = relation.links ?? [];
      const matchesCase = (value: RecordLink) => value.source.noteId === noteId &&
        value.source.recordId === objectId && value.target.noteId === target;
      const canonical = recordLinks.find(matchesCase);
      const legacy = canonical ? undefined : (await host.app.skillBindings.forNote(noteId)).find(value =>
        value.connectionId === relation.id && value.kind === 'wecom-case' &&
        value.source.noteId === noteId && value.source.objectId === objectId && value.target.noteId === target);
      const siblingItemId = row.todoNoteId === target && row.itemId ? row.itemId : undefined;
      const previousId = canonical?.target.recordId ?? legacy?.target.objectId ?? siblingItemId;
      let previous: { title?: string; description?: string } | null = null;
      if (previousId) {
        try {
          previous = (await query(target, 'items', { itemId: previousId }))?.item ?? null;
        } catch {
          throw Error('无法读取已绑定的待办，请检查原事项后重试。');
        }
        if (!previous) throw Error('无法读取已绑定的待办，请检查原事项后重试。');
      }
      if (automatic && row.category === 'context' && !previous) return { skipped: true };
      const marker = '[企业微信 ' + row.key + ']';
      const packet = marker + ' ' + new Date(row.time).toISOString() + ' · ' + row.room + ' · ' + row.sender + '\n' + row.text;
      const prior = previous?.description ?? '';
      const description = prior.includes(marker) ? prior : [prior, packet].filter(Boolean).join('\n\n');
      const title = previous?.title ?? (row.demo ? '【演示】' : '') + row.text.slice(0, 80);
      const callScope = caller.originRequestId || caller.requestId || randomUUID();
      const requestId = 'wecom-append-' + createHash('sha256')
        .update(JSON.stringify([relation.id, row.key, caller.kind, callScope, title, description]))
        .digest('hex');
      const receipt = await request('action.invoke', { noteId: target, action: 'upsertExternalItem', requestId, input: {
        title, description, source: { kind: row.demo ? 'wecom-demo' : 'wecom', itemId: objectId, taskKey: objectId, label: '企业微信' },
      } });
      if (typeof receipt?.itemId !== 'string') {
        throw Error(typeof receipt?.error === 'string' && receipt.error ? receipt.error : '待办没有返回写入回执，请点击「重试追加」。');
      }
      const latest = await host.app.skillConnections.get(relation.id);
      const latestCanonical = (latest.links ?? []).find(matchesCase);
      if (latestCanonical?.target.recordId !== receipt.itemId) {
        const writeLinks = (conn: Route) => request('connection.update', {
          id: conn.id,
          revision: conn.revision,
          change: {
            links: [
              ...(conn.links ?? []).filter(value => !matchesCase(value)),
              { source: { noteId, recordId: objectId }, target: { noteId: target, recordId: receipt.itemId }, label: '企业微信事项' },
            ],
          },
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
