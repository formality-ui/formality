// @formality-ui/react - useFieldValues Hook

import { useReducer, useRef } from "react";
import { isSameValue } from "@formality-ui/core";
import { useFormInternals, type FormInternals } from "../context/FormInternals";
import { useIsomorphicLayoutEffect } from "./useStable";

/**
 * Current values of the named fields. Re-renders only when one of them really
 * changes; the returned array keeps its identity until then.
 */
export function useFieldValues(names: string[]): unknown[] {
  return useStoreValues(names, useFormInternals());
}

/** {@link useFieldValues} for a given store. */
export function useStoreValues(
  names: string[],
  { store, keyOf }: Pick<FormInternals, "store" | "keyOf">,
): unknown[] {
  const [, render] = useReducer((n: number) => n + 1, 0);
  const latest = useRef<{ names?: string[]; values: unknown[] }>({
    values: [],
  });

  const read = () => {
    const values = names.map((name) => store.read(keyOf(name)));
    const { current } = latest;
    if (current.names === names && isSameValue(current.values, values)) {
      return false;
    }
    latest.current = {
      names,
      values: isSameValue(current.values, values) ? current.values : values,
    };
    return true;
  };
  if (latest.current.names !== names) read();

  useIsomorphicLayoutEffect(() => {
    if (names.length === 0) return;
    const check = () => {
      if (read()) render();
    };
    const unsubscribe = store.subscribe(check);
    check(); // something may have changed between render and now
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `read` only uses these
  }, [names, store, keyOf]);

  return latest.current.values;
}
