// @formality-ui/react - useStable Hook

import { useEffect, useLayoutEffect, useRef } from "react";
import { isSameValue } from "@formality-ui/core";

/** Keep the previous reference while the content is the same. */
export function useStable<T>(value: T): T {
  const ref = useRef(value);
  if (!isSameValue(ref.current, value)) ref.current = value;
  return ref.current;
}

/** Layout effect that stays silent during server rendering. */
export const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;
