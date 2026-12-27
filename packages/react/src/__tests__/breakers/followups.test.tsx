// Behaviour that came with the fixes, and the ways those could go wrong.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { fireEvent, render } from "@testing-library/react";
import { useFormContext as useRHFContext } from "react-hook-form";
import { Field, FieldGroup, useFormContext } from "../../index";
import { $, App, has, mount, rejections, settle, submit, type } from "./kit";

let warn: any;
let error: any;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => void vi.restoreAllMocks());
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const auto = { autoSave: true, debounce: 30 };

describe("another record", () => {
  const config = { name: {}, note: {} };
  it("does not get what was typed for the previous one", async () => {
    const { update } = mount(config, {
      record: { id: 1, name: "A", note: "" },
    });
    type("note", "about A");
    update(config, { record: { id: 2, name: "B", note: "" } });
    await settle();
    expect([$("name").value, $("note").value]).toEqual(["B", ""]);
  });
  it("lets a pending auto-save finish, for the right record", async () => {
    const saveA = vi.fn();
    const saveB = vi.fn();
    const { update } = mount(config, {
      ...auto,
      onSubmit: saveA,
      record: { id: 1, name: "A", note: "" },
    });
    type("note", "about A");
    update(config, {
      ...auto,
      onSubmit: saveB,
      record: { id: 2, name: "B", note: "" },
    });
    await settle(80);
    expect(saveA.mock.calls).toEqual([[{ id: 1, name: "A", note: "about A" }]]);
    expect(saveB).not.toHaveBeenCalled();
  });
  it("the same record with a changed field keeps the edit of that field", async () => {
    const { update } = mount(config, {
      record: { id: 1, name: "A", note: "" },
    });
    type("name", "mine");
    update(config, { record: { id: 1, name: "theirs", note: "n" } });
    await settle();
    expect([$("name").value, $("note").value]).toEqual(["mine", "n"]);
  });
  it("a value the server tidied up after saving is shown", async () => {
    const { update } = mount(config, { ...auto, record: { id: 1, name: "" } });
    type("name", " Ann ");
    await settle(60);
    update(config, { ...auto, record: { id: 1, name: "Ann" } });
    await settle();
    expect($("name").value).toBe("Ann");
  });
  it("typing an earlier value again survives the reply to the save between", async () => {
    const opts = (a: string) => ({ ...auto, record: { id: 1, a } });
    const { update } = mount({ a: {} }, opts("3"));
    type("a", "1");
    await settle(60); // "1" is saved
    type("a", "3");
    update({ a: {} }, opts("1"));
    await settle();
    expect($("a").value).toBe("3");
  });
  it("a tidied value does not block later news from the server", async () => {
    const opts = (a: string) => ({ ...auto, record: { id: 1, a } });
    const { update } = mount({ a: {} }, opts(""));
    type("a", " Ann ");
    await settle(60);
    update({ a: {} }, opts("Ann"));
    await settle();
    update({ a: {} }, opts("Bob"));
    await settle();
    expect($("a").value).toBe("Bob");
  });
  it("derived values follow the record and the kept edits", async () => {
    const shop = {
      price: {},
      qty: {},
      total: { conditions: [{ when: "price", selectSet: "price * qty" }] },
    };
    const { update } = mount(shop, { record: { id: 1, price: "5", qty: "4" } });
    expect($("total").value).toBe("20");
    type("price", "6");
    await settle();
    expect($("total").value).toBe("24");
    update(shop, { record: { id: 1, price: "5", qty: "5" } });
    await settle();
    expect($("total").value).toBe("30");
  });
});

