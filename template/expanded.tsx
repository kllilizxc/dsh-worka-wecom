import { useEffect, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { NoteHeader, NoteSurface, QueryState, StatusBadge, useAutoSync, useMutation, useNote } from '@realiz3r/worka-react';
import type { z } from '@realiz3r/worka-runtime';
import { appendSuccessMessage, findLinkedCaseSibling, formatAppendError, needsFollowUp } from './follow-up';
import type { message, setup as setupSchema } from './model';

const category = { mention: '@提及', request: '待办请求', context: '补充上下文' };
const status = { ignored: '无需跟进', pending: '已提交，等待连线回执', linked: '已追加到待办' };
type Message = z.infer<typeof message>;
type Setup = z.infer<typeof setupSchema>;
type RowNotice = {
  busy?: 'append' | 'ignore';
  tone?: 'success' | 'error';
  message?: string;
  linked?: { itemId: string; todoNoteId: string };
  ignored?: boolean;
};

const defaultSetup: Setup = {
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

function Filter({ label, value, change, options }: { label: string; value: string; change: (value: string) => void; options: [string, string][] }) {
  return <Select value={value} onValueChange={change}>
    <SelectTrigger aria-label={label} className="min-h-10 w-full max-w-full"><SelectValue /></SelectTrigger>
    <SelectContent>{options.map(([id, title]) => <SelectItem key={id} value={id}>{title}</SelectItem>)}</SelectContent>
  </Select>;
}

function SecretField({
  id, label, mask, value, onChange, placeholder, savedPlaceholder, hint,
}: {
  id: string; label: string; mask: string | null; value: string;
  onChange: (value: string) => void; placeholder: string; savedPlaceholder: string; hint: string;
}) {
  return <div className="min-w-0 space-y-1.5">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <Label htmlFor={id}>{label}</Label>
      <span className="text-xs text-muted-foreground">{mask ? `已存本机 ${mask}` : '遮蔽输入'}</span>
    </div>
    <Input
      id={id}
      type="password"
      autoComplete="off"
      value={value}
      placeholder={mask ? savedPlaceholder : placeholder}
      onChange={event => onChange(event.target.value)}
      className="min-h-10"
    />
    <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>
  </div>;
}

const troubleshooting = [
  {
    codes: [60020],
    title: '可信 IP 未放行（60020）',
    steps: '打开企业微信后台「应用管理 → 当前自建应用 → 企业可信 IP」，填入本机访问外网接口的实际出口公网 IP（使用代理或企业网关时填出口 IP；与回调接收隧道相互独立），保存后再点「检查连接」。',
  },
  {
    codes: [40001],
    title: '凭据无效或无接口权限（40001）',
    steps: '核对「企业 ID」与当前自建应用的「应用 Secret」是否属于同一企业且未重置；若勾选了同步客户群名称，需由管理员在「客户联系 → 权限配置 → 可调用应用」中授权该应用，修正后重新点「保存本机配置」。',
  },
  {
    codes: [42001, 40014],
    title: '访问令牌失效或过期（42001 / 40014）',
    steps: '连接器遇到令牌过期（42001）或失效（40014）会自动清空缓存并重新获取重试一次；若重试后仍失败，请检查自建应用是否停用、可见范围是否被移除，或重新粘贴最新 Secret 保存。',
  },
] as const;

export default function Expanded() {
  const [room, setRoom] = useState('*'), [sender, setSender] = useState('*'), [kind, setKind] = useState('*');
  const [recipient, setRecipient] = useState(''), [draftText, setDraftText] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [setupOpen, setSetupOpen] = useState<boolean | null>(null);
  const [rowState, setRowState] = useState<Record<string, RowNotice>>({});
  const inFlightRef = useRef<Set<string>>(new Set());

  const [mode, setMode] = useState<'callback' | 'relay'>('callback');
  const [corpId, setCorpId] = useState('');
  const [corpSecret, setCorpSecret] = useState('');
  const [token, setToken] = useState('');
  const [encodingAESKey, setEncodingAESKey] = useState('');
  const [port, setPort] = useState('18780');
  const [relayUrl, setRelayUrl] = useState('');
  const [relayBearer, setRelayBearer] = useState('');
  const [relayNotify, setRelayNotify] = useState('');
  const [appChatIdsText, setAppChatIdsText] = useState('');
  const [customerGroups, setCustomerGroups] = useState(false);
  const [dirty, setDirty] = useState(false);

  const note = useNote<typeof import('./actions')>();
  const narrow = note.layout.width > 0 && note.layout.width < 560;
  const wide = note.layout.width === 0 || note.layout.width >= 720;
  const query = note.useQuery('inbox', {});
  useAutoSync(async () => {
    await note.actions.syncControl({ method: 'snapshot' });
    await query.refresh();
  }, { staleAfterMs: 60_000 });

  const serverSetup = query.data?.setup ?? defaultSetup;
  const setupSignature = JSON.stringify([
    serverSetup.configured, serverSetup.mode, serverSetup.corpId, serverSetup.port,
    serverSetup.relayUrl, serverSetup.relayNotify, serverSetup.appChatIds, serverSetup.customerGroups,
  ]);
  useEffect(() => {
    if (dirty) return;
    setMode(serverSetup.mode);
    setCorpId(serverSetup.corpId);
    setPort(String(serverSetup.port ?? 18780));
    setRelayUrl(serverSetup.relayUrl);
    setRelayNotify(serverSetup.relayNotify);
    setAppChatIdsText(serverSetup.appChatIds.join(', '));
    setCustomerGroups(serverSetup.customerGroups);
  }, [dirty, setupSignature]);

  const draft = useMutation(note.mutations.saveDraft);

  const sync = async (method: 'diagnose' | 'snapshot' | 'start' | 'pause') => {
    setBusy(true);
    setFeedback('正在处理连接操作…');
    try {
      await note.actions.syncControl({ method });
      await query.refresh();
      setFeedback(method === 'diagnose' ? '已完成连接诊断。' : method === 'snapshot' ? '已刷新本机收件。' : '已更新同步状态。');
    } catch {
      setFeedback('操作未完成，请核对上方诊断说明后重试。');
    } finally {
      setBusy(false);
    }
  };

  const submitSetup = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setFeedback('正在保存本机凭据…');
    try {
      const parsedPort = port.trim() ? Number(port.trim()) : null;
      if (mode === 'callback' && (parsedPort === null || !Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535)) {
        setFeedback('本机回调端口请填写 1024–65535 之间的整数。');
        return;
      }
      const appChatIds = appChatIdsText.split(/[\s,，]+/).map(item => item.trim()).filter(Boolean);
      const result = await note.actions.saveConfig({
        mode,
        corpId,
        ...(corpSecret.trim() ? { corpSecret: corpSecret.trim() } : {}),
        ...(token.trim() ? { token: token.trim() } : {}),
        ...(encodingAESKey.trim() ? { encodingAESKey: encodingAESKey.trim() } : {}),
        port: mode === 'callback' ? parsedPort : null,
        relayUrl,
        ...(relayBearer.trim() ? { relayBearer: relayBearer.trim() } : {}),
        relayNotify,
        appChatIds,
        customerGroups,
      });
      await query.refresh();
      if (result.ok) {
        setCorpSecret('');
        setToken('');
        setEncodingAESKey('');
        setRelayBearer('');
        setDirty(false);
      }
      setFeedback(result.message);
    } catch {
      setFeedback('未能保存配置，请检查填写内容后重试。');
    } finally {
      setBusy(false);
    }
  };

  const handle = async (op: 'append' | 'ignore', row: Message, allItems: readonly Message[]) => {
    if (inFlightRef.current.has(row.key)) return;
    inFlightRef.current.add(row.key);
    setRowState(prev => ({
      ...prev,
      [row.key]: {
        busy: op,
        message: op === 'append' ? '正在通过桌面连线同步到待办…' : '正在标记为无需跟进…',
      },
    }));
    try {
      if (op === 'ignore') {
        const ok = await note.mutations.ignore({ id: row.key });
        if (!ok) throw Error('未能标记为无需跟进');
        setRowState(prev => ({
          ...prev,
          [row.key]: { tone: 'success', ignored: true, message: '已标记为无需跟进。' },
        }));
        setFeedback('已标记为无需跟进。');
        await query.refresh();
        return;
      }

      const sibling = findLinkedCaseSibling(row, allItems);
      const receipt = await note.actions.append({ id: row.key });
      if ('skipped' in receipt && receipt.skipped) {
        await query.refresh();
        const msg = '未找到可归并的原待办事项，请先追加主消息或检查待办连线后点击「重试追加」。';
        setRowState(prev => ({ ...prev, [row.key]: { tone: 'error', message: msg } }));
        setFeedback(msg);
        return;
      }

      const merged = Boolean(sibling) || allItems.some(other => other.key !== row.key && other.itemId === receipt.itemId);
      const msg = appendSuccessMessage(merged);
      setRowState(prev => ({
        ...prev,
        [row.key]: {
          tone: 'success',
          linked: { itemId: receipt.itemId, todoNoteId: receipt.noteId },
          message: msg,
        },
      }));
      setFeedback(msg);
      await query.refresh();
    } catch (error) {
      await query.refresh().catch(() => {});
      const msg = op === 'append' ? formatAppendError(error) : '未能标记为无需跟进，请重试。';
      setRowState(prev => ({
        ...prev,
        [row.key]: { tone: 'error', message: msg },
      }));
      setFeedback(msg);
    } finally {
      inFlightRef.current.delete(row.key);
    }
  };

  const openLinkedTodo = async (rowKey: string, todoNoteId: string, itemId: string) => {
    try {
      await note.navigation.open({ noteId: todoNoteId, recordId: itemId });
      setRowState(prev => {
        const current = prev[rowKey];
        if (!current || current.tone !== 'error') return prev;
        return { ...prev, [rowKey]: { ...current, tone: undefined, message: undefined } };
      });
    } catch {
      const msg = '暂时无法打开关联待办，请确认连接正常后再点「打开待办」。';
      setRowState(prev => ({
        ...prev,
        [rowKey]: { ...prev[rowKey], tone: 'error', message: msg },
      }));
      setFeedback(msg);
    }
  };

  return <NoteSurface header={<NoteHeader name="企业微信 (WeCom)" />}>
    <QueryState query={query}>{data => {
      const currentSetup = data.setup ?? defaultSetup;
      const pendingCount = data.items.filter(needsFollowUp).length;
      const names = new Map(data.groups.map(group => [group.id, group.name]));
      const rooms = [...new Set([...data.groups.map(group => group.id), ...data.items.map(row => row.room)])];
      const senders = [...new Set(data.items.map(row => row.sender))];
      const filtered = data.items.filter(row => (room === '*' || row.room === room) &&
        (sender === '*' || row.sender === sender) && (kind === '*' || row.category === kind));
      const activeCode = data.diagnostic?.code ?? null;

      return <div className="mx-auto w-full max-w-[54rem] min-w-0 px-1 pb-8">
        <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">{pendingCount} 条待跟进</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {data.running ? '只读同步已开启' : '同步未开启 · 默认只读收件'} · 自动分流{data.auto?.enabled ? '已开启' : '已关闭'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" className="min-h-10" disabled={busy} onClick={() => void sync('snapshot')}>刷新收件</Button>
          </div>
        </div>

        <details
          open={setupOpen ?? !currentSetup.configured}
          onToggle={event => setSetupOpen(event.currentTarget.open)}
          className="mb-5 rounded-lg bg-muted/35 px-3.5 py-3 text-sm"
        >
          <summary className="flex min-h-10 cursor-pointer list-none flex-wrap items-center justify-between gap-2 py-1.5 font-medium">
            <span>首用接入配置与连接诊断</span>
            {!currentSetup.configured
              ? <StatusBadge tone="warning">待配置凭据</StatusBadge>
              : data.diagnostic?.ready
                ? <StatusBadge tone="success" dot>连接就绪</StatusBadge>
                : activeCode
                  ? <StatusBadge tone="destructive">异常 {activeCode}</StatusBadge>
                  : <StatusBadge>本机 0600 已保存</StatusBadge>}
          </summary>

          <div className="mt-2.5 space-y-3.5 border-t border-border/70 pt-3">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-1">
                <Label>接收方式</Label>
                <span className="text-xs text-muted-foreground">默认只读收件 · 不自动向群聊外发</span>
              </div>
              <div
                role="radiogroup"
                aria-label="接收方式"
                className={narrow ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-2 gap-2.5'}
              >
                <Button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'callback'}
                  variant="outline"
                  onClick={() => { setMode('callback'); setDirty(true); }}
                  className={`h-auto min-h-11 w-full flex-col items-start justify-start gap-0.5 whitespace-normal px-3.5 py-2.5 text-left font-normal ${mode === 'callback' ? 'border-ring bg-background text-foreground ring-1 ring-ring/35' : 'border-transparent bg-muted/50 text-foreground hover:bg-background/70'}`}
                >
                  <span className="block text-sm font-medium">
                    {mode === 'callback' ? '● ' : '○ '}自建应用回调（审批与直发消息）
                  </span>
                  <span className="block text-xs leading-relaxed text-muted-foreground">
                    接收直发应用消息与已订阅审批事件；经 HTTPS 隧道转发至本机 /wecom/callback（不含普通群聊正文）
                  </span>
                </Button>
                <Button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'relay'}
                  variant="outline"
                  onClick={() => { setMode('relay'); setDirty(true); }}
                  className={`h-auto min-h-11 w-full flex-col items-start justify-start gap-0.5 whitespace-normal px-3.5 py-2.5 text-left font-normal ${mode === 'relay' ? 'border-ring bg-background text-foreground ring-1 ring-ring/35' : 'border-transparent bg-muted/50 text-foreground hover:bg-background/70'}`}
                >
                  <span className="block text-sm font-medium">
                    {mode === 'relay' ? '● ' : '○ '}企业授权中继（群聊摘要与事件）
                  </span>
                  <span className="block text-xs leading-relaxed text-muted-foreground">
                    从企业内部获授权服务只读拉取会话存档摘要（含群 @提及、客户报障与补充）；存档密钥留在服务端
                  </span>
                </Button>
              </div>
            </div>

            <form className="space-y-2.5" onSubmit={event => void submitSetup(event)}>
              <p className="text-xs leading-relaxed text-muted-foreground">
                敏感凭据全程遮蔽显示；点击保存后自动以 0600 权限写入本机独立凭据文件，不进入便笺数据或导出包。
              </p>
              {currentSetup.permissionIssue && (
                <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {currentSetup.permissionIssue}
                </p>
              )}

              <div className={narrow ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-2 gap-3'}>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="wecom-corpid">企业 ID</Label>
                  <Input
                    id="wecom-corpid"
                    value={corpId}
                    placeholder="如 ww1234567890abcdef"
                    onChange={event => { setCorpId(event.target.value); setDirty(true); }}
                    className="min-h-10"
                  />
                  <p className="text-xs leading-relaxed text-muted-foreground">企业微信管理后台「我的企业 → 企业信息」最底部查看</p>
                </div>

                <SecretField
                  id="wecom-secret"
                  label="自建应用 Secret"
                  mask={currentSetup.corpSecretMask}
                  value={corpSecret}
                  onChange={value => { setCorpSecret(value); setDirty(true); }}
                  placeholder="粘贴自建应用详情页的 Secret"
                  savedPlaceholder="已遮蔽保存，留空保留原 Secret"
                  hint="管理后台「应用管理 → 自建应用」详情页获取"
                />

                {mode === 'callback' ? <>
                  <SecretField
                    id="wecom-token"
                    label="回调校验 Token"
                    mask={currentSetup.tokenMask}
                    value={token}
                    onChange={value => { setToken(value); setDirty(true); }}
                    placeholder="自建应用「接收消息」页设置的 Token"
                    savedPlaceholder="已遮蔽保存，留空保留原 Token"
                    hint="用于验证企业微信入站回调签名"
                  />
                  <SecretField
                    id="wecom-aes"
                    label="消息加密密钥（43 位）"
                    mask={currentSetup.encodingAESKeyMask}
                    value={encodingAESKey}
                    onChange={value => { setEncodingAESKey(value); setDirty(true); }}
                    placeholder="「接收消息」页的 43 位 EncodingAESKey"
                    savedPlaceholder="已遮蔽保存，留空保留原加密密钥"
                    hint="用于解密回调内容并核对企业 ID"
                  />
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="wecom-port">本机回调端口</Label>
                    <Input
                      id="wecom-port"
                      type="number"
                      min={1024}
                      max={65535}
                      value={port}
                      placeholder="18780"
                      onChange={event => { setPort(event.target.value); setDirty(true); }}
                      className="min-h-10"
                    />
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      仅监听本机 127.0.0.1:{port || '18780'}/wecom/callback，供 HTTPS 隧道转发
                    </p>
                  </div>
                </> : <>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="wecom-relay-url">授权中继地址</Label>
                    <Input
                      id="wecom-relay-url"
                      type="url"
                      value={relayUrl}
                      placeholder="https://relay.example.com/wecom/queue"
                      onChange={event => { setRelayUrl(event.target.value); setDirty(true); }}
                      className="min-h-10"
                    />
                    <p className="text-xs leading-relaxed text-muted-foreground">企业获授权服务的 HTTPS 只读拉取地址（本机调试可用 http://127.0.0.1）</p>
                  </div>
                  <SecretField
                    id="wecom-relay-bearer"
                    label="中继访问令牌"
                    mask={currentSetup.relayBearerMask}
                    value={relayBearer}
                    onChange={value => { setRelayBearer(value); setDirty(true); }}
                    placeholder="填写访问中继所需的口令"
                    savedPlaceholder="已遮蔽保存，留空保留原访问令牌"
                    hint="用于请求企业中继拉取授权摘要（Bearer 鉴权）"
                  />
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="wecom-relay-notify">实时唤醒地址（选填）</Label>
                    <Input
                      id="wecom-relay-notify"
                      type="url"
                      value={relayNotify}
                      placeholder="wss://relay.example.com/wecom/notify"
                      onChange={event => { setRelayNotify(event.target.value); setDirty(true); }}
                      className="min-h-10"
                    />
                    <p className="text-xs leading-relaxed text-muted-foreground">WebSocket 唤醒地址，仅通知拉取新收件、不传输消息或密钥</p>
                  </div>
                </>}
              </div>

              <details className="pt-1 text-xs text-muted-foreground">
                <summary className="min-h-10 cursor-pointer py-2.5 text-sm font-normal text-foreground">
                  可选设置：群名称资料同步{mode === 'relay' ? '与转发回调解密' : ''}
                </summary>
                <div className={narrow ? 'mt-2 grid grid-cols-1 gap-3' : 'mt-2 grid grid-cols-2 gap-3'}>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="wecom-appchats">应用自建群 ID（选填）</Label>
                    <Input
                      id="wecom-appchats"
                      value={appChatIdsText}
                      placeholder="多个群 ID 用逗号分隔"
                      onChange={event => { setAppChatIdsText(event.target.value); setDirty(true); }}
                      className="min-h-10"
                    />
                    <p className="text-xs leading-relaxed text-muted-foreground">仅同步该应用通过接口所建内部群的群名称，不含聊天正文</p>
                  </div>
                  <label className="flex min-h-10 cursor-pointer items-start gap-2.5 pt-2 text-sm text-foreground">
                    <Checkbox
                      checked={customerGroups}
                      onCheckedChange={checked => { setCustomerGroups(Boolean(checked)); setDirty(true); }}
                      className="mt-0.5"
                    />
                    <span className="leading-relaxed">
                      同步客户群名称
                      <span className="block text-xs text-muted-foreground">需管理员在「客户联系 → 可调用应用」授权该自建应用，仅读群资料</span>
                    </span>
                  </label>
                  {mode === 'relay' && <>
                    <SecretField
                      id="wecom-relay-token"
                      label="回调校验 Token（选填）"
                      mask={currentSetup.tokenMask}
                      value={token}
                      onChange={value => { setToken(value); setDirty(true); }}
                      placeholder="中继转发原始加密回调时填写"
                      savedPlaceholder="已遮蔽保存，留空保留原 Token"
                      hint="仅当中继同时转发未解密的企微回调时需要"
                    />
                    <SecretField
                      id="wecom-relay-aes"
                      label="消息加密密钥（选填，43 位）"
                      mask={currentSetup.encodingAESKeyMask}
                      value={encodingAESKey}
                      onChange={value => { setEncodingAESKey(value); setDirty(true); }}
                      placeholder="中继转发原始加密回调时填写"
                      savedPlaceholder="已遮蔽保存，留空保留原加密密钥"
                      hint="与回调校验 Token 成对使用"
                    />
                  </>}
                </div>
              </details>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button type="submit" className="min-h-10" disabled={busy}>保存本机配置</Button>
                <Button type="button" variant="outline" className="min-h-10" disabled={busy} onClick={() => void sync('diagnose')}>检查连接</Button>
                <Button type="button" variant="outline" className="min-h-10" disabled={busy} onClick={() => void sync(data.running ? 'pause' : 'start')}>
                  {data.running ? '暂停同步' : '开启同步'}
                </Button>
              </div>
            </form>

            {data.diagnostic && (
              <div role="status" className="rounded-md bg-background/80 px-3 py-2.5 text-sm leading-relaxed">
                <span className="font-medium">{data.diagnostic.ready ? '诊断通过：' : '当前诊断：'}</span>
                {data.diagnostic.message}
              </div>
            )}

            <div className="space-y-2 border-t border-border/70 pt-3">
              <h2 className="text-sm font-medium">常见连接问题处理说明</h2>
              <div className={wide ? 'grid grid-cols-3 gap-3' : 'divide-y divide-border/60'}>
                {troubleshooting.map(item => {
                  const matched = activeCode !== null && (item.codes as readonly number[]).includes(activeCode);
                  return <div key={item.title} className={matched ? 'rounded-md bg-accent/70 px-2.5 py-2' : wide ? 'py-1' : 'py-2'}>
                    <p className="text-sm font-medium text-foreground">{item.title}</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{item.steps}</p>
                  </div>;
                })}
              </div>
            </div>
          </div>
        </details>

        <div className={narrow ? 'mb-3 grid grid-cols-1 gap-2' : 'mb-3 grid grid-cols-3 gap-2'}>
          <Filter label="项目群或客户群" value={room} change={setRoom} options={[['*', '全部会话'], ...rooms.map(id => [id, names.get(id) ?? id] as [string, string])]} />
          <Filter label="重点联系人" value={sender} change={setSender} options={[['*', '全部联系人'], ...senders.map(id => [id, id] as [string, string])]} />
          <Filter label="消息类型" value={kind} change={setKind} options={[['*', '全部类型'], ...Object.entries(category)]} />
        </div>

        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground">当前筛选共 {filtered.length} 条收件</span>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">自动分流{data.auto?.enabled ? '已开启' : '已关闭'}</span>
            <Button variant="outline" className="min-h-10" onClick={async () => {
              try {
                await note.actions.setAuto({ enabled: !data.auto?.enabled });
                await query.refresh();
                setFeedback(data.auto?.enabled ? '已关闭自动分流，恢复手动确认。' : '已开启自动分流。');
              } catch { setFeedback('无法切换自动分流，请检查企业微信到待办的连线。'); }
            }}>{data.auto?.enabled ? '关闭自动分流' : '开启自动分流'}</Button>
          </div>
        </div>

        <p role="status" className="min-h-5 text-sm text-muted-foreground">{feedback}</p>

        {filtered.length === 0 && <p className="py-6 text-sm text-muted-foreground">当前筛选条件下没有匹配收件，可切换上方会话、联系人或类型查看。</p>}

        <ul className="divide-y divide-border">
          {filtered.map(row => {
            const local = rowState[row.key];
            const effectiveHandling = local?.linked ? 'linked' : local?.ignored ? 'ignored' : row.handling;
            const effectiveItemId = local?.linked?.itemId ?? row.itemId;
            const effectiveTodoNoteId = local?.linked?.todoNoteId ?? row.todoNoteId;
            const isLinked = effectiveHandling === 'linked' && Boolean(effectiveItemId && effectiveTodoNoteId);
            const isBusy = Boolean(local?.busy);
            const errorMessage = local?.tone === 'error'
              ? local.message
              : (!isLinked && effectiveHandling !== 'ignored' ? row.lastError : undefined);
            const successMessage = local?.tone === 'success' ? local.message : undefined;
            const showRetryLabel = Boolean(errorMessage) || effectiveHandling === 'pending';

            return <li key={row.key} className="min-w-0 py-3.5">
              <p className="break-words text-sm text-muted-foreground">
                {row.demo ? '演示 · ' : ''}{names.get(row.room) ?? row.room} · {row.sender} · {category[row.category]}
                {row.issue ? ` · 事项 ${row.issue}` : ''}
              </p>
              <p className="my-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed">{row.text}</p>
              <details className="text-sm text-muted-foreground">
                <summary className="min-h-10 cursor-pointer py-2">来源证据</summary>
                <p className="break-all pb-1 text-xs">{row.source} · {row.sourceId} · {new Date(row.time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</p>
              </details>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {isLinked ? (
                  <StatusBadge tone="success" dot>{status.linked}</StatusBadge>
                ) : effectiveHandling && (
                  <span className="text-sm text-muted-foreground">{status[effectiveHandling]}</span>
                )}
                {!isLinked && effectiveHandling !== 'ignored' && <>
                  <Button
                    variant="outline"
                    className="min-h-10"
                    disabled={isBusy}
                    onClick={() => void handle('append', row, data.items)}
                  >
                    {local?.busy === 'append' ? '追加中…' : showRetryLabel ? '重试追加' : '追加到待办'}
                  </Button>
                  <Button
                    variant="ghost"
                    className="min-h-10"
                    disabled={isBusy}
                    onClick={() => void handle('ignore', row, data.items)}
                  >
                    {local?.busy === 'ignore' ? '处理中…' : '无需跟进'}
                  </Button>
                </>}
                {isLinked && effectiveItemId && effectiveTodoNoteId && (
                  <Button
                    variant="outline"
                    className="min-h-10"
                    onClick={() => void openLinkedTodo(row.key, effectiveTodoNoteId, effectiveItemId)}
                  >
                    打开待办
                  </Button>
                )}
              </div>
              {isBusy && local?.message && (
                <p role="status" className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{local.message}</p>
              )}
              {!isBusy && successMessage && (
                <p role="status" className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{successMessage}</p>
              )}
              {!isBusy && errorMessage && (
                <p role="alert" className="mt-2 rounded-md bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive">
                  {errorMessage}
                </p>
              )}
            </li>;
          })}
        </ul>

        <details className="mt-5 border-t border-border pt-2">
          <summary className="min-h-10 cursor-pointer py-2.5 text-sm font-medium">桌面资料</summary>
          <div className="flex flex-wrap gap-2 pb-2">{(['knowledge', 'feature'] as const).map(item =>
            <Button key={item} variant="ghost" className="min-h-10" onClick={async () => {
              try {
                const result = await note.actions.related({ kind: item });
                setFeedback(result.titles?.join('、') ?? [result.title, result.next].filter(Boolean).join(' · '));
              } catch { setFeedback('连线读取失败，请重试。'); }
            }}>{item === 'knowledge' ? '查看知识库目录' : '查看功能进展'}</Button>)}</div>
        </details>

        <details className="mt-2 border-t border-border pt-2">
          <summary className="min-h-10 cursor-pointer py-2.5 text-sm font-medium">准备回复草稿（仅本地保存，不自动外发）</summary>
          <form className="space-y-2.5 pb-2" onSubmit={async event => {
            event.preventDefault();
            if (await draft.mutate({ recipient, text: draftText })) {
              setDraftText('');
              setFeedback('草稿已保存在本地，等待你审阅后手动发送。');
            } else setFeedback('草稿未保存，请重试。');
          }}>
            <Input aria-label="收件人或群名称" placeholder="收件人或群名称" value={recipient} maxLength={200} onChange={event => setRecipient(event.target.value)} className="min-h-10" />
            <Textarea aria-label="草稿正文" placeholder="输入待审阅的回复草稿（不会自动发送到企业微信）" value={draftText} maxLength={4000} onChange={event => setDraftText(event.target.value)} />
            <Button type="submit" variant="outline" className="min-h-10" disabled={!recipient.trim() || !draftText.trim() || draft.status === 'pending'}>
              保存草稿
            </Button>
          </form>
        </details>
      </div>;
    }}</QueryState>
  </NoteSurface>;
}
