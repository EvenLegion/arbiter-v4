export const SLOTS = 4;
export const BULK_SLOTS = 1;

export class Slots {
  private all = 0;
  private bulk = 0;

  has(bulk: boolean): boolean {
    return this.all < SLOTS && (!bulk || this.bulk < BULK_SLOTS);
  }

  take(bulk: boolean, sign: 1 | -1 = 1): void {
    this.all += sign;
    if (bulk) this.bulk += sign;
  }

  reserveFree(): { readonly free: number; readonly bulkFree: number } {
    const free = SLOTS - this.all;
    const bulkFree = Math.min(free, BULK_SLOTS - this.bulk);
    this.all += free;
    this.bulk += bulkFree;
    return { free, bulkFree };
  }

  releaseUnclaimed(
    reserved: { readonly free: number; readonly bulkFree: number },
    claimed: { readonly all: number; readonly bulk: number },
  ): void {
    this.all -= reserved.free - claimed.all;
    this.bulk -= reserved.bulkFree - claimed.bulk;
  }
}
