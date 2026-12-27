// Repairing slightly wrong config, removing unsafe props, and derived values.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isSameValue,
  normalizeConditions,
  normalizeFieldConfig,
  normalizeFieldsConfig,
  normalizeFormConfig,
  readValue,
  resolveDerivedValues,
  stripUnsafeProps,
  usesDisabledState,
} from "../index";

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
const warnings = () => warn.mock.calls.flat().join("\n");

describe("correct config is left alone", () => {
  it("returns the same objects, without a warning", () => {
    const config = {
      a: {
        type: "textField",
        label: "A",
        props: { size: "small", icon: { $$typeof: 1 } },
        rules: { required: true, pattern: /x/ },
        subscribesTo: ["b"],
        conditions: [
          { when: "b", is: null, disabled: true },
          { when: { b: { is: 1 }, c: { truthy: true } }, set: null },
          { selectWhen: "b > 1", selectSet: "b", id: 7, note: "why" },
        ],
      },
    };
    const formConfig = {
      title: "T",
      inputs: { k: { component: () => null, props: { a: 1 } } },
      groups: { g: { conditions: [{ when: "a", visible: false }] } },
      defaultFieldProps: { size: "small" },
    };
    expect(normalizeFieldsConfig(config)).toBe(config);
    expect(normalizeFormConfig(formConfig)).toBe(formConfig);
    expect(warn).not.toHaveBeenCalled();
  });
  it("a repaired object is cached, so it warns once and never changes", () => {
    const field = { label: {}, conditions: { when: "a", visible: false } };
    const once = normalizeFieldConfig("x", field);
    const count = warn.mock.calls.length;
    expect(normalizeFieldConfig("x", field)).toBe(once);
    expect(normalizeFieldConfig("x", once)).toBe(once);
    expect(warn).toHaveBeenCalledTimes(count);
    expect(field.label).toEqual({}); // the caller's object is untouched
  });
});

describe("conditions", () => {
  it.each([undefined, null, "a", 5])("%s gives no rules", (source) => {
    expect(normalizeConditions(source)).toEqual([]);
  });
  it("reads a single rule, and skips entries that are no rules", () => {
    const rule = { when: "a", visible: false };
    expect(normalizeConditions(rule)).toEqual([rule]);
    expect(normalizeConditions([null, rule, "x"])).toEqual([rule]);
    expect(normalizeConditions({ when: "a", equals: 1 })).toEqual([]);
  });
  it("null columns mean unused in a row, but `set: null` alone is a value", () => {
    expect(
      normalizeConditions([
        { when: "a", is: null, truthy: true, set: null, selectSet: null },
        { when: "a", set: null },
      ]),
    ).toEqual([
      { when: "a", truthy: true },
      { when: "a", set: null },
    ]);
  });
  it("reads booleans written as text, and the isTruthy alias", () => {
    expect(
      normalizeConditions([
        { when: "a", isTruthy: "false", disabled: "true" },
        { when: "a", isTruthy: true, truthy: false },
      ]),
    ).toEqual([
      { when: "a", truthy: false, disabled: true },
      { when: "a", truthy: false },
    ]);
  });
  it("repairs matchers inside an object `when`", () => {
    expect(
      normalizeConditions([
        {
          when: { a: { is: null, truthy: "true", isValid: null }, b: 5 },
          disabled: true,
        },
      ]),
    ).toEqual([{ when: { a: { truthy: true }, b: 5 }, disabled: true }]);
    expect(
      normalizeConditions([{ when: { a: { gt: 5 } }, disabled: true }]),
    ).toEqual([]);
    expect(warnings()).toContain('unknown matcher "gt"');
  });
  it("only warns about other unknown words", () => {
    expect(normalizeConditions([{ when: "a", colour: 1 }])).toHaveLength(1);
    expect(warnings()).toContain('unknown key "colour"');
  });
  it("drops an unusable `when` and `subscribesTo`", () => {
    expect(
      normalizeConditions([
        { when: 5, selectWhen: "a", subscribesTo: {} },
        { when: "a", subscribesTo: "b" },
        { when: "a", subscribesTo: ["b", 1] },
      ]),
    ).toEqual([
      { selectWhen: "a" },
      { when: "a", subscribesTo: ["b"] },
      { when: "a", subscribesTo: ["b"] },
    ]);
  });
});

