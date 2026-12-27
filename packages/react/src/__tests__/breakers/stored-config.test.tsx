// Config that came out of a database as JSON and is slightly wrong.
import { afterEach, beforeEach, describe, expect, vi, it } from "vitest";
import { Field, FieldGroup } from "../../index";
import { $, has, mount, rejections, settle, submit, type } from "./kit";

let warn: any;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => void vi.restoreAllMocks());

describe("one bad field must not take the whole page down", () => {
  it.each<[string, any]>([
    ["field is null", null],
    ["conditions is an object", { conditions: { when: "a", visible: false } }],
    ["conditions contains null", { conditions: [null] }],
    [
      "when is null",
      { conditions: [{ when: null, selectWhen: "a", visible: false }] },
    ],
    ["subscribesTo is an object", { subscribesTo: {} }],
    ["label is an object", { label: { en: "Name" } }],
  ])("%s", async (_, bad) => {
    mount({ a: {}, bad });
    await settle();
    expect(has("crash") ? $("crash").textContent : "fine").toBe("fine");
  });

  it("formConfig is null", () => {
    mount({ a: {} }, { formConfig: null });
    expect(has("crash") ? $("crash").textContent : "fine").toBe("fine");
  });
  it("config is null", () => {
    mount({}, { body: <Field name="a" />, config: null });
    expect(has("crash") ? $("crash").textContent : "fine").toBe("fine");
  });
});

describe("null columns (every optional property present, unset ones null)", () => {
  it("set: null on a hide rule does not erase the value", async () => {
    const onSubmit = vi.fn();
    mount(
      {
        kind: {},
        note: {
          conditions: [
            {
              when: "kind",
              is: "b",
              disabled: true,
              set: null,
              selectSet: null,
            },
          ],
        },
      },
      { onSubmit, record: { kind: "a", note: "precious" } },
    );
    type("kind", "b");
    await settle();
    await submit();
    expect(onSubmit.mock.calls[0][0].note).toBe("precious");
  });
  it("is: null next to truthy does not switch the rule off", async () => {
    mount({
      a: {},
      x: {
        conditions: [{ when: "a", is: null, truthy: true, visible: false }],
      },
    });
    type("a", "1");
    await settle();
    expect(has("x")).toBe(false);
  });
  it("hidden: null leaves visibility to the conditions", async () => {
    mount({
      a: {},
      x: { hidden: null, conditions: [{ when: "a", is: "1", visible: false }] },
    });
    type("a", "1");
    await settle();
    expect(has("x")).toBe(false);
  });
  it("disabled: null leaves disabling to the conditions", async () => {
    mount({
      a: {},
      x: {
        disabled: null,
        conditions: [{ when: "a", is: "1", disabled: true }],
      },
    });
    type("a", "1");
    await settle();
    expect($("x").disabled).toBe(true);
  });
  it("label: null falls back to the generated label", () => {
    mount({ firstName: { label: null } });
    expect($("label-firstName").textContent).toBe("First Name");
  });
  it("props.label: null does not print the word null", () => {
    mount({ firstName: { props: { label: null } } });
    expect($("label-firstName").textContent).not.toBe("null");
  });
});

describe("wrong value types and words", () => {
  it('hidden: "false" / disabled: "false" are not treated as true', () => {
    mount({ a: { disabled: "false" }, b: { hidden: "false" } });
    expect([$("a").disabled, has("b")]).toEqual([false, true]);
  });
  it.each(["equals", "value", "eq", "not", "in"])(
    "unknown matcher `%s` is not silently read as 'any value'",
    async (key) => {
      mount({
        a: {},
        x: { conditions: [{ when: "a", [key]: "yes", visible: false }] },
      });
      type("a", "no");
      await settle();
      const visibleOrWarned = has("x") || warn.mock.calls.length > 0;
      expect(visibleOrWarned).toBe(true);
    },
  );
  it("a condition on a field that does not exist is reported", async () => {
    mount({
      country: {},
      state: {
        rules: { required: "Needed" },
        conditions: [{ when: "contry", truthy: false, visible: false }],
      },
    });
    type("country", "US");
    await settle();
    expect(has("state") || warn.mock.calls.length > 0).toBe(true);
  });
  it("a string pattern in rules is applied", async () => {
    const onSubmit = vi.fn();
    mount(
      { zip: { rules: { pattern: "^[0-9]{5}$" } } },
      { onSubmit, record: { zip: "nope" } },
    );
    await submit();
    expect(onSubmit.mock.calls.length === 0 || warn.mock.calls.length > 0).toBe(
      true,
    );
  });
  it("an unusable validator object is reported", async () => {
    const onSubmit = vi.fn();
    mount(
      { a: { validator: { type: "minLength", value: 5 } } },
      { onSubmit, record: { a: "x" } },
    );
    await submit();
    expect(onSubmit.mock.calls.length === 0 || warn.mock.calls.length > 0).toBe(
      true,
    );
  });
  it("getSubmitField as a string still submits", async () => {
    const onSubmit = vi.fn();
    const lost = await rejections(async () => {
      mount({ a: { getSubmitField: "clientId" } }, { onSubmit });
      type("a", "1");
      await submit();
    });
    expect(lost.map(String)).toEqual([]);
    expect(onSubmit).toHaveBeenCalled();
  });
  it("validator name that is not registered, e.g. toString, passes with a warning", async () => {
    const onSubmit = vi.fn();
    mount(
      { a: { validator: "constructor" } },
      { onSubmit, record: { a: "x" } },
    );
    await submit();
    expect(onSubmit).toHaveBeenCalled();
  });
});

describe("rules that hide things", () => {
  it("a required field inside a hidden group cannot block submit unseen", async () => {
    const onSubmit = vi.fn();
    mount(
      {
        kind: {},
        tax: {
          rules: { required: "Needed" },
          conditions: [{ when: "kind", truthy: true, visible: true }],
        },
      },
      {
        onSubmit,
        record: { kind: "personal" },
        formConfig: {
          groups: {
            biz: {
              conditions: [{ when: "kind", is: "personal", visible: false }],
            },
          },
        },
        body: (
          <>
            <Field name="kind" />
            <FieldGroup name="biz">
              <Field name="tax" />
            </FieldGroup>
          </>
        ),
      },
    );
    await submit();
    expect(onSubmit).toHaveBeenCalled();
  });
});
