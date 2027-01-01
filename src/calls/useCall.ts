import { useEffect, useReducer } from 'react';
import type { Call } from './Call';

/** Draws the component again with every change of a call. Returns the call. */
export function useCall<T extends Call | null>(call: T): T {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!call) return;
    const events = ['state', 'people', 'media', 'speaking'] as const;
    events.forEach((e) => call.on(e, draw));
    draw(); // for what changed since the first drawing
    return () => events.forEach((e) => call.off(e, draw));
  }, [call]);
  return call;
}
