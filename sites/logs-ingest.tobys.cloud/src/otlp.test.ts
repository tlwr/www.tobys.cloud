import { describe, expect, it } from "vitest";
import { levelFromSeverity, nanosToIso, rowsFromPayload } from "./otlp";
import { retentionDays } from "./env";
import { FILTERABLE_MAX_BYTES, MESSAGE_MAX_BYTES } from "./scrub";
import { retentionFilter } from "./retention";

function record(overrides: Record<string, unknown> = {}): unknown {
  return {
    resourceLogs: [
      {
        resource: {
          attributes: [
            { key: "cloudflare.script_name", value: { stringValue: "page-404" } },
            { key: "service.name", value: { stringValue: "other" } },
          ],
        },
        scopeLogs: [
          {
            logRecords: [
              {
                timeUnixNano: "1796295931196000000",
                severityNumber: 9,
                body: { stringValue: "hello" },
                attributes: [
                  { key: "faas.invocation_id", value: { stringValue: "38cf37f873b6698e5c52661b03132f47" } },
                  { key: "cloudflare.ray_id", value: { stringValue: "a64218c1ca5a88dc" } },
                  { key: "http.response.status_code", value: { intValue: 201 } },
                ],
                ...overrides,
              },
            ],
          },
        ],
      },
    ],
  };
}

describe("severity and time", () => {
  it("prefers severityText, otherwise maps the number", () => {
    expect(levelFromSeverity("ERROR", 9)).toBe("error");
    expect(levelFromSeverity("  Info ", undefined)).toBe("info");
    const cases: [number, string | undefined][] = [
      [1, "trace"],
      [4, "trace"],
      [5, "debug"],
      [8, "debug"],
      [9, "info"],
      [12, "info"],
      [13, "warn"],
      [16, "warn"],
      [17, "error"],
      [20, "error"],
      [21, "fatal"],
      [24, "fatal"],
      [0, undefined],
      [25, undefined],
    ];
    for (const [number, level] of cases) {
      expect(levelFromSeverity(undefined, number)).toBe(level);
    }
  });

  it("converts timeUnixNano without losing the millisecond", () => {
    expect(nanosToIso("1796295931196000000")).toBe("2026-12-03T11:05:31.196Z");
    expect(nanosToIso(1796295931196000000)).toBeUndefined();
  });
});

describe("row identity", () => {
  it("uses the invocation id and sequence, then the ray, and stays under 64 bytes", async () => {
    const withSequence = record({
      attributes: [
        { key: "faas.invocation_id", value: { stringValue: "38cf37f873b6698e5c52661b03132f47" } },
        { key: "cloudflare.invocation.sequence.number", value: { intValue: 7 } },
        { key: "http.response.status_code", value: { intValue: 201 } },
      ],
    });
    const sequenced = await rowsFromPayload(withSequence);
    expect(sequenced[0].id).toBe("38cf37f873b6698e5c52661b03132f47:7");
    expect(sequenced[0].service).toBe("page-404");
    expect(sequenced[0].status).toBe(201);

    const payload = record();
    const logs = payload as {
      resourceLogs: { scopeLogs: { logRecords: { attributes: { key: string }[] }[] }[] }[];
    };
    logs.resourceLogs[0].scopeLogs[0].logRecords[0].attributes =
      logs.resourceLogs[0].scopeLogs[0].logRecords[0].attributes.filter(
        (entry) => entry.key !== "faas.invocation_id",
      );
    const ray = await rowsFromPayload(payload);
    expect(ray[0].id).toBe("a64218c1ca5a88dc:0");

    logs.resourceLogs[0].scopeLogs[0].logRecords[0].attributes =
      logs.resourceLogs[0].scopeLogs[0].logRecords[0].attributes.filter(
        (entry) => entry.key !== "cloudflare.ray_id",
      );
    const hashed = await rowsFromPayload(payload);
    expect(hashed[0].id).toMatch(/^h_[0-9a-f]{32}$/);
    expect(new TextEncoder().encode(String(hashed[0].id)).byteLength).toBeLessThan(64);

    const longId = `${"a".repeat(80)}`;
    const longPayload = record({
      attributes: [{ key: "faas.invocation_id", value: { stringValue: longId } }],
    });
    const shortened = await rowsFromPayload(longPayload);
    expect(String(shortened[0].id).startsWith("h_")).toBe(true);
    expect(String(shortened[0].id).includes(longId)).toBe(false);
    expect(new TextEncoder().encode(String(shortened[0].id)).byteLength).toBeLessThan(64);
  });

  it("caps the message and filterable strings", async () => {
    const payload = record({
      body: { stringValue: "m".repeat(MESSAGE_MAX_BYTES + 500) },
      attributes: [
        { key: "faas.invocation_id", value: { stringValue: "38cf37f873b6698e5c52661b03132f47" } },
        { key: "url.path", value: { stringValue: "p".repeat(FILTERABLE_MAX_BYTES + 500) } },
      ],
    });
    const rows = await rowsFromPayload(payload);
    expect(rows[0].message).toHaveLength(MESSAGE_MAX_BYTES);
    expect(new TextEncoder().encode(String(rows[0].path)).byteLength).toBe(FILTERABLE_MAX_BYTES);
    expect(FILTERABLE_MAX_BYTES).toBeLessThan(4 * 1024);
  });

  it("writes one row per kept record", async () => {
    const payload = record();
    const resource = (payload as { resourceLogs: { scopeLogs: { logRecords: unknown[] }[] }[] }).resourceLogs[0];
    const first = resource.scopeLogs[0].logRecords[0];
    resource.scopeLogs[0].logRecords.push(structuredClone(first));
    const rows = await rowsFromPayload(payload);
    expect(rows.map((row) => row.id)).toEqual([
      "38cf37f873b6698e5c52661b03132f47:0",
      "38cf37f873b6698e5c52661b03132f47:1",
    ]);
  });
});

describe("retention filter", () => {
  it("builds timestamp < now - days", () => {
    expect(retentionDays(undefined)).toBe(30);
    expect(retentionDays("nope")).toBe(30);
    expect(retentionDays("0")).toBe(30);
    expect(retentionDays("14")).toBe(14);
    expect(retentionFilter(Date.parse("2026-12-03T03:00:00.000Z"), 30)).toEqual([
      "timestamp",
      "Lt",
      "2026-11-03T03:00:00.000Z",
    ]);
  });
});
