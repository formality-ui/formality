// @formality-ui/react - Value store
// One subscription to React Hook Form, shared by every field of a form.

import { get, type UseFormReturn } from "react-hook-form";

export interface ValueStore {
  /** Current value of a field, by React Hook Form key. */
  read: (key: string) => unknown;
  /** Called after any value changed. */
  subscribe: (listener: () => void) => () => void;
}

export function createValueStore(methods: UseFormReturn<any>): ValueStore {
  const listeners = new Set<() => void>();
  let values: Record<string, unknown> | undefined;
  let subscription: { unsubscribe: () => void } | undefined;

  return {
    read: (key) => get(values ?? methods.getValues(), key),
    subscribe(listener) {
      listeners.add(listener);
      subscription ??= methods.watch((current, info) => {
        // Until the form has mounted, only the payload holds the new values.
        values = (info as { values?: typeof values }).values ?? current;
        [...listeners].forEach((notify) => notify());
      });
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          subscription?.unsubscribe();
          subscription = undefined;
          values = undefined;
        }
      };
    },
  };
}
