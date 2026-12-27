// Form-level input kinds (FormConfig.inputs): rendering, defaults and
// submission must all see the same merged kinds. PRD §3.4.
import { memo, StrictMode, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type {
  FormConfig,
  FormFieldsConfig,
  InputConfig,
} from "@formality-ui/core";
import { Field } from "../components/Field";
import { Form } from "../components/Form";
import { FormalityProvider } from "../components/FormalityProvider";

const TextInput = ({ name, value, onChange, size, tone }: any) => (
  <input
    data-testid={name}
    data-kind="text"
    data-size={size}
    data-tone={tone}
    value={value ?? ""}
    onChange={(e) => onChange(e.target.value)}
  />
);

const Picker = ({ name, value, onChange, options = [] }: any) => (
  <select
    data-testid={name}
    data-kind="picker"
    value={value ?? ""}
    onChange={(e) => onChange(e.target.value)}
  >
    {["", ...options].map((o: string) => (
      <option key={o}>{o}</option>
    ))}
  </select>
);

const providerInputs: Record<string, InputConfig> = {
  textField: {
    component: TextInput,
    defaultValue: "",
    props: { size: "small", tone: "plain" },
  },
};

function renderForm(
  config: FormFieldsConfig,
  formConfig?: FormConfig,
  onSubmit: (values: any) => void = () => {},
  inputs = providerInputs,
) {
  const ui = (fc?: FormConfig) => (
    <FormalityProvider inputs={inputs as any}>
      <Form config={config as any} formConfig={fc}>
        {({ handleSubmit }) => (
          <form data-testid="form" onSubmit={handleSubmit(onSubmit)}>
            {Object.keys(config).map((name) => (
              <Field key={name} name={name} />
            ))}
          </form>
        )}
      </Form>
    </FormalityProvider>
  );
  const view = render(ui(formConfig));
  return { ...view, update: (fc?: FormConfig) => view.rerender(ui(fc)) };
}

const kindOf = (name: string) => screen.getByTestId(name).dataset.kind;

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  vi.unstubAllEnvs();
});
const kindWarnings = () =>
  warn.mock.calls.map((c) => String(c[0])).filter((m) => /^Field: /.test(m));

describe("FormConfig.inputs — new kinds", () => {
  const choice = {
    component: Picker,
    defaultValue: "b",
    getSubmitField: (n: string) => `${n}Id`,
  };
  const config = {
    pick: { type: "choice", props: { options: ["a", "b"] } },
  };

  it.each<[string, FormConfig]>([
    ["object form", { inputs: { choice } }],
    ["function form", { inputs: () => ({ choice }) }],
    [
      "function form that spreads all kinds",
      {
        inputs: (all) => ({ ...all, choice }),
      },
    ],
  ])("%s: renders, defaults and submits with the new kind", async (_, fc) => {
    const onSubmit = vi.fn();
    renderForm(config, fc, onSubmit);

    expect(kindOf("pick")).toBe("picker");
    expect(screen.getByTestId("pick")).toHaveValue("b");

    await act(async () => {
      fireEvent.submit(screen.getByTestId("form"));
    });
    expect(onSubmit.mock.calls[0][0]).toEqual({ pickId: "b" });
    expect(kindWarnings()).toEqual([]);
  });
});

describe("FormConfig.inputs — overriding an existing kind", () => {
  it("replaces the component and keeps the rest of the kind", () => {
    renderForm(
      { a: { type: "textField" } },
      { inputs: { textField: { component: Picker } } },
    );
    expect(kindOf("a")).toBe("picker");
  });

  it("deep-merges props", () => {
    renderForm(
      { a: { type: "textField" } },
      { inputs: { textField: { props: { tone: "loud" } } } },
    );
    expect(screen.getByTestId("a").dataset).toMatchObject({
      size: "small",
      tone: "loud",
    });
  });

  it("does not remount memo components when an inline config changes identity", () => {
    const inputs = {
      textField: { component: memo(TextInput), defaultValue: "" },
    };
    const make = (): FormConfig => ({
      inputs: (all) => ({ ...all, choice: { component: Picker } }),
    });
    const { update } = renderForm({ a: {} }, make(), undefined, inputs);
    const before = screen.getByTestId("a");
    update(make());
    expect(screen.getByTestId("a")).toBe(before);
  });

  it("replaces an object default instead of blending the two", async () => {
    const onSubmit = vi.fn();
    const inputs = {
      range: { component: () => null, defaultValue: { from: 1, to: 2 } },
    };
    renderForm(
      { r: { type: "range" } },
      { inputs: { range: { defaultValue: { from: 5 } } } },
      onSubmit,
      inputs as any,
    );
    await act(async () => {
      fireEvent.submit(screen.getByTestId("form"));
    });
    expect(onSubmit.mock.calls[0][0]).toEqual({ r: { from: 5 } });
  });
});

describe("unknown kinds", () => {
  it("falls back to the text field and warns once, naming field and type", () => {
    const { update } = renderForm({ x: { type: "nope" } });
    update({});
    update({ inputs: {} });

    expect(kindOf("x")).toBe("text");
    expect(kindWarnings()).toHaveLength(1);
    expect(kindWarnings()[0]).toContain('"x"');
    expect(kindWarnings()[0]).toContain('"nope"');
  });

  it("warns for each field", () => {
    renderForm({ x: { type: "nope" }, y: { type: "nope" } });
    expect(kindWarnings()).toHaveLength(2);
  });

  it("warns once under StrictMode", () => {
    render(
      <StrictMode>
        <FormalityProvider inputs={providerInputs as any}>
          <Form config={{ x: { type: "nope" } }}>
            <Field name="x" />
          </Form>
        </FormalityProvider>
      </StrictMode>,
    );
    expect(kindWarnings()).toHaveLength(1);
  });

  it("treats a kind without a component as unknown instead of crashing", () => {
    renderForm({ x: { type: "half" } }, { inputs: { half: { debounce: 5 } } });
    expect(kindOf("x")).toBe("text");
    expect(kindWarnings()).toHaveLength(1);
  });

  it("stays quiet for known kinds and for fields without a type", () => {
    renderForm({ a: { type: "textField" }, b: {} });
    expect(kindWarnings()).toEqual([]);
  });

  it("stays quiet when the field brings its own component", () => {
    render(
      <FormalityProvider inputs={providerInputs as any}>
        <Form config={{ x: { type: "nope" } }}>
          <Field
            name="x"
            inputConfig={{ component: Picker as ComponentType<any> }}
          />
        </Form>
      </FormalityProvider>,
    );
    expect(kindOf("x")).toBe("picker");
    expect(kindWarnings()).toEqual([]);
  });

  it("stays quiet in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    renderForm({ x: { type: "nope" } });
    expect(kindOf("x")).toBe("text");
    expect(kindWarnings()).toEqual([]);
  });
});
