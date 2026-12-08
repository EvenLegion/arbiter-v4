type OnError = (error: unknown) => void;

export interface InboundGate<E> {
  push(event: E, onError: OnError): void;
  track(work: Promise<void>, onError: OnError): void;
  open(handler: (event: E) => Promise<void>): void;
  close(): void;
  settled(timeoutMs: number): Promise<number>;
}

export function createInboundGate<E>(): InboundGate<E> {
  let state: "holding" | "open" | "closed" = "holding";
  let handler: ((event: E) => Promise<void>) | undefined;
  const held: { readonly event: E; readonly onError: OnError }[] = [];
  const inFlight = new Set<Promise<void>>();

  const track = (work: Promise<void>, onError: OnError) => {
    const done = work.catch(onError).finally(() => {
      inFlight.delete(done);
    });
    inFlight.add(done);
  };

  return {
    push(event, onError) {
      if (state === "holding") held.push({ event, onError });
      if (state === "open" && handler !== undefined) {
        track(handler(event), onError);
      }
    },
    track,
    open(next) {
      if (state !== "holding") return;
      state = "open";
      handler = next;
      for (const { event, onError } of held.splice(0)) {
        track(next(event), onError);
      }
    },
    close() {
      state = "closed";
      held.length = 0;
    },
    async settled(timeoutMs) {
      let timer: NodeJS.Timeout | undefined;
      const limit = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref();
      });
      await Promise.race([Promise.all(inFlight), limit]);
      clearTimeout(timer);
      return inFlight.size;
    },
  };
}
