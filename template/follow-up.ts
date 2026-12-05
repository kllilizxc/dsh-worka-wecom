export function normalizeIssue(issue?: string): string | undefined {
  const cleaned = issue?.trim().replace(/[\u2010-\u2015\u2212]/g, '-');
  return cleaned || undefined;
}

export type FollowUpRow = {
  key: string;
  source: string;
  room: string;
  category: 'mention' | 'request' | 'context';
  issue?: string;
  handling?: 'ignored' | 'pending' | 'linked';
  itemId?: string;
  todoNoteId?: string;
};

export function needsFollowUp(row: Pick<FollowUpRow, 'handling' | 'category' | 'issue'>): boolean {
  return row.handling !== 'linked' && row.handling !== 'ignored' && (row.category !== 'context' || Boolean(normalizeIssue(row.issue)));
}

export function findLinkedCaseSibling<T extends FollowUpRow>(row: FollowUpRow, items: readonly T[]): T | undefined {
  const norm = normalizeIssue(row.issue);
  if (!norm) return undefined;
  return items.find(other =>
    other.key !== row.key &&
    other.handling === 'linked' &&
    Boolean(other.itemId && other.todoNoteId) &&
    other.source === row.source &&
    other.room === row.room &&
    normalizeIssue(other.issue) === norm,
  );
}

export function appendSuccessMessage(merged: boolean): string {
  return merged
    ? '已追加到同一条待办，并保留本条补充的来源证据。'
    : '已创建待办草稿，并保留原始消息的来源证据。';
}

export function formatAppendError(error: unknown): string {
  const raw = (error instanceof Error ? error.message : String(error ?? '')).trim();
  if (!raw || /unreachable|failed to fetch|network|websocket|disconnect|timeout|timed out|界面已停止|aborted|unavailable/i.test(raw)) {
    return '当前与工作台连接暂时中断或响应超时，尚未确认写入待办；连接恢复后请点击「重试追加」。';
  }
  if (/桌面连线|目标便笺|待办连线/.test(raw)) {
    return `${raw.replace(/。$/, '')}。请检查「企业微信 → 待办」桌面连线后点击「重试追加」。`;
  }
  const clean = raw.replace(/。$/, '');
  return clean.includes('重试') ? `${clean}。` : `${clean}，请点击「重试追加」再试一次。`;
}