describe("fields", () => {
  it.each([null, "text", []])("%j falls back to defaults", (source) => {
    expect(normalizeFieldConfig("a", source)).toEqual({});
    expect(warnings()).toContain('Field "a"');
  });
  it("undefined is an empty config, without a warning", () => {
    expect(normalizeFieldConfig("a", undefined)).toEqual({});
    expect(normalizeFieldsConfig(undefined)).toEqual({});
    expect(warn).not.toHaveBeenCalled();
  });
  it("drops unset columns and values of the wrong kind", () => {
    expect(
      normalizeFieldConfig("a", {
        type: null,
        label: ["x"],
        hidden: "false",
        props: "x",
        rules: 5,
        subscribesTo: "b",
        defaultValue: null,
      }),
    ).toEqual({ hidden: false, subscribesTo: ["b"], defaultValue: null });
  });
  it.each<[unknown, unknown]>([
    ["^a$", /^a$/],
    ["/^a$/i", /^a$/i],
    ["(", undefined],
    [5, undefined],
    [null, undefined],
    [
      { value: "a", message: "m" },
      { value: /a/, message: "m" },
    ],
    [
      { value: /a/, message: "m" },
      { value: /a/, message: "m" },
    ],
    [{ value: "(", message: "m" }, undefined],
  ])("rules.pattern %j", (pattern, expected) => {
    const { rules } = normalizeFieldConfig("a", { rules: { pattern } });
    expect((rules as any).pattern).toEqual(expected);
  });
  it("a config that is no object", () => {
    expect(normalizeFieldsConfig(null)).toEqual({});
    expect(warnings()).toContain("`config` must be an object");
  });
});

describe("formConfig", () => {
  it("falls back when it, or a part of it, is unusable", () => {
    expect(normalizeFormConfig(null)).toEqual({});
    expect(warn).not.toHaveBeenCalled();
    expect(normalizeFormConfig("x")).toEqual({});
    expect(
      normalizeFormConfig({ title: null, inputs: 5, groups: "x" }),
    ).toEqual({});
    expect(
      normalizeFormConfig({
        groups: { a: null, b: { conditions: null, subscribesTo: "x" } },
      }),
    ).toEqual({
      groups: { a: {}, b: { conditions: [], subscribesTo: ["x"] } },
    });
  });
  it("keeps only drawable, harmless input types", () => {
    const template = () => null;
    expect(
      normalizeFormConfig({
        inputs: {
          none: null,
          tag: { component: "input", template },
          element: { component: "my-input" },
          script: { component: "script", debounce: 5 },
          bad: { component: null, template: 5, props: null },
        },
      }),
    ).toEqual({
      inputs: {
        tag: { component: "input", template },
        element: { component: "my-input" },
        script: { debounce: 5 },
        bad: {},
      },
    });
  });
  it("trusts the function form of inputs, which cannot come from JSON", () => {
    const inputs = () => ({});
    expect(normalizeFormConfig({ inputs }).inputs).toBe(inputs);
  });
  it("cleans default props", () => {
    expect(
      normalizeFormConfig({
        defaultFieldProps: { srcDoc: "x", a: 1 },
        selectDefaultFieldProps: { innerHTML: "x", b: "c" },
      }),
    ).toEqual({
      defaultFieldProps: { a: 1 },
      selectDefaultFieldProps: { b: "c" },
    });
  });
});

