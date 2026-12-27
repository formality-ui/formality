import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { fireEvent, render } from "@testing-library/react";
import { $, has, mount, settle, submit, type, App, Text } from "./kit";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => void vi.restoreAllMocks());

const text = { type: "textField" };

describe("typing survives", () => {
  it("a record that changes in ANOTHER field", async () => {
    const config = { name: text, status: text };
    const { update } = mount(config, { record: { name: "", status: "new" } });
    type("name", "half a sen");
    update(config, { record: { name: "", status: "seen" } });
    await settle();
    expect($("name").value).toBe("half a sen");
  });
  it("a field added to the config", async () => {
    const { update } = mount({ name: text });
    type("name", "Ann");
    update({ name: text, extra: { ...text } });
    await settle();
    expect($("name").value).toBe("Ann");
  });
  it("a form-level kind whose default changes", async () => {
    const config = { name: text, other: {} };
    const { update } = mount(config);
    type("name", "Ann");
    update(config, {
      formConfig: { inputs: { textField: { defaultValue: "-" } } },
    });
    await settle();
    expect($("name").value).toBe("Ann");
  });
  it("held: an equal record with a new identity", async () => {
    const config = { name: text };
    const { update } = mount(config, { record: { name: "" } });
    type("name", "Ann");
    update(config, { record: { name: "" } });
    await settle();
    expect($("name").value).toBe("Ann");
  });
  it("held: an equal inline config", async () => {
    const { update } = mount({ name: { type: "textField" } });
    type("name", "Ann");
    update({ name: { type: "textField" } });
    await settle();
    expect($("name").value).toBe("Ann");
  });
});

describe("valueField", () => {
  const kind = (pick: any, valueField = "id") => ({
    p: { type: "picker", valueField, props: { pick } },
  });
  it("multi-select: an array of options keeps its values", async () => {
    const onSubmit = vi.fn();
    mount(kind([{ id: 1 }, { id: 2 }]), { onSubmit });
    fireEvent.click($("p"));
    await submit();
    expect(onSubmit.mock.calls[0][0].p).toEqual([1, 2]);
  });
  it("a picked object without that key is not dropped silently", async () => {
    const onSubmit = vi.fn();
    mount(kind({ value: 7, label: "Seven" }), { onSubmit });
    fireEvent.click($("p"));
    await submit();
    expect(onSubmit.mock.calls[0][0].p).toBeDefined();
  });
  it("the picked value beats a stale clientId in the record", async () => {
    const onSubmit = vi.fn();
    mount(
      {
        client: {
          type: "picker",
          valueField: "id",
          getSubmitField: (n: string) => `${n}Id`,
          props: { pick: { id: 9 } },
        },
      },
      { onSubmit, record: { client: { id: 5 }, clientId: 5 } },
    );
    fireEvent.click($("client"));
    await submit();
    expect(onSubmit.mock.calls[0][0].clientId).toBe(9);
  });
});

