import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "expenses",
    compatibilityDate: "2025-04-02",
    observability: {
      enabled: true,
      issues: { enabled: true },
      logs: { enabled: true, destinations: ["logs-ingest"] },
    },
    entrypoint: "src/index.ts",
    workersDev: false,
    domains: ["expenses.tobys.cloud"],
    triggers: [
      triggers.fetch({
        pattern: "expenses.tobys.cloud/*",
        zone: "tobys.cloud",
      }),
    ],
    env: {
      AUTH_ISSUER: bindings.text("https://auth.tobys.cloud"),
      DB: bindings.d1({
        name: "expenses",
        id: "a554c05c-ea2f-4892-b3fe-32b92aa1490a",
      }),
    },
  },
});
