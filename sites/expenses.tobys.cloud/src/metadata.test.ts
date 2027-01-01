import { describe, expect, it } from "vitest";
import {
  applyMetadataPatch,
  matchesSelector,
  parseLabelKey,
  parseMetadata,
  parseMetadataPatch,
  parseSelector,
} from "./metadata";

describe("metadata labels", () => {
  it("accepts Kubernetes-style keys and rejects the rest", () => {
    expect(parseLabelKey("source")).toBe("source");
    expect(parseLabelKey("synci.io/transaction-id")).toBe("synci.io/transaction-id");
    expect(parseLabelKey("synci.io/account-id")).toBe("synci.io/account-id");
    expect(parseLabelKey("Synci.io/transaction-id")).toBeNull();
    expect(parseLabelKey("synci.io/transaction_id")).toBe("synci.io/transaction_id");
    expect(parseLabelKey("bad prefix/name")).toBeNull();
    expect(parseLabelKey("/name")).toBeNull();
    expect(parseLabelKey("synci.io/")).toBeNull();
    expect(parseLabelKey("a/b/c")).toBeNull();
  });

  it("accepts a flat string map and rejects nesting", () => {
    expect(parseMetadata(undefined)).toEqual({});
    expect(parseMetadata({ source: "synci", "synci.io/transaction-id": "abc" })).toEqual({
      source: "synci",
      "synci.io/transaction-id": "abc",
    });
    expect(parseMetadata({ source: 1 })).toBeNull();
    expect(parseMetadata({ source: { nested: "no" } })).toBeNull();
    expect(parseMetadata(["source"])).toBeNull();
  });

  it("merge-patches keys and deletes on null", () => {
    const current = { source: "synci", "synci.io/transaction-id": "abc", keep: "yes" };
    const patch = parseMetadataPatch({
      source: "manual",
      "synci.io/transaction-id": null,
      "synci.io/account-id": "acc",
    });
    expect(patch).toEqual({
      source: "manual",
      "synci.io/transaction-id": null,
      "synci.io/account-id": "acc",
    });
    expect(applyMetadataPatch(current, patch ?? {})).toEqual({
      keep: "yes",
      source: "manual",
      "synci.io/account-id": "acc",
    });
    expect(parseMetadataPatch({ source: 1 })).toBeNull();
  });

  it("parses equality selectors, inequality, and key existence", () => {
    expect(parseSelector("source=synci")).toEqual([{ op: "eq", key: "source", value: "synci" }]);
    expect(parseSelector("synci.io/transaction-id=abc")).toEqual([
      { op: "eq", key: "synci.io/transaction-id", value: "abc" },
    ]);
    expect(parseSelector("source=synci,synci.io/account-id=xyz")).toEqual([
      { op: "eq", key: "source", value: "synci" },
      { op: "eq", key: "synci.io/account-id", value: "xyz" },
    ]);
    expect(parseSelector("source!=manual")).toEqual([{ op: "neq", key: "source", value: "manual" }]);
    expect(parseSelector("source")).toEqual([{ op: "exists", key: "source" }]);
    expect(parseSelector("!source")).toEqual([{ op: "missing", key: "source" }]);
    expect(parseSelector("source==synci")).toEqual([{ op: "eq", key: "source", value: "synci" }]);
    expect(parseSelector("Not A Key=1")).toBeNull();

    const synci = { source: "synci", "synci.io/transaction-id": "abc" };
    expect(matchesSelector(synci, parseSelector("source=synci") ?? [])).toBe(true);
    expect(matchesSelector(synci, parseSelector("source=manual") ?? [])).toBe(false);
    expect(matchesSelector(synci, parseSelector("source!=manual") ?? [])).toBe(true);
    expect(matchesSelector({}, parseSelector("source!=manual") ?? [])).toBe(true);
    expect(matchesSelector(synci, parseSelector("source") ?? [])).toBe(true);
    expect(matchesSelector({}, parseSelector("source") ?? [])).toBe(false);
    expect(matchesSelector(synci, parseSelector("source=synci,synci.io/transaction-id=abc") ?? [])).toBe(
      true,
    );
  });
});
