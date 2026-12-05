import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Inbox } from './inbox';
import { routing } from './routing';
import { credentials, readSetup, saveSetup, Sync, type SetupInput } from './sync';

export const name = 'dsh-worka-wecom';
export const inject = ['worka'];

export async function apply(ctx: any) {
  const host = ctx.worka;
  const route = routing(host);
  const root = join(host.dataRoot, 'providers', 'wecom');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const ownerFile = join(root, 'owner');
  const credFile = join(root, 'credentials.json');
  let owner: string | undefined;
  try { owner = readFileSync(ownerFile, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const inbox = new Inbox(join(root, 'inbox.json'));
  let sync: Sync | undefined;
  let monitor: ReturnType<typeof setInterval> | undefined;
  let checking = false;
  let closed = false;
  let generation = 0;
  const configure = () => credentials(credFile).then(config => new Sync(config, inbox));
  const allowed = async (noteId: string) => {
    const note = await host.app.core.getNote(noteId);
    return note?.value.name === '企业微信 (WeCom)' && !note.value.archived && !note.value.followingPaused &&
      await host.app.core.desktopRunnable(note.value.desktopId);
  };
  const stop = async () => {
    generation++;
    clearInterval(monitor);
    monitor = undefined;
    const running = sync;
    sync = undefined;
    await running?.stop();
  };
  const dispose = await host.register('wecom', {
    async invoke(method: string, input: Record<string, unknown>, caller: { noteId?: string; kind: string; controlNoteId?: string }) {
      const id = caller.noteId;
      if (closed || !id || (owner && id !== owner)) throw Error('此操作只供所属企业微信便笺使用。');
      if (['appendTodo', 'knowledge', 'feature', 'autoStatus', 'setAuto'].includes(method)) {
        const note = await host.app.core.getNote(id);
        if (!note?.value.desktopId || note.value.name !== '企业微信 (WeCom)' || note.value.archived) throw Error('企业微信便笺不可用。');
        if (method === 'appendTodo' && !await allowed(id)) throw Error('企业微信便笺已暂停。');
        return route(method, note.value.desktopId, id, input as { id?: string; enabled?: boolean }, caller);
      }
      if (method === 'snapshot') {
        return {
          ...sync?.status(),
          running: Boolean(sync?.status().running),
          groups: owner ? inbox.groups() : [],
          messages: owner ? inbox.messages().slice(0, 100) : [],
          setup: await readSetup(credFile),
        };
      }
      const ownerDiagnosis = method === 'diagnose' && caller.kind === 'agent' && caller.controlNoteId === id;
      if (caller.kind !== 'user' && !ownerDiagnosis) throw Error('请直接在企业微信便笺界面操作。');
      if (method === 'pause') { await stop(); return { running: false }; }
      if (!['diagnose', 'start', 'saveConfig'].includes(method) || !await allowed(id)) throw Error('请先恢复企业微信便笺。');
      if (checking) throw Error('企业微信连接正在处理，请稍后重试。');
      checking = true;
      const attempt = generation;
      try {
        if (method === 'saveConfig') {
          const setup = await saveSetup(credFile, input as unknown as SetupInput);
          await stop();
          if (!owner) { writeFileSync(ownerFile, id, { mode: 0o600 }); owner = id; }
          return {
            setup,
            running: false,
            diagnostic: {
              ready: false,
              code: null,
              message: '凭据已遮蔽并按 0600 权限保存在本机（默认只读，未开启同步）。请点击「检查连接」验证令牌与可信 IP。',
            },
          };
        }
        let configError = '';
        const candidate = sync ?? await configure().catch(error => {
          configError = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
            ? '尚未保存接入凭据：请在便笺上方选择接收方式，填写所需字段并点击「保存本机配置」。'
            : (error instanceof Error ? error.message : '请在便笺上方填写并保存有效的企业微信接入配置。');
          return undefined;
        });
        if (!candidate) {
          const message = configError || '请在便笺上方填写并保存有效的企业微信接入配置。';
          if (method === 'diagnose') return { ready: false, code: null, message };
          throw Error(message);
        }
        if (method === 'diagnose') return await candidate.diagnose(AbortSignal.timeout(12_000));
        if (sync) return { running: true };
        if (!await allowed(id) || closed || attempt !== generation) throw Error('企业微信便笺当前已暂停。');
        sync = candidate;
        await candidate.start();
        if (attempt !== generation) return { running: false };
        if (!owner) { writeFileSync(ownerFile, id, { mode: 0o600 }); owner = id; }
        monitor = setInterval(() => {
          void allowed(id).then(active => { if (!active) return stop(); }).catch(() => stop());
        }, 500);
        return { running: true };
      } catch (error) {
        if (method === 'start') await stop();
        throw error;
      } finally { checking = false; }
    },
    beginClose() { closed = true; return stop(); },
    close: stop,
  });
  ctx.effect(() => dispose, 'WeCom read-only provider');
}
