import { NoteHeader, NoteSurface, QueryState, useNote } from '@realiz3r/worka-react';
import { needsFollowUp } from './follow-up';

export default function Compact() {
  const { useQuery } = useNote<typeof import('./actions')>();
  return <NoteSurface header={<NoteHeader name="企业微信 (WeCom)" />}>
    <QueryState query={useQuery('inbox', {})}>{data => {
      const pending = data.items.filter(needsFollowUp);
      return <div className="space-y-1">
        <p className="text-2xl font-semibold">{pending.length} 条待跟进</p>
        <p className="line-clamp-2 break-words text-sm text-muted-foreground">{pending[0]?.text ?? '展开查看收件或检查接入'}</p>
      </div>;
    }}</QueryState>
  </NoteSurface>;
}
