import { defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "pom",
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
		triggers: [
			triggers.fetch({
				pattern: "pom.tobys.cloud/*",
				zone: "tobys.cloud",
			}),
		],
	},
});
