type Session = { user: string };

const shared = globalThis as typeof globalThis & { sessions?: Map<string, Session> };

export const sessions: Map<string, Session> = (shared.sessions ??= new Map());
