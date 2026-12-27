import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { fireEvent, render } from "@testing-library/react";
import { $, App, mount, rejections, settle, submit, type } from "./kit";

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const auto = { autoSave: true, debounce: 30 };

it("leaving the page mid-debounce still saves the edit", async () => {
  const onSubmit = vi.fn();
  const { unmount } = mount({ a: {} }, { ...auto, onSubmit });
  type("a", "last words");
  unmount();
  await settle(80);
  expect(onSubmit).toHaveBeenCalled();
});

it("a failing onSubmit is not an unhandled rejection", async () => {
  const lost = await rejections(async () => {
    mount(
      { a: {} },
      {
        ...auto,
        onSubmit: async () => {
          throw new Error("500");
        },
      },
    );
    type("a", "x");
    await settle(80);
  });
  expect(lost.map(String)).toEqual([]);
});

it("a slow validator's field is not saved invalid because another field changed", async () => {
  const onSubmit = vi.fn();
  mount(
    {
      a: {
        validator: async (v: any) => {
          await wait(120);
          return v !== "bad";
        },
      },
      b: {},
    },
    { ...auto, onSubmit },
  );
  type("a", "bad");
  await settle(60); // save of `a` started and is waiting for the validator
  type("b", "ok");
  await settle(400);
  expect(onSubmit.mock.calls.map((c) => c[0].a)).not.toContain("bad");
});

it("an edit made while a watched field validates is still saved", async () => {
  const onSubmit = vi.fn();
  mount(
    {
      a: {
        validator: async () => {
          await wait(150);
          return true;
        },
      },
      b: {},
      dep: { conditions: [{ when: "a", is: "zzz", disabled: true }] },
    },
    { ...auto, onSubmit },
  );
  type("a", "one");
  await settle(60);
  type("b", "two");
  await settle(600);
  expect(onSubmit).toHaveBeenCalled();
});

it("saves do not overlap: the last one to finish holds the newest value", async () => {
  let stored = "";
  let n = 0;
  mount(
    { a: {} },
    {
      ...auto,
      onSubmit: async (v: any) => {
        await wait(n++ === 0 ? 150 : 5);
        stored = v.a;
      },
    },
  );
  type("a", "one");
  await settle(60);
  type("a", "two");
  await settle(300);
  expect(stored).toBe("two");
});

it("pressing Save cancels the pending auto-save", async () => {
  const onSubmit = vi.fn();
  mount({ a: {} }, { ...auto, onSubmit });
  type("a", "x");
  await submit();
  await settle(80);
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it("double click on Save submits once", async () => {
  const onSubmit = vi.fn(() => wait(30));
  mount({ a: {} }, { onSubmit });
  fireEvent.submit($("form"));
  fireEvent.submit($("form"));
  await settle(80);
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it("the server's answer to a save does not eat newer typing", async () => {
  const config = { a: {} };
  const onSubmit = vi.fn();
  const base = { ...auto, onSubmit };
  const { update } = mount(config, { ...base, record: { a: "", rev: 1 } });
  type("a", "hello");
  await settle(60);
  type("a", "hello world");
  update(config, { ...base, record: { a: "hello", rev: 2 } });
  await settle(80);
  expect($("a").value).toBe("hello world");
  expect(onSubmit.mock.calls.at(-1)![0].a).toBe("hello world");
});

it("held: immediate auto-save includes the derived total", async () => {
  // Real browser timing: no act() around the click.
  const env = globalThis as any;
  const old = env.IS_REACT_ACT_ENVIRONMENT;
  const onSubmit = vi.fn();
  mount(
    {
      on: { type: "switch", debounce: false },
      fee: { conditions: [{ when: "on", truthy: true, set: "10" }] },
    },
    { ...auto, onSubmit },
  );
  env.IS_REACT_ACT_ENVIRONMENT = false;
  $("on").click();
  await wait(100);
  env.IS_REACT_ACT_ENVIRONMENT = old;
  expect(onSubmit.mock.calls.at(-1)![0]).toEqual({ on: true, fee: "10" });
});

it("held: typing fast saves once, with the last value; StrictMode too", async () => {
  const onSubmit = vi.fn();
  render(
    <StrictMode>
      <App config={{ a: {} }} {...auto} onSubmit={onSubmit} />
    </StrictMode>,
  );
  for (const v of ["a", "ab", "abc"]) type("a", v);
  await settle(100);
  expect(onSubmit.mock.calls).toEqual([[{ a: "abc" }]]);
});
