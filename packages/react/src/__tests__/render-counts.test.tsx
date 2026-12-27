// Every input renders once when the form opens, and afterwards only when its own
// data changes.
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Field, FieldGroup, Form, FormalityProvider, UnusedFields } from "..";

let counts: Record<string, number> = {};
const reset = () => {
  counts = {};
};
beforeEach(reset);

const Text = ({ name, value, onChange, error, disabled, label }: any) => {
  counts[name] = (counts[name] ?? 0) + 1;
  return (
    <label>
      {label}
      <input
        data-testid={name}
        disabled={disabled}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && <em data-testid={`error-${name}`}>{error}</em>}
    </label>
  );
};
const inputs: any = {
  textField: { component: Text, defaultValue: "" },
  options: { component: Text, defaultValue: null },
};
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByTestId(name), { target: { value } });
const settle = (ms = 20) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const Page = ({ children, ...form }: any) => (
  <FormalityProvider inputs={inputs}>
    <Form {...form}>{children}</Form>
  </FormalityProvider>
);
const abc = (
  <>
    <Field name="a" />
    <Field name="b" />
    <Field name="c" />
  </>
);
const ONCE = { a: 1, b: 1, c: 1 };

describe("opening the form renders each input once", () => {
  const plain = { a: {}, b: {}, c: {} };
  it.each<[string, any]>([
    ["plain", { config: plain }],
    ["with a record", { config: plain, record: { a: "1", b: "2", x: 3 } }],
    ["with auto-save", { config: plain, autoSave: true, debounce: 10 }],
    [
      "with rules that match and rules that do not",
      {
        config: {
          a: { defaultValue: "x" },
          b: { conditions: [{ when: "a", is: "x", disabled: true }] },
          c: { conditions: [{ when: "a", is: "y", visible: false }] },
        },
      },
    ],
    [
      "with derived values that feed each other",
      {
        config: {
          a: { defaultValue: "5" },
          b: { conditions: [{ when: "a", selectSet: "a * 2" }] },
          c: { conditions: [{ when: "b", selectSet: "b * 2" }] },
        },
      },
    ],
    [
      "with selectProps and awkward names in the record",
      {
        config: {
          a: { selectProps: { query: { id: "b.id" } } },
          b: { type: "options" },
          c: {},
        },
        record: { b: { id: 1 }, "Applicant's name": "x" },
      },
    ],
    [
      "with isDisabled rules",
      {
        config: {
          a: { disabled: true },
          b: { conditions: [{ when: "a", isDisabled: true, disabled: true }] },
          c: { conditions: [{ when: "b", isDisabled: true, disabled: true }] },
        },
      },
    ],
    [
      "with async validators",
      { config: { a: { validator: async () => true }, b: {}, c: {} } },
    ],
  ])("%s", async (_, props) => {
    render(<Page {...props}>{abc}</Page>);
    await settle(40);
    expect(counts).toEqual(ONCE);
  });

  it("derived values are already in that one render", async () => {
    render(
      <Page
        config={{
          a: { defaultValue: "5" },
          b: { conditions: [{ when: "a", selectSet: "a * 2" }] },
          c: { conditions: [{ when: "b", selectSet: "b * 2" }] },
        }}
      >
        {abc}
      </Page>,
    );
    expect((screen.getByTestId("c") as any).value).toBe("20");
  });

  it("a render function runs once too, and with it a submit button", async () => {
    const body = vi.fn(({ formState, handleSubmit }: any) => (
      <form onSubmit={handleSubmit(() => {})}>
        {abc}
        <button disabled={formState.isSubmitting || !formState.isDirty} />
      </form>
    ));
    render(<Page config={plain}>{body}</Page>);
    await settle();
    expect(counts).toEqual(ONCE);
    expect(body).toHaveBeenCalledTimes(1);
  });

  it("groups, <UnusedFields/> and templates", async () => {
    const Template = ({ Field: Input, fieldProps, fieldState }: any) => (
      <div data-touched={fieldState.isTouched}>
        <Input {...fieldProps} />
      </div>
    );
    render(
      <FormalityProvider inputs={inputs} defaultInputTemplate={Template}>
        <Form
          config={plain}
          formConfig={{
            groups: { g: { conditions: [{ when: "a", disabled: true }] } },
          }}
        >
          <Field name="a" />
          <FieldGroup name="g">
            <Field name="b" />
          </FieldGroup>
          <UnusedFields />
        </Form>
      </FormalityProvider>,
    );
    await settle();
    expect(counts).toEqual(ONCE);
  });
});

