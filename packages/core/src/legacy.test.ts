import { afterEach, describe, expect, it } from "vitest";
import { currentModuleId, KEY_SALT } from "./legacy";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("names from before the rename to Ubyss", () => {
  it("reads a module id saved under the old name as the current module", async () => {
    h = await harness();
    expect(currentModuleId("conclave/mock-model")).toBe("ubyss/mock-model");
    expect(currentModuleId("acme/tool")).toBe("acme/tool");
    expect(h!.ubyss.registry.has("conclave/mock-model")).toBe(true);
    expect(h!.ubyss.registry.get("conclave/mock-model").manifest.id).toBe("ubyss/mock-model");
  });

  it("keeps the key salt, so saved addresses and pairings stay valid", () => {
    expect(KEY_SALT).toBe("conclave");
  });
});
