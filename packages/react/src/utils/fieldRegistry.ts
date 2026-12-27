// @formality-ui/react - Field registry
// Knows which fields are on the page, without re-rendering anyone who does not
// ask for it.

export interface FieldRegistry {
  /** Render-time notice that a `<Field>` is about to mount. */
  announce: (name: string, isDeclared: boolean) => void;
  register: (name: string) => void;
  unregister: (name: string) => void;
  /** Tell subscribers that something here changed. */
  notify: () => void;
  /** The first commit is done; from here on only registrations count. */
  settle: () => void;
  isDeclared: (name: string) => boolean;
  /** Drawn at least once, by a `<Field>` or by `<UnusedFields>`. */
  isDrawn: (name: string) => boolean;
  subscribe: (listener: () => void) => () => void;
  /** What disables a field from outside its config: the prop and the group. */
  setOuterDisabled: (name: string, state: OuterDisabled) => void;
  getOuterDisabled: (name: string) => OuterDisabled | undefined;
}

export interface OuterDisabled {
  prop?: boolean;
  group?: boolean;
}

export function createFieldRegistry(): FieldRegistry {
  const registered = new Map<string, number>();
  const announced = new Set<string>();
  const drawn = new Set<string>();
  const listeners = new Set<() => void>();
  const outerDisabled = new Map<string, OuterDisabled>();
  let settled = false;
  const notify = () => {
    if (settled) [...listeners].forEach((listener) => listener());
  };

  return {
    notify,
    announce(name, isDeclared) {
      drawn.add(name);
      if (isDeclared && !settled) announced.add(name);
    },
    register(name) {
      registered.set(name, (registered.get(name) ?? 0) + 1);
      notify();
    },
    unregister(name) {
      const count = (registered.get(name) ?? 0) - 1;
      if (count > 0) registered.set(name, count);
      else registered.delete(name);
      notify();
    },
    settle() {
      settled = true;
      announced.clear();
      notify();
    },
    isDeclared: (name) => registered.has(name) || announced.has(name),
    isDrawn: (name) => drawn.has(name),
    setOuterDisabled: (name, state) => void outerDisabled.set(name, state),
    getOuterDisabled: (name) => outerDisabled.get(name),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
