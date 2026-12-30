import { describe, expect, it } from "vitest";
import { parseCookies } from "../../../src/common/utils/cookie.util.js";

describe("parseCookies", () => {
  it("parses valid cookies and safely handles malformed percent-encoding without throwing", () => {
    expect(parseCookies(undefined)).toEqual({});
    expect(parseCookies("a=1; opsgate_session=abc%20123; empty=")).toEqual({
      a: "1",
      opsgate_session: "abc 123",
      empty: "",
    });

    // Malformed percent-encoding must NOT throw URIError (prevents 500 DoS)
    expect(parseCookies("opsgate_session=%E0%A4%A; ok=yes")).toEqual({
      opsgate_session: "%E0%A4%A",
      ok: "yes",
    });
  });
});
