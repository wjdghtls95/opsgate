import { describe, expect, it } from "vitest";
import { extractJsonObject } from "../../../src/common/utils/json.util.js";

describe("extractJsonObject", () => {
  it("extracts raw and markdown-wrapped JSON objects and returns null on invalid payloads", () => {
    expect(extractJsonObject<{ ok: boolean }>('{"ok": true}')).toEqual({ ok: true });
    expect(extractJsonObject<{ count: number }>('```json\n{"count": 3}\n```')).toEqual({ count: 3 });
    expect(extractJsonObject("")).toBeNull();
    expect(extractJsonObject("plain text without json")).toBeNull();
    expect(extractJsonObject("{broken json")).toBeNull();
  });
});
