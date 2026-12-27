// The page around the form: server rendering, many fields, stored components.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { JSDOM } from "jsdom";
import { render } from "@testing-library/react";
import { Field, UnusedFields } from "../../index";
import { $, App, mount, settle, type } from "./kit";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => void vi.restoreAllMocks());

it("server HTML contains each field once with <UnusedFields/>", () => {
  const html = renderToString(
    <App
      config={{ a: {}, b: {} }}
      body={
        <>
          <Field name="a" />
          <UnusedFields />
        </>
      }
    />,
  );
  expect(html.match(/data-testid="a"/g)).toHaveLength(1);
});

it("a stored formConfig cannot run a script", () => {
  const stored = JSON.parse(`{"inputs":{"x":{"component":"div","props":{
    "dangerouslySetInnerHTML":{"__html":"<script>window.pwned = 1</script>"}}}}}`);
  const html = renderToString(
    <App config={{ a: { type: "x" } }} formConfig={stored} />,
  );
  const page = new JSDOM(html, { runScripts: "dangerously" });
  expect((page.window as any).pwned).toBeUndefined();
});

function time(n: number, conditions: (i: number) => any[]) {
  const config: any = {};
  for (let i = 0; i < n; i++) config[`f${i}`] = { conditions: conditions(i) };
  let t = performance.now();
  const { unmount } = mount(config);
  const mountMs = performance.now() - t;
  t = performance.now();
  type("f0", "x");
  const keyMs = performance.now() - t;
  unmount();
  return { mountMs: Math.round(mountMs), keyMs: Math.round(keyMs) };
}
const rule = (i: number) =>
  i ? [{ when: "f0", is: "hide", visible: false }] : [];

it("300 fields with one rule each: a keystroke stays under 100 ms", () => {
  time(20, rule);
  const r = time(300, rule);
  console.info("300 fields with rules", r);
  expect(r.keyMs).toBeLessThan(100);
});
it("held: 300 plain fields", () => {
  const r = time(300, () => []);
  console.info("300 plain fields", r);
  expect(r.keyMs).toBeLessThan(100);
});

it("held: two forms with a different kind of the same name", () => {
  const A = ({ name }: any) => <i data-testid={name}>A</i>;
  const B = ({ name }: any) => <i data-testid={name}>B</i>;
  render(
    <StrictMode>
      <App
        config={{ one: { type: "k" } }}
        formConfig={{ inputs: { k: { component: A } } }}
      />
      <App
        config={{ two: { type: "k" } }}
        formConfig={{ inputs: { k: { component: B } } }}
      />
    </StrictMode>,
  );
  expect($("one").textContent + $("two").textContent).toBe("AB");
});
it.each(["", 5, "n"])(
  "held: kind %s (junk or null kind) is drawn as text",
  async (kind) => {
    mount(
      { a: { type: kind } },
      { formConfig: { inputs: { n: null }, junk: 1, groups: null } },
    );
    await settle();
    expect($("a").dataset.kind).toBe("text");
  },
);
it("held: switching the form-level kind while mounted keeps the typed value", async () => {
  const Other = ({ name, value }: any) => <b data-testid={name}>{value}</b>;
  const config = { a: { type: "textField" } };
  const { update } = mount(config);
  type("a", "kept");
  update(config, {
    formConfig: { inputs: { textField: { component: Other } } },
  });
  await settle();
  expect($("a").textContent).toBe("kept");
});
it.each(["constructor", "toString"])(
  "unknown kind %s falls back to the text field like any other",
  (kind) => {
    mount({ a: { type: kind } });
    expect($("a").dataset.kind).toBe("text");
  },
);
