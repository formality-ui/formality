// Server HTML, consumers' own calls, and random sequences of actions.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode, act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { fireEvent, render, screen } from "@testing-library/react";
import { Field, Form, FormalityProvider, UnusedFields } from "../../index";

let counts: Record<string, number> = {};
let logged: any[] = [];
beforeEach(() => {
  counts = {};
  logged = [];
  for (const k of ["error", "warn"] as const)
    vi.spyOn(console, k).mockImplementation((...a) => {
      // Only because jsdom's `window` exists while the server HTML is made.
      if (!String(a[0]).includes("useLayoutEffect does nothing")) {
        logged.push(a);
      }
    });
});
afterEach(() => void vi.restoreAllMocks());

const Text = ({ name, value, onChange, disabled, error }: any) => {
  counts[name] = (counts[name] ?? 0) + 1;
  return (
    <span>
      <input
        data-testid={name}
        disabled={disabled}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
      />
      {error}
    </span>
  );
};
const inputs: any = { textField: { component: Text, defaultValue: "" } };
const config: any = {
  price: { rules: { pattern: "^\\d*$" } },
  qty: {},
  total: {
    conditions: [
      { selectWhen: "price && qty", selectSet: "price * qty", disabled: true },
    ],
  },
  "Applicant's name": {},
  note: { conditions: [{ when: "qty", is: "0", visible: false }] },
};
const value = (n: string) => (screen.getByTestId(n) as HTMLInputElement).value;
const type = (n: string, v: string) =>
  fireEvent.change(screen.getByTestId(n), { target: { value: v } });
const settle = (ms = 10) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

describe("hydration", () => {
  it.each([
    ["fields", Object.keys(config).map((n) => <Field key={n} name={n} />)],
    ["<UnusedFields/>", <UnusedFields key="u" />],
  ])("%s: no mismatch, one render per input, usable", async (_, body) => {
    const app = (
      <FormalityProvider inputs={inputs}>
        <Form config={config} record={{ price: "5", qty: "4" }}>
          {body}
        </Form>
      </FormalityProvider>
    );
    const div = document.body.appendChild(document.createElement("div"));
    div.innerHTML = renderToString(app);
    expect(div.querySelector<any>("[data-testid=total]").value).toBe("20");
    expect(div.querySelectorAll("input")).toHaveLength(5);
    counts = {};
    let root: any;
    await act(async () => void (root = hydrateRoot(div, app)));
    await settle();
    expect(new Set(Object.values(counts))).toEqual(new Set([1]));
    expect(logged).toEqual([]);
    type("qty", "3");
    await settle();
    expect(value("total")).toBe("15");
    act(() => root.unmount());
    div.remove();
  });
});

it("the app's own reset and setValue calls keep rules in step", async () => {
  let api: any;
  render(
    <FormalityProvider inputs={inputs}>
      <Form config={config} record={{ price: "5", qty: "4" }}>
        {({ methods }: any) => {
          api = methods;
          return <UnusedFields />;
        }}
      </Form>
    </FormalityProvider>,
  );
  await settle();
  act(() => api.setValue("qty", "2"));
  await settle();
  expect(value("total")).toBe("10");
  act(() => api.reset());
  await settle();
  expect([value("qty"), value("total")]).toEqual(["4", "20"]);
  act(() => api.reset({ price: "2", qty: "2", total: "", note: "n" }));
  await settle();
  expect(value("total")).toBe("4");
});

it("random actions: what is saved is what is shown", async () => {
  let seed = Number(process.env.SEED ?? 7);
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const names = ["price", "qty", "Applicant's name", "note"];
  for (let round = 0; round < 12; round++) {
    const saved: any[] = [];
    let record: any = { id: round, price: "5", qty: "4", extra: 1 };
    const ui = () => (
      <StrictMode>
        <FormalityProvider inputs={inputs}>
          <Form
            config={config}
            record={record}
            autoSave
            debounce={3}
            onSubmit={async (v) => {
              await new Promise((r) => setTimeout(r, rnd(4)));
              saved.push(v);
            }}
          >
            {({ handleSubmit, formState }: any) => (
              <form
                data-testid="form"
                onSubmit={handleSubmit((v: any) => void saved.push(v))}
              >
                <UnusedFields />
                {String(formState.isDirty)}
              </form>
            )}
          </Form>
        </FormalityProvider>
      </StrictMode>
    );
    const { rerender, unmount } = render(ui());
    const typed: any = {};
    let reply = 0;
    const trace: any[] = [];
    for (let i = 0; i < 25; i++) {
      const action = rnd(8);
      const name = names[rnd(4)];
      if (action < 5 && screen.queryByTestId(name)) {
        typed[name] = name === "note" ? `n${i}` : String(rnd(4));
        type(name, typed[name]);
        trace.push(`${name}=${typed[name]}`);
      } else if (action === 5) {
        trace.push("submit");
        fireEvent.submit(screen.getByTestId("form"));
      } else if (action === 6 && saved.length) {
        // The reply to a save: often late, but never older than the last one.
        reply += rnd(saved.length - reply);
        record = { ...record, ...saved[reply] };
        rerender(ui());
        trace.push(["record", record]);
      } else {
        trace.push("wait");
        await settle(rnd(8));
      }
    }
    await settle(60);
    const shown = Object.fromEntries(
      [...names.slice(0, 3), "total"].map((n) => [n, value(n)]),
    );
    const story = JSON.stringify({ round, trace, shown, saved });
    for (const n of names.slice(0, 3)) {
      if (n in typed) expect(value(n), `${n} ${story}`).toBe(typed[n]);
    }
    const [p, q] = [value("price"), value("qty")];
    if (p && q) expect(value("total"), story).toBe(String(+p * +q));
    if (Object.keys(typed).length) {
      const last = saved.at(-1);
      for (const n of names.slice(0, 3))
        expect(last[n] ?? "", story).toBe(value(n));
      expect(String(last.total), story).toBe(value("total"));
    }
    unmount();
  }
  expect(logged).toEqual([]);
});
