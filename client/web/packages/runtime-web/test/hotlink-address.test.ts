import { describe, expect, test } from "bun:test";
import { formatFieldValue } from "../src/format-value.js";

const linkOf = (value: string) => formatFieldValue("hotlink", value);

describe("a hotlink's address", () => {
  test("an address inside the application is an internal link", () => {
    for (const address of ["/orders/7", "./next", "../up", "?tab=2", "#notes"]) {
      expect(linkOf(address)).toEqual({ kind: "link", href: address, text: address, internal: true });
    }
  });

  test("another host is never taken for an internal address, however it is spelt", () => {
    for (const address of ["//evil.example/x", "/\\evil.example", "/\t/evil.example", "javascript:alert(1)", "\\\\evil.example"]) {
      expect(linkOf(address)).not.toHaveProperty("internal");
      expect(linkOf(address)).toHaveProperty("kind", "text");
    }
    expect(linkOf("https://example.com/a")).not.toHaveProperty("internal");
  });
});