describe("derived values", () => {
  const num = {
    type: "textField",
    parser: (v: any) => (v === "" ? null : Number(v)),
  };
  const total = {
    type: "textField",
    disabled: true,
    conditions: [{ selectWhen: "price && qty", selectSet: "price * qty" }],
  };
  it("README total: clearing the quantity does not keep the old total", async () => {
    const onSubmit = vi.fn();
    mount({ price: num, qty: num, total }, { onSubmit });
    type("price", "5");
    type("qty", "4");
    await settle();
    expect($("total").value).toBe("20");
    type("qty", "");
    await submit();
    expect(onSubmit.mock.calls[0][0].total).not.toBe(20);
  });
  it("README total: works with plain text fields", async () => {
    mount({ price: text, qty: text, total });
    type("price", "5");
    type("qty", "4");
    await settle();
    expect($("total").value).toBe("20");
  });
  it("sum of two text fields is not glued together", async () => {
    mount({
      a: text,
      b: text,
      sum: { conditions: [{ selectWhen: "a && b", selectSet: "a + b" }] },
    });
    type("a", "10");
    type("b", "5");
    await settle();
    expect($("sum").value).toBe("15");
  });
  it("option objects with a `value` key: country.value is the value", async () => {
    mount({
      country: {
        type: "picker",
        props: { pick: { value: "US", label: "USA" } },
      },
      state: {
        conditions: [{ selectWhen: `country.value === "US"`, visible: false }],
      },
    });
    fireEvent.click($("country"));
    await settle();
    expect(has("state")).toBe(false);
  });
  it("held: inline config with an array `set` does not loop", async () => {
    const make = () => ({
      a: {},
      tags: {
        type: "picker",
        conditions: [{ when: "a", truthy: true, set: ["x"] }],
      },
    });
    const { update } = mount(make());
    type("a", "1");
    for (let i = 0; i < 3; i++) update(make());
    await settle(50);
    expect(has("crash")).toBe(false);
  });
  // Capped: without the cap this test never returns (the tab freezes).
  const Capped = (props: any) => {
    if (++renders > 500) throw new Error("runaway: 500 renders");
    return <Text {...props} />;
  };
  let renders = 0;
  it.each<[string, any, string]>([
    [
      "a field that sets itself",
      {
        n: {
          ...num,
          type: "capped",
          conditions: [{ when: "n", selectSet: "n + 1" }],
        },
      },
      "n",
    ],
    [
      "two fields that set each other",
      {
        a: {
          ...num,
          type: "capped",
          conditions: [{ when: "b", selectSet: "b + 1" }],
        },
        b: {
          ...num,
          type: "capped",
          conditions: [{ when: "a", selectSet: "a + 1" }],
        },
      },
      "a",
    ],
  ])("%s does not run away", async (_, config, field) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    renders = 0;
    mount(config, {
      formConfig: {
        inputs: { capped: { component: Capped, defaultValue: null } },
      },
    });
    type(field, "1");
    await settle(50);
    expect(has("crash") ? $("crash").textContent : "fine").toBe("fine");
  });
  it.each([undefined, { price: 5, qty: 4 }])(
    "a derived value is there when the form opens (record: %j)",
    async (record) => {
      const d = (defaultValue: number) => ({ ...num, defaultValue });
      mount({ price: d(5), qty: d(4), total }, { record });
      await settle(20);
      expect($("total").value).toBe("20");
    },
  );
  const openWithSet = async (strict: boolean) => {
    const app = (
      <App
        config={{
          useDefault: { type: "switch", defaultValue: true },
          address: {
            conditions: [{ when: "useDefault", truthy: true, set: "123 Main" }],
          },
        }}
      />
    );
    render(strict ? <StrictMode>{app}</StrictMode> : app);
    await settle(20);
    expect($("address").value).toBe("123 Main");
  };
  it("a `set` rule that already matches is applied when the form opens", () =>
    openWithSet(false));
  it("held: the same form under StrictMode (so development hides the break)", () =>
    openWithSet(true));
  it("the form title follows the field it names", async () => {
    mount(
      { name: text },
      { formConfig: { selectTitle: "name" }, record: { name: "Old" } },
    );
    type("name", "New");
    await settle();
    expect(document.querySelector("h1")!.textContent).toBe("New");
  });
});

describe("held", () => {
  it.each([0, false, "", null, NaN, undefined, new Date(0), [], { a: 1 }])(
    "record value %s round-trips",
    async (v) => {
      const onSubmit = vi.fn();
      mount({ a: { type: "picker" } }, { onSubmit, record: { a: v } });
      await submit();
      expect(onSubmit.mock.calls[0][0].a).toEqual(v);
    },
  );
  it("a field hidden and shown again keeps what was typed", async () => {
    mount({
      s: {},
      x: { conditions: [{ when: "s", is: "h", visible: false }] },
    });
    type("x", "kept");
    type("s", "h");
    await settle();
    expect(has("x")).toBe(false);
    type("s", "");
    await settle();
    expect($("x").value).toBe("kept");
  });
});
