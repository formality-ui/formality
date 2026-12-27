// Field names as they come off a paper form.
import { afterEach, beforeEach, describe, expect, vi, it } from "vitest";
import { $, has, mount, settle, submit, type } from "./kit";

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

describe("typed value is submitted under the configured name", () => {
  it.each([
    ["apostrophe + space", "Applicant's name"],
    ["dot", "a.b"],
    ["abbreviation", "St. Address"],
    ["trailing dot", "Tel."],
    ["brackets", "Address [line 1]"],
    ["double quotes", 'Name "as on ID"'],
  ])("%s: %s", async (_, name) => {
    const onSubmit = vi.fn();
    mount({ [name]: {} }, { onSubmit, record: { [name]: "old" } });
    expect($(name).value).toBe("old");
    type(name, "new");
    await submit();
    expect(onSubmit.mock.calls[0][0]).toEqual({ [name]: "new" });
  });

  it("two questions that differ only in quotes keep separate answers", async () => {
    const onSubmit = vi.fn();
    mount({ "Owner's name?": {}, "Owners name?": {} }, { onSubmit });
    type("Owner's name?", "Ann");
    type("Owners name?", "Bob");
    await submit();
    expect(onSubmit.mock.calls[0][0]).toEqual({
      "Owner's name?": "Ann",
      "Owners name?": "Bob",
    });
  });

  it("empty name", async () => {
    const onSubmit = vi.fn();
    mount({ "": {} }, { onSubmit });
    type("", "x");
    await submit();
    expect(onSubmit.mock.calls[0][0]).toEqual({ "": "x" });
  });
});

describe("names that exist on Object.prototype", () => {
  it.each(["toString", "valueOf"])("%s starts empty", async (name) => {
    mount({ [name]: {} }, { record: {} });
    expect(has("crash")).toBe(false);
    expect($(name).value).toBe("");
  });
});

describe("names in expressions", () => {
  it.each(["fields", "record", "props"])(
    "a field called %s can be used in an expression",
    async (name) => {
      mount({
        [name]: {},
        x: { conditions: [{ selectWhen: `${name} === "a"`, visible: false }] },
      });
      type(name, "a");
      await settle();
      expect(has("x")).toBe(false);
    },
  );
  it.each(["año", "prénom", "größe", "имя"])(
    "non-English field %s can be used in an expression",
    async (name) => {
      mount({
        [name]: {},
        x: { conditions: [{ selectWhen: `${name} === "a"`, visible: false }] },
      });
      type(name, "a");
      await settle();
      expect(has("x")).toBe(false);
    },
  );
  it("fields['first name'] can be used in an expression", async () => {
    mount({
      "first name": {},
      x: {
        conditions: [
          { selectWhen: `fields["first name"].value === "a"`, visible: false },
        ],
      },
    });
    type("first name", "a");
    await settle();
    expect(has("x")).toBe(false);
  });
  it("documented qualified path fields.x.value works", async () => {
    mount({
      a: {},
      x: {
        conditions: [{ selectWhen: `fields.a.value === "a"`, visible: false }],
      },
    });
    type("a", "a");
    await settle();
    expect(has("x")).toBe(false);
  });
});
