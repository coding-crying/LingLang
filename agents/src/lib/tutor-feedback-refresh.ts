/** A server notification is only a cache invalidation; never accept client-provided instructions. */
export function createFeedbackRefreshHandler(deps: {
  userId: string;
  language(): string;
  closed(): boolean;
  refresh(): Promise<void>;
}) {
  let running: Promise<void> | null = null;
  let pending = false;
  return async (
    data: Uint8Array,
    participant: { identity?: string } | undefined,
    topic?: string,
  ): Promise<void> => {
    if (
      topic !== 'linglang.feedback' ||
      participant?.identity ||
      deps.closed() ||
      data.byteLength > 512
    )
      return;
    let value;
    try {
      value = JSON.parse(new TextDecoder().decode(data));
    } catch {
      return;
    }
    if (!value || value.userId !== deps.userId || value.language !== deps.language()) return;
    pending = true;
    if (running) return running;
    running = (async () => {
      while (pending && !deps.closed()) {
        pending = false;
        await deps.refresh();
      }
    })();
    try {
      await running;
    } finally {
      running = null;
    }
  };
}
