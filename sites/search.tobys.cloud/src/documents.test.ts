import { describe, expect, it } from "vitest";
import {
  documentFromMarkdown,
  excerptFromMarkdown,
  isPublicPostUrl,
  titleFromMarkdown,
} from "./documents";

describe("documents", () => {
  it("uses the markdown heading, then a short excerpt", () => {
    const markdown = "# FOSDEM 2020\n\nA [talk](https://fosdem.org) about `mgmt`.\n";
    expect(titleFromMarkdown(markdown, "fallback")).toBe("FOSDEM 2020");
    expect(excerptFromMarkdown(markdown)).toBe("A talk about mgmt.");
    const document = documentFromMarkdown("2020-02-FOSDEM-2020", markdown, "fallback");
    expect(document.url).toBe("https://www.toby.codes/posts/2020-02-FOSDEM-2020");
    expect(document.site).toBe("www.toby.codes");
    expect(document.title).toBe("FOSDEM 2020");
  });

  it("rejects a slug that cannot be a document id", () => {
    const slug = "a".repeat(65);
    expect(() => documentFromMarkdown(slug, "# Hi\n", "Hi")).toThrow(/64/);
  });

  it("only links public post URLs", () => {
    expect(isPublicPostUrl("https://www.toby.codes/posts/Hello")).toBe(true);
    expect(isPublicPostUrl("javascript:alert(1)")).toBe(false);
    expect(isPublicPostUrl("https://example.com/posts/Hello")).toBe(false);
  });
});
