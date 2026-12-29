// Smoothness helpers (29 Dec 2026): Prince — group drag and the agent
// inside the chat were not smooth. Pure logic only, so it is unit-tested
// without a browser; the components wire it to timers / rAF / the DOM.
//
// 1. Streaming: a provider can send many chunks a second and every chunk
//    used to setState the whole dashboard. Coalesce to one update per
//    ~50ms (first chunk shows at once, the rest collapse into one).
// 2. Drag auto-scroll: one frame-based step, faster the deeper into the
//    edge zone the pointer is (was a fixed jump per pointermove event).
// 3. Optimistic group: the group appears the moment it is dropped, then
//    the temporary chat is swapped for the real Firestore one.

export type CoalescedEmitter<T> = {
  /** Offer a new value. Emits now if the window has passed, else keeps only the latest. */
  push: (value: T) => void;
  /** Emit the pending value right away (stream finished: show the final text). */
  flush: () => void;
  /** Drop any pending value without emitting (placeholder is being removed/replaced). */
  cancel: () => void;
};

export function createCoalescedEmitter<T>(
  emit: (value: T) => void,
  opts: {
    minMs?: number;
    now?: () => number;
    schedule?: (delayMs: number, cb: () => void) => unknown;
    unschedule?: (handle: unknown) => void;
  } = {},
): CoalescedEmitter<T> {
  const minMs = opts.minMs ?? 50;
  const now = opts.now ?? (() => Date.now());
  const schedule = opts.schedule ?? ((delayMs: number, cb: () => void) => setTimeout(cb, delayMs));
  const unschedule = opts.unschedule ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let lastEmitAt = Number.NEGATIVE_INFINITY;
  let pending: { value: T } | null = null;
  let timer: unknown = null;

  const clearTimer = () => {
    if (timer !== null) { unschedule(timer); timer = null; }
  };
  const emitNow = (value: T) => {
    lastEmitAt = now();
    pending = null;
    emit(value);
  };

  return {
    push(value: T) {
      const wait = minMs - (now() - lastEmitAt);
      if (wait <= 0) {
        clearTimer();
        emitNow(value);
        return;
      }
      pending = { value }; // only the newest text matters
      if (timer === null) {
        timer = schedule(wait, () => {
          timer = null;
          if (pending) emitNow(pending.value);
        });
      }
    },
    flush() {
      clearTimer();
      if (pending) emitNow(pending.value);
    },
    cancel() {
      clearTimer();
      pending = null;
    },
  };
}

/** Pixels to scroll the coworker list this frame while dragging near an edge. 0 = not in an edge zone. */
export function dragAutoScrollDelta(y: number, top: number, bottom: number, edge = 56, maxStep = 14): number {
  if (y < top + edge) {
    const depth = Math.min(1, Math.max(0, (top + edge - y) / edge));
    return -Math.max(2, Math.round(maxStep * depth));
  }
  if (y > bottom - edge) {
    const depth = Math.min(1, Math.max(0, (y - (bottom - edge)) / edge));
    return Math.max(2, Math.round(maxStep * depth));
  }
  return 0;
}

export const OPTIMISTIC_GROUP_PREFIX = "optimistic-group-";
export const isOptimisticChatId = (id: string): boolean => id.startsWith(OPTIMISTIC_GROUP_PREFIX);

/**
 * Swap the temporary optimistic chat for the real one, in place (same spot
 * in the list). If the real chat already arrived some other way, the temp
 * copy is simply removed — never two copies of the same group.
 */
export function replaceOptimisticChat<T extends { id: string }>(list: T[], tempId: string, real: T): T[] {
  if (list.some((c) => c.id === real.id)) return list.filter((c) => c.id !== tempId);
  return list.map((c) => (c.id === tempId ? real : c));
}

/** Remove the temporary optimistic chat (creation failed / over the plan limit). */
export function dropOptimisticChat<T extends { id: string }>(list: T[], tempId: string): T[] {
  return list.filter((c) => c.id !== tempId);
}