describe("afterwards an input renders only for its own data", () => {
  const rules = {
    a: {},
    b: { conditions: [{ when: "a", is: "hide", disabled: true }] },
    c: {},
  };

  it("typing", async () => {
    render(<Page config={rules}>{abc}</Page>);
    await settle();
    reset();
    type("a", "x");
    await settle();
    expect(counts).toEqual({ a: 1 }); // b has a rule on a, with the same outcome
    reset();
    type("a", "hide");
    await settle();
    expect(counts).toEqual({ a: 1, b: 1 });
  });

  it("names that start alike do not disturb each other", async () => {
    render(
      <Page
        config={{
          price: {},
          priceTotal: {},
          b: { selectProps: { hint: "price" } },
        }}
      >
        <UnusedFields />
      </Page>,
    );
    await settle();
    reset();
    type("priceTotal", "1");
    await settle();
    expect(counts).toEqual({ priceTotal: 1 });
  });

  it("typing, when the form around it shows isDirty and errors", async () => {
    render(
      <Page config={rules}>
        {({ formState }: any) => (
          <>
            {abc}
            {String(formState.isDirty)}
            {Object.keys(formState.errors).length}
          </>
        )}
      </Page>,
    );
    await settle();
    reset();
    type("c", "x");
    await settle();
    expect(counts).toEqual({ c: 1 });
  });

  it("a parent that re-renders with everything inline", async () => {
    const Parent = () => {
      const [n, setN] = useState(0);
      return (
        <>
          <button data-testid="parent" onClick={() => setN(n + 1)} />
          <Page
            config={{ a: {}, b: { label: "B" }, c: {} }}
            formConfig={{ title: "T" }}
            record={{ a: "1" }}
            onSubmit={() => {}}
            validate={() => ({})}
          >
            <Field name="a" />
            <Field name="b" />
            <Field name="c" />
          </Page>
        </>
      );
    };
    render(<Parent />);
    await settle();
    reset();
    fireEvent.click(screen.getByTestId("parent"));
    await settle();
    expect(counts).toEqual({});
  });

  it("an error, a submit and an auto-save", async () => {
    const onSubmit = vi.fn();
    render(
      <Page
        config={{ a: { rules: { required: "Needed" } }, b: {}, c: {} }}
        onSubmit={onSubmit}
        autoSave
        debounce={10}
      >
        {({ handleSubmit, formState }: any) => (
          <form data-testid="form" onSubmit={handleSubmit(onSubmit)}>
            {abc}
            <button disabled={formState.isSubmitting} />
          </form>
        )}
      </Page>,
    );
    await settle();
    reset();
    fireEvent.submit(screen.getByTestId("form"));
    await settle();
    expect(counts).toEqual({ a: 1 }); // its error appeared
    expect(onSubmit).not.toHaveBeenCalled();
    reset();
    type("b", "x");
    await settle(60);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(counts).toEqual({ b: 1 });
  });

  it("a new record or config", async () => {
    const config = { a: {}, b: {}, c: {} };
    const { rerender } = render(
      <Page config={config} record={{ id: 1, a: "1", b: "1" }}>
        {abc}
      </Page>,
    );
    await settle();
    reset();
    rerender(
      <Page config={config} record={{ id: 1, a: "1", b: "2" }}>
        {abc}
      </Page>,
    );
    await settle();
    expect(counts).toEqual({ b: 1 });
    reset();
    rerender(
      <Page
        config={{ ...config, c: { label: "New" } }}
        record={{ id: 1, a: "1", b: "2" }}
      >
        {abc}
      </Page>,
    );
    await settle();
    expect(counts).toEqual({ c: 1 });
  });
});