describe("auto-save", () => {
  it("does not save an invalid edit when the page is left", async () => {
    const onSubmit = vi.fn();
    const { unmount } = mount(
      { a: { validator: (v: any) => v !== "bad" } },
      { ...auto, onSubmit },
    );
    type("a", "bad");
    unmount();
    await settle(80);
    expect(onSubmit).not.toHaveBeenCalled();
  });
  it("saves nothing when a page without edits is left", async () => {
    const onSubmit = vi.fn();
    const { unmount } = render(
      <StrictMode>
        <App config={{ a: {} }} {...auto} onSubmit={onSubmit} />
      </StrictMode>,
    );
    unmount();
    await settle(60);
    expect(onSubmit).not.toHaveBeenCalled();
  });
  it("leaving while a validator runs saves once", async () => {
    const onSubmit = vi.fn();
    const slow = async () => {
      await wait(60);
      return true;
    };
    const { unmount } = mount(
      { a: { validator: slow } },
      { ...auto, onSubmit },
    );
    type("a", "x");
    await settle(50);
    unmount();
    await settle(300);
    expect(onSubmit.mock.calls).toEqual([[{ a: "x" }]]);
  });
  it("a failed save is reported and goes out with the next one", async () => {
    const onAutoSaveError = vi.fn();
    const onSubmit = vi.fn(async (_: any) => {});
    onSubmit.mockRejectedValueOnce(new Error("500"));
    mount({ a: {}, b: {} }, { ...auto, onSubmit, onAutoSaveError });
    type("a", "x");
    await settle(60);
    expect(onAutoSaveError.mock.calls[0][0].message).toBe("500");
    type("b", "y");
    await settle(60);
    expect(onSubmit.mock.calls.at(-1)![0]).toEqual({ a: "x", b: "y" });
  });
  it("a manual submit that is refused leaves the edit to auto-save", async () => {
    const onSubmit = vi.fn();
    mount(
      { a: {}, b: { rules: { required: "Needed" } } },
      { ...auto, onSubmit },
    );
    type("a", "x");
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    await settle(60);
    expect(onSubmit.mock.calls).toEqual([[{ a: "x", b: "" }]]);
  });
});

it("an edit made while a manual submit validates is auto-saved afterwards", async () => {
  const onSubmit = vi.fn();
  const slow = async () => {
    await wait(40);
    return true;
  };
  mount({ a: { validator: slow } }, { ...auto, onSubmit });
  type("a", "1");
  await submit();
  await settle(10);
  type("a", "2");
  await settle(400);
  expect(onSubmit.mock.calls.at(-1)![0]).toEqual({ a: "2" });
});