describe("stripUnsafeProps", () => {
  it.each<[string, unknown]>([
    ["dangerouslySetInnerHTML", { __html: "x" }],
    ["srcDoc", "x"],
    ["href", "javascript:x"],
    ["href", " java\nscript:x"],
    ["src", "data:text/html,x"],
    ["formAction", "VBScript:x"],
    ["component", "script"],
    ["as", "IFRAME"],
  ])("removes %s = %j, at any depth", (key, value) => {
    expect(stripUnsafeProps({ [key]: value, ok: 1 })).toEqual({ ok: 1 });
    expect(stripUnsafeProps({ a: [{ [key]: value }, 1] })).toEqual({
      a: [{}, 1],
    });
  });
  it("keeps ordinary props, components and cyclic data as they are", () => {
    const props: any = {
      href: "https://example.com",
      src: "data:image/png;base64,AA",
      as: "span",
      component: () => null,
      list: [1, { a: 2 }],
    };
    props.self = props;
    expect(stripUnsafeProps(props)).toBe(props);
    expect(stripUnsafeProps(props)).toBe(props);
    expect(stripUnsafeProps(props.list)).toBe(props.list);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("resolveDerivedValues", () => {
  const config: any = {
    a: {},
    c: { conditions: [{ when: "b", selectSet: "b + 1" }] },
    b: { conditions: [{ when: "a", selectSet: "a * record.rate" }] },
  };
  it("applies rules that feed each other, in any order", () => {
    expect(
      resolveDerivedValues(config, { a: "2", b: "", c: "" }, { rate: 5 }),
    ).toEqual({ a: "2", b: 10, c: 11 });
  });
  it("can be limited to some fields", () => {
    const only = (name: string) => name === "b";
    expect(
      resolveDerivedValues(config, { a: 2, b: "", c: "" }, { rate: 5 }, only),
    ).toEqual({ a: 2, b: 10, c: "" });
  });
  it("returns the values unchanged without rules, or when nothing settles", () => {
    const values = { a: 1 };
    expect(resolveDerivedValues({ a: {} }, values)).toBe(values);
    const runaway: any = {
      a: { conditions: [{ when: "a", selectSet: "a + 1" }] },
    };
    expect(resolveDerivedValues(runaway, values)).toBe(values);
  });
  it("gives functions the fields they subscribe to", () => {
    const sum: any = {
      t: {
        subscribesTo: ["a"],
        conditions: [
          {
            when: "a",
            selectSet: ({ fields }: any) => fields.a.value * 2,
          },
        ],
      },
    };
    expect(resolveDerivedValues(sum, { a: 4 })).toEqual({ a: 4, t: 8 });
  });
});

describe("helpers", () => {
  it("readValue prefers a field with that very name over a path", () => {
    expect(readValue({ "a.b": 1, a: { b: 2 } }, "a.b")).toBe(1);
    expect(readValue({ a: { b: 2 } }, "a.b")).toBe(2);
    expect(readValue({ a: null }, "a.b")).toBeUndefined();
    expect(readValue({}, "toString")).toBeUndefined();
  });
  it.each<[any, boolean]>([
    [{ when: "a", isDisabled: false }, true],
    [{ when: { a: { isDisabled: true } } }, true],
    [{ selectWhen: "fields.a.disabled" }, true],
    [{ selectWhen: { and: ["a.disabled"] } }, true],
    [{ when: "a", selectSet: () => 1 }, true],
    [{ when: { a: { is: 1 } }, disabled: true }, false],
    [{ when: "a", selectSet: "b" }, false],
  ])("usesDisabledState(%j) is %s", (rule, expected) => {
    expect(usesDisabledState([rule])).toBe(expected);
  });
  it.each<[unknown, unknown, boolean]>([
    [NaN, NaN, true],
    [new Date(1), new Date(1), true],
    [new Date(1), new Date(2), false],
    [/a/i, /a/i, true],
    [/a/i, /a/, false],
    [[1, { a: 2 }], [1, { a: 2 }], true],
    [[1], [1, 2], false],
    [{ a: undefined }, { b: undefined }, false],
    [{ a: 1 }, { a: 1, b: 2 }, false],
    [{ a: 1 }, null, false],
    [0, "0", false],
  ])("isSameValue(%j, %j) is %s", (a, b, expected) => {
    expect(isSameValue(a, b)).toBe(expected);
  });
  it("isSameValue gives up on cyclic data instead of overflowing", () => {
    const loop = () => {
      const o: any = {};
      o.o = o;
      return o;
    };
    expect(isSameValue(loop(), loop())).toBe(false);
  });
});
