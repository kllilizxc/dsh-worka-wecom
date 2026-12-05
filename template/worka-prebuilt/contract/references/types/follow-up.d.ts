export declare function normalizeIssue(issue?: string): string | undefined;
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
export declare function needsFollowUp(row: Pick<FollowUpRow, 'handling' | 'category' | 'issue'>): boolean;
export declare function findLinkedCaseSibling<T extends FollowUpRow>(row: FollowUpRow, items: readonly T[]): T | undefined;
export declare function appendSuccessMessage(merged: boolean): string;
export declare function formatAppendError(error: unknown): string;
