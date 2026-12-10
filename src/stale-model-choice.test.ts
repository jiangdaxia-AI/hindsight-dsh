/**
 * REGRESSION (a model pick whose route is gone) — resolve nothing, never a sibling's credential.
 *
 * THE CONTRACT. `modelFromChoice`'s doc in setup.ts: the pick is "<route>::<model>", so resolving it
 * "means finding that route's entry and its credential, exactly like the un-picked default does",
 * and it returns "undefined when nothing was picked or the pick names a route that no longer
 * exists". The module states the boundary the credential lives on: nothing but a route dsh has
 * configured can be spent.
 *
 * THE BUG. `modelFromHarness` scans `[wanted, ...other routes]`, so a pick naming a REMOVED route
 * fell through to the first remaining route's entry and returned that route's baseURL/apiKey under
 * the old model name — a credential the user never chose, with a model the sibling route does not
 * advertise, while `source` still claimed `choice: route-a::model-a`. Two live routes and a third
 * removed one reproduce it without a network.
 */
import { describe, expect, it } from "vitest";
import { modelFromChoice } from "./setup";

const FACTS = {
  routes: ["route-b", "route-c"],
  active: undefined,
  namespaces: [
    {
      ns: "models",
      value: {
        providers: {
          "route-b": {
            api: "openai",
            baseURL: "https://route-b.example/v1",
            apiKeyEnv: "ROUTE_B_KEY",
            models: ["model-b"],
          },
          "route-c": { api: "anthropic", apiKeyEnv: "ROUTE_C_KEY", models: ["model-c"] },
        },
      },
    },
  ],
  resolveCredential: async (ref: string) => `key-${ref}`,
};

describe("a model pick whose route was removed", () => {
  it("resolves to nothing", async () => {
    const model = await modelFromChoice({ llmChoice: "route-a::model-a" }, FACTS);
    expect(model).toBeUndefined();
  });

  // CONTROL: a pick naming a live route resolves THAT route's entry and credential.
  it("resolves a live pick to its own route", async () => {
    const model = await modelFromChoice({ llmChoice: "route-b::model-b" }, FACTS);
    expect(model?.model).toBe("model-b");
    expect(model?.apiKey).toBe("key-ROUTE_B_KEY");
    expect(model?.baseUrl).toBe("https://route-b.example/v1");
    expect(model?.source).toBe("choice: route-b::model-b");
  });

  // CONTROL: the third route resolves too (the scan was not narrowed to the first entry).
  it("resolves a pick naming the second live route", async () => {
    const model = await modelFromChoice({ llmChoice: "route-c::model-c" }, FACTS);
    expect(model?.model).toBe("model-c");
    expect(model?.apiKey).toBe("key-ROUTE_C_KEY");
  });

  // CONTROL: no routes at all still resolves to nothing.
  it("resolves nothing when there are no routes", async () => {
    await expect(
      modelFromChoice({ llmChoice: "route-a::model-a" }, { ...FACTS, routes: [] })
    ).resolves.toBeUndefined();
  });
});
