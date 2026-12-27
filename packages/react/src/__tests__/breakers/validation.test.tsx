import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { $, has, mount, rejections, settle, submit, type } from "./kit";

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const saveButton = () =>
  document.querySelector("button:last-of-type") as HTMLButtonElement;

it("a rejecting async validator shows an error (like a throwing sync one)", async () => {
  const onSubmit = vi.fn();
  const lost = await rejections(async () => {
    mount(
      {
        a: {
          validator: async () => {
            throw new Error("server down");
          },
        },
      },
      { onSubmit, record: { a: "x" } },
    );
    await submit();
  });
  expect({
    unhandled: lost.length,
    error: has("error-a"),
    saveStuckDisabled: saveButton().disabled,
  }).toEqual({ unhandled: 0, error: true, saveStuckDisabled: false });
});

it("held: a throwing sync validator shows an error", async () => {
  mount(
    {
      a: {
        validator: () => {
          throw new Error("oops");
        },
      },
    },
    { record: { a: "x" } },
  );
  await submit();
  expect($("error-a").textContent).toBe("oops");
});

it("rules.validate is run", async () => {
  const onSubmit = vi.fn();
  mount(
    { a: { rules: { validate: () => "never ok" } } },
    { onSubmit, record: { a: "x" } },
  );
  await submit();
  expect(onSubmit).not.toHaveBeenCalled();
});

it("a form-level error on a key without a field can be recovered from", async () => {
  const onSubmit = vi.fn();
  mount(
    { from: {}, to: {} },
    {
      onSubmit,
      record: { from: "5", to: "1" },
      validate: (v: any): Record<string, string> =>
        v.from > v.to ? { dates: "End before start" } : {},
    },
  );
  await submit();
  expect(onSubmit).not.toHaveBeenCalled();
  type("to", "9");
  await submit();
  expect(onSubmit).toHaveBeenCalled();
});

it("form-level validate returning { a: undefined } means no error", async () => {
  const onSubmit = vi.fn();
  mount(
    { a: {} },
    {
      onSubmit,
      validate: (v: any) => ({ a: v.a ? undefined : "Needed" }),
      record: { a: "x" },
    },
  );
  await submit();
  expect(onSubmit).toHaveBeenCalled();
});

it("form-level validate returning nothing means no error", async () => {
  const onSubmit = vi.fn();
  const lost = await rejections(async () => {
    mount({ a: {} }, { onSubmit, validate: () => undefined });
    await submit();
  });
  expect(lost.map(String)).toEqual([]);
  expect(onSubmit).toHaveBeenCalled();
});

it("a named async validator is called once per check, with the real value", async () => {
  const check = vi.fn(async (_v: unknown) => true);
  mount({ a: { validator: "check" } }, { provider: { validators: { check } } });
  type("a", "x");
  await settle(10);
  expect(check.mock.calls.map((c) => c[0])).toEqual(["x"]);
});

it("named factory without arguments (validator: 'minLength') is reported", async () => {
  const onSubmit = vi.fn();
  const minLength = (n: number) => (v: any) =>
    v.length < n ? "Too short" : true;
  mount(
    { a: { validator: "minLength" } },
    { onSubmit, record: { a: "" }, provider: { validators: { minLength } } },
  );
  await submit();
  expect(
    onSubmit.mock.calls.length === 0 ||
      (console.warn as any).mock.calls.length > 0,
  ).toBe(true);
});

it("held: async validators finishing out of order", async () => {
  mount({
    a: {
      validator: async (v: any) => {
        await wait(v === "bad" ? 60 : 5);
        return v !== "bad";
      },
    },
  });
  type("a", "bad");
  type("a", "good");
  await settle(100);
  expect(has("error-a")).toBe(false);
});

it("held: a required field hidden by its own condition does not block submit, even after it showed an error", async () => {
  const onSubmit = vi.fn();
  mount(
    {
      s: {},
      x: {
        rules: { required: "Needed" },
        conditions: [{ when: "s", is: "h", visible: false }],
      },
    },
    { onSubmit },
  );
  await submit();
  expect($("error-x").textContent).toBe("Needed");
  type("s", "h");
  await submit();
  expect(onSubmit).toHaveBeenCalledTimes(1);
});
