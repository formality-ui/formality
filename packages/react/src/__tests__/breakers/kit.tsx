// Shared helpers for the breaker tests.
//
// Each test was first written to break the library, as the behaviour one would
// expect. They all pass now and stay as regression tests.
import { Component, type ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Field, Form, FormalityProvider } from "../../index";

export const Text = ({
  name,
  value,
  onChange,
  label,
  error,
  disabled,
}: any) => (
  <label>
    <span data-testid={`label-${name}`}>{label}</span>
    <input
      data-testid={name}
      data-kind="text"
      disabled={disabled}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value)}
    />
    {error && <em data-testid={`error-${name}`}>{error}</em>}
  </label>
);
export const Check = ({ name, value, onChange }: any) => (
  <input
    type="checkbox"
    data-testid={name}
    checked={!!value}
    onChange={(e) => onChange(e.target.checked)}
  />
);
/** Stores whatever object the test hands over via the `pick` prop. */
export const Pick = ({ name, onChange, pick, value }: any) => (
  <button
    type="button"
    data-testid={name}
    data-value={JSON.stringify(value)}
    onClick={() => onChange(pick)}
  />
);
export const inputs: any = {
  textField: { component: Text, defaultValue: "" },
  switch: { component: Check, defaultValue: false },
  picker: { component: Pick, defaultValue: null },
};

export class Boundary extends Component<
  { children: ReactNode },
  { error?: Error }
> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    return this.state.error ? (
      <p data-testid="crash">{this.state.error.message}</p>
    ) : (
      this.props.children
    );
  }
}

export interface Opts {
  onSubmit?: (v: any) => any;
  provider?: any;
  body?: ReactNode;
  [formProp: string]: any;
}
export function App({ config, onSubmit, provider, body, ...form }: any) {
  return (
    <Boundary>
      <FormalityProvider inputs={inputs} {...provider}>
        <Form config={config} onSubmit={onSubmit} {...form}>
          {({ handleSubmit, formState, resolvedTitle }: any) => (
            <form
              data-testid="form"
              onSubmit={handleSubmit(onSubmit ?? (() => {}))}
            >
              <h1>{resolvedTitle}</h1>
              {body ??
                Object.keys(config).map((n) => <Field key={n} name={n} />)}
              <button disabled={formState.isSubmitting}>Save</button>
            </form>
          )}
        </Form>
      </FormalityProvider>
    </Boundary>
  );
}
export function mount(config: any, opts: Opts = {}) {
  const view = render(<App config={config} {...opts} />);
  return {
    ...view,
    update: (c: any, o: Opts = opts) =>
      view.rerender(<App config={c} {...o} />),
  };
}
export const $ = (name: string) => screen.getByTestId(name) as HTMLInputElement;
export const has = (name: string) => screen.queryByTestId(name) !== null;
export const type = (name: string, value: string) =>
  fireEvent.change($(name), { target: { value } });
export const settle = (ms = 0) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
export async function submit() {
  fireEvent.submit($("form"));
  await settle(10);
}
/** Collects unhandled rejections instead of letting vitest fail the run. */
export async function rejections(run: () => Promise<void>) {
  const old = process.listeners("unhandledRejection");
  const seen: unknown[] = [];
  const on = (e: unknown) => void seen.push(e);
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", on);
  try {
    await run();
    await settle(20);
  } finally {
    process.off("unhandledRejection", on);
    old.forEach((l) => process.on("unhandledRejection", l as any));
  }
  return seen;
}
