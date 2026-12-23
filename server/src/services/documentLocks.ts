export const activeChats = new Map<string, number>();
export const activeTurns = new Set<string>();
export const activeDeletes = new Set<string>();
export const pendingStatusWrites = new Map<string, 'ready' | 'failed'>();
export const activeIndexing = new Set<string>();
