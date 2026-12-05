import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { field } from './callback';

export type Message = {
  id: string; room: string; sender: string; time: number; text: string;
  source: 'callback' | 'archive' | 'demo';
  category: 'mention' | 'request' | 'context';
  issue?: string;
};
export type Group = { id: string; name: string; kind: 'app' | 'customer' };
type Snapshot = { messages: Record<string, Message>; cursors: Record<string, string>; groups: Group[] };

export function fromCallback(xml: string): Message | undefined {
  const type = field(xml, 'MsgType'), event = field(xml, 'Event');
  const approval = event === 'sys_approval_change';
  if (type !== 'text' && !approval) return;
  const sender = field(xml, 'FromUserName'), seconds = Number(field(xml, 'CreateTime'));
  const number = approval ? field(xml, 'SpNo') : '';
  const id = field(xml, 'MsgId') || createHash('sha256').update(xml).digest('hex');
  if (!sender || !Number.isSafeInteger(seconds) || seconds <= 0 || (approval && !number)) return;
  const reminded = approval && field(xml, 'StatuChangeEvent') === '5';
  const text = approval ? (reminded ? `审批 ${number} 催办` : `审批 ${number} 状态 ${field(xml, 'SpStatus')}`) : field(xml, 'Content');
  return { id, room: approval ? '审批通知' : '发给自建应用', sender, time: seconds * 1000, text: text.slice(0, 4000),
    source: 'callback', category: reminded ? 'request' : 'context', ...(approval && { issue: 'approval:' + number }) };
}

export function messageKey(message: Message) {
  return message.source + ':' + message.id;
}

export function normalizeIssue(issue?: string): string | undefined {
  const cleaned = issue?.trim().replace(/[\u2010-\u2015\u2212]/g, '-');
  return cleaned || undefined;
}

export function issueKey(message: Message) {
  const issue = normalizeIssue(message.issue);
  return issue ? JSON.stringify([message.source, message.room, issue]) : messageKey(message);
}

export class Inbox {
  private data: Snapshot;
  constructor(private path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try { this.data = JSON.parse(readFileSync(path, 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.data = { messages: {}, cursors: {}, groups: [] };
    }
  }

  commit(messages: Message[], checkpoint?: { source: string; cursor: string }, groups = this.data.groups) {
    const next = { messages: { ...this.data.messages }, cursors: { ...this.data.cursors }, groups };
    for (const message of messages) next.messages[messageKey(message)] ??= message;
    if (checkpoint) next.cursors[checkpoint.source] = checkpoint.cursor;
    const draft = this.path + '.next';
    writeFileSync(draft, JSON.stringify(next), { mode: 0o600 });
    renameSync(draft, this.path);
    this.data = next;
  }

  cursor(source: string) { return this.data.cursors[source] ?? ''; }
  groups() { return this.data.groups; }
  messages() { return Object.values(this.data.messages).sort((a, b) => b.time - a.time); }
  followUps(message: Message) { return this.messages().filter(item => issueKey(item) === issueKey(message)); }
}
