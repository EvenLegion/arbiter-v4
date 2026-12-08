export const AWARDS_PER_PAGE = 5;

export interface Reader {
  readonly userId: string;
  readonly staff: boolean;
}

export function mayReadHistory(reader: Reader, targetUserId: string): boolean {
  return reader.staff || reader.userId === targetUserId;
}

export interface PageRequest {
  readonly targetUserId: string;
  readonly page: number;
}

const DISCORD_ID = /^\d{17,20}$/;

export function pageRequest(args: readonly string[]): PageRequest | null {
  const [targetUserId = "", rawPage = ""] = args;
  const page = Number(rawPage);
  if (!DISCORD_ID.test(targetUserId) || !Number.isInteger(page)) return null;
  return { targetUserId, page };
}

export function pageCount(awards: number): number {
  return Math.max(1, Math.ceil(awards / AWARDS_PER_PAGE));
}

export function historyPage(requested: number, pages: number): number {
  if (!Number.isInteger(requested)) return 1;
  return Math.min(Math.max(1, requested), pages);
}