it("after a new record, a refused submit still focuses the bad field", async () => {
  const config = { a: { rules: { required: "Needed" } } };
  const Input = ({ name, value, onChange, forwardRef }: any) => (
    <input
      ref={forwardRef}
      data-testid={name}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
  const provider = { inputs: { textField: { component: Input } } };
  const { update } = mount(config, { provider, record: { id: 1, a: "x" } });
  update(config, { provider, record: { id: 2, a: "" } });
  await settle();
  await submit();
  await settle();
  expect(document.activeElement).toBe($("a"));
});

describe("submit", () => {
  it("can be repeated after onSubmit failed", async () => {
    const onSubmit = vi.fn(async () => {});
    onSubmit.mockRejectedValueOnce(new Error("500"));
    const lost = await rejections(async () => {
      mount({ a: {} }, { onSubmit });
      await submit();
    });
    expect(lost).toHaveLength(1); // the caller's error, as React Hook Form does
    await submit();
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
  it("`required: true` shows a text", async () => {
    mount({ a: { rules: { required: true } } });
    await submit();
    expect($("error-a").textContent).toBe("This field is required");
  });
  it("patterns: with a message, as a /literal/, and unusable", async () => {
    mount(
      {
        a: { rules: { pattern: { value: "^\\d+$", message: "Digits" } } },
        b: { rules: { pattern: "/^abc$/i" } },
        c: { rules: { pattern: "(" } },
      },
      { record: { a: "x", b: "ABC", c: "x" } },
    );
    await submit();
    expect($("error-a").textContent).toBe("Digits");
    expect([has("error-b"), has("error-c")]).toEqual([false, false]);
    expect(warn).toHaveBeenCalled();
  });
});

describe("awkward names", () => {
  const name = "Applicant's name";
  it("work through both kinds of form methods", async () => {
    let formality: any;
    let rhf: any;
    const Peek = () => {
      formality = useFormContext().methods;
      rhf = useRHFContext();
      return null;
    };
    mount(
      { [name]: { rules: { required: "Needed" } } },
      {
        body: (
          <>
            <Field name={name} />
            <Peek />
          </>
        ),
      },
    );
    await submit();
    expect($(`error-${name}`).textContent).toBe("Needed");
    expect(formality.formState.errors[name].message).toBe("Needed");
    formality.setValue(name, "Ann");
    expect(rhf.getValues()).toEqual({ [name]: "Ann" });
    expect(rhf.getValues(name)).toBe("Ann");
    await settle();
    expect($(name).value).toBe("Ann");
  });
  it("work in rules, and in form-level validate", async () => {
    mount(
      {
        [name]: {},
        x: { conditions: [{ when: name, is: "a", disabled: true }] },
      },
      {
        validate: (v: any) => ({ [name]: v[name] === "a" ? "No" : undefined }),
      },
    );
    type(name, "a");
    await submit();
    expect($("x").disabled).toBe(true);
    expect($(`error-${name}`).textContent).toBe("No");
  });
});

describe("rules", () => {
  it("a group's set rule applies on open and after a new record", async () => {
    const config = { a: {} };
    const opts = {
      formConfig: { groups: { g: { conditions: [{ when: "on", set: "G" }] } } },
      body: (
        <FieldGroup name="g">
          <Field name="a" />
        </FieldGroup>
      ),
    };
    const { update } = mount(config, { ...opts, record: { id: 1, on: true } });
    await settle();
    expect($("a").value).toBe("G");
    update(config, { ...opts, record: { id: 2, on: true, a: "old" } });
    await settle();
    expect($("a").value).toBe("G");
  });
  it("an isValid rule reacts as soon as the error is there", async () => {
    mount({
      email: { validator: (v: any) => String(v).includes("@") },
      x: { conditions: [{ when: "email", isValid: false, disabled: true }] },
    });
    type("email", "nope");
    await settle();
    expect($("x").disabled).toBe(true);
    type("email", "a@b");
    await settle();
    expect($("x").disabled).toBe(false);
  });
  it("unticking a copy rule keeps the copied text", async () => {
    mount(
      {
        same: { type: "switch" },
        ship: {},
        bill: { conditions: [{ when: "same", selectSet: "ship" }] },
      },
      { record: { same: true, ship: "Main St" } },
    );
    expect($("bill").value).toBe("Main St");
    fireEvent.click($("same"));
    await settle();
    expect($("bill").value).toBe("Main St");
  });
  it("a runaway rule leaves what was typed, and says so", async () => {
    mount({ n: { conditions: [{ when: "n", selectSet: "n + 1" }] } });
    type("n", "1");
    await settle(30);
    expect($("n").value).toBe("1");
    expect(error.mock.calls.flat().join()).toContain("keeps");
  });
});

describe("stored config cannot run code", () => {
  const html = "<img src=x onerror=alert(1)>";
  it.each<[string, any, any]>([
    ["props", { props: { dangerouslySetInnerHTML: { __html: html } } }, {}],
    [
      "nested props",
      { props: { slot: { dangerouslySetInnerHTML: { __html: html } } } },
      {},
    ],
    [
      "selectProps",
      { selectProps: { dangerouslySetInnerHTML: { __html: "'x'" } } },
      {},
    ],
    [
      "an address built by an expression",
      { selectProps: { href: "'java' + 'script:x'" } },
      {},
    ],
    ["form defaults", {}, { defaultFieldProps: { srcDoc: html } }],
    [
      "a script element",
      { type: "k" },
      { inputs: { k: { component: "script", props: { src: "//x" } } } },
    ],
    [
      "an override of an existing kind",
      {},
      {
        inputs: {
          textField: { props: { dangerouslySetInnerHTML: { __html: html } } },
        },
      },
    ],
  ])("%s", (_, field, formConfig) => {
    let seen: any = {};
    const Spy = (props: any) => {
      seen = props;
      return null;
    };
    const { container } = mount(
      { a: field },
      { formConfig, provider: { inputs: { textField: { component: Spy } } } },
    );
    expect(container.querySelector("script")).toBeNull();
    const { slot = {}, ...props } = seen;
    for (const key of ["dangerouslySetInnerHTML", "srcDoc", "href"]) {
      expect([props[key], slot[key]]).toEqual([undefined, undefined]);
    }
  });
});
