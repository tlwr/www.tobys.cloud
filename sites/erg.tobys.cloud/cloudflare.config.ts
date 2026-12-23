import { defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "erg",
		compatibilityDate: "2025-04-02",
		observability: {
			enabled: true,
			issues: {
				enabled: true,
			},
			logs: {
				enabled: true,
				destinations: ["logs-ingest"],
			},
		},
		entrypoint: "src/index.ts",
		workersDev: false,
		domains: ["erg.tobys.cloud"],
		triggers: [
			triggers.fetch({
				pattern: "erg.tobys.cloud/*",
				zone: "tobys.cloud",
			}),
		],
	},
});
