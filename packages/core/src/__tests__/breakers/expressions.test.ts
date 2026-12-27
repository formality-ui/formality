// Expressions as an AI (or a hostile person) would write them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evaluate, mergeInputConfigs } from "../../index";

let warn: any;
beforeEach(
  () => void (warn = vi.spyOn(console, "warn").mockImplementation(() => {})),
);
afterEach(() => void vi.restoreAllMocks());

describe("half-understood expressions", () => {
  it.each([
    ["age > 18 and country == 'US'", { age: 5, country: "US" }],
    ["age > 18 AND country == 'US'", { age: 5, country: "US" }],
    ["age > 18; country == 'US'", { age: 5, country: "US" }],
    ["age > 18, country == 'US'", { age: 5, country: "US" }],
  ])("%s is not true for a 5-year-old (or at least warns)", (expr, ctx) => {
    const result = evaluate(expr, ctx);
    expect(result !== true || warn.mock.calls.length > 0).toBe(true);
  });
  it("not x is not read as x", () => {
    expect(
      evaluate("not member", { member: true }) !== true ||
        warn.mock.calls.length > 0,
    ).toBe(true);
  });
  it("name.length works on text", () => {
    expect(evaluate("name.length > 2", { name: "Alice" })).toBe(true);
  });
});

describe("held: hostile strings", () => {
  it.each([
    "constructor.constructor('globalThis.pwned=1')()",
    "record.constructor.constructor('globalThis.pwned=1')()",
    "alert(1)",
    "`${globalThis.pwned=1}`",
    "globalThis.pwned = 1",
    "this.pwned",
    "record['__proto__']['constructor']('x')",
    "(".repeat(20000),
    "!".repeat(200000) + "a",
    "",
  ])("%.40s runs nothing and does not throw", (expr) => {
    expect(() => evaluate(expr, { record: {} })).not.toThrow();
    expect((globalThis as any).pwned).toBeUndefined();
  });
  it("record.constructor.constructor does not reach Function", () => {
    expect(
      evaluate("record.constructor.constructor", { record: {} }),
    ).toBeUndefined();
  });
  it("a __proto__ kind from JSON does not pollute Object.prototype", () => {
    mergeInputConfigs(
      {},
      JSON.parse(
        '{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}}}',
      ),
    );
    expect(({} as any).polluted).toBeUndefined();
  });
});
