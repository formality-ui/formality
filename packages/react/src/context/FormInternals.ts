// @formality-ui/react - Form internals (not exported from the package)

import { createContext, useContext, useMemo } from "react";
import { useFormContext } from "./FormContext";
import { createKeyOf, type KeyOf } from "../utils/fieldKeys";
import { createValueStore, type ValueStore } from "../utils/valueStore";
import {
  createFieldRegistry,
  type FieldRegistry,
} from "../utils/fieldRegistry";

export interface FormInternals {
  keyOf: KeyOf;
  store: ValueStore;
  registry: FieldRegistry;
  /** Counts user edits and record changes; see the loop guard in useField. */
  epoch: { current: number };
  /** Called after new record values were applied, with the edits kept. */
  onReset: (listener: (kept: ReadonlySet<string>) => void) => () => void;
}

export const FormInternalsContext = createContext<FormInternals | null>(null);

/** Internals of the nearest Form, or stand-ins under a bare FormContext. */
export function useFormInternals(): FormInternals {
  const internals = useContext(FormInternalsContext);
  const { methods, config } = useFormContext();
  return useMemo(
    () =>
      internals ?? {
        keyOf: createKeyOf(config ?? {}),
        store: createValueStore(methods),
        registry: createFieldRegistry(),
        epoch: { current: 0 },
        onReset: () => () => {},
      },
    [internals, methods, config],
  );
}
