import z from "@deepseek-ai/schemastery";
import { describe, expect, it } from "vitest";
import { Config } from "./settings";

/** Host settings' volatileForm/plainSchema pipeline, including stripping secret defaults. */
function plainSchema(schema: z): z {
  const result = new z(schema.toJSON());
  const walk = (node: z): void => {
    delete node.meta.volatile;
    if (node.meta.role === "secret") {
      delete node.meta.default;
      delete node.meta.required;
    }
    for (const child of Object.values(node.dict ?? {})) walk(child);
    if (node.inner) walk(node.inner);
    for (const child of node.list ?? []) walk(child);
  };
  walk(result);
  return result;
}
function volatileForm(schema: z): z | undefined {
  if (schema.meta.volatile) return plainSchema(schema);
  if (schema.type !== "object") return undefined;
  const dict = Object.fromEntries(Object.entries(schema.dict ?? {}).flatMap(([key, child]) => {
    const field = volatileForm(child);
    return field === undefined ? [] : [[key, field]];
  }));
  return Object.keys(dict).length ? z.object(dict) : undefined;
}

/** Browser configForms.decode rehydrates JSON before validating the entire namespace. */
function wireSchema(schema: z): z {
  const form = volatileForm(schema);
  expect(form).toBeDefined();
  const serialized = JSON.stringify(form!.toJSON());
  expect(serialized).not.toContain('"callback"');
  return new z(JSON.parse(serialized));
}

describe("settings schema browser wire contract", () => {
  it("rehydrates the whole namespace without executable transform callbacks", () => {
    const browserSchema = wireSchema(Config);
    expect(() => browserSchema({})).not.toThrow();
    for (const contextualMinRerankerScore of [0, 0.001, 0.3, 1 / 3, 1]) {
      expect(() => browserSchema({ contextualMinRerankerScore })).not.toThrow();
    }
    for (const contextualMinRerankerScore of [-0.01, 1.01, Infinity, -Infinity]) {
      expect(() => browserSchema({ contextualMinRerankerScore })).toThrow();
    }
    for (const contextualMinFinalScore of [0, 0.001, 0.3, 1 / 3, 1, 1.0999, 1000000]) {
      expect(() => browserSchema({ contextualMinFinalScore })).not.toThrow();
    }
    for (const contextualMinFinalScore of [-0.01, -Infinity]) {
      expect(() => browserSchema({ contextualMinFinalScore })).toThrow();
    }
  });

  it("demonstrates why a host-valid transform cannot serve a browser form", () => {
    const hostSchema = z.object({ score: z.transform(z.number(), value => value).default(0).volatile() });
    expect(() => hostSchema({ score: 0.3 })).not.toThrow();
    const browserSchema = new z(JSON.parse(JSON.stringify(volatileForm(hostSchema)!.toJSON())));
    expect(() => browserSchema({ score: 0.3 })).toThrow("callback is not a function");
  });
});
