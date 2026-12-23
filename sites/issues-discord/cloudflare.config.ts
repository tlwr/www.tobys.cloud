import { defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "issues-discord",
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
		domains: ["issues-discord.tobys.cloud"],
		triggers: [
			triggers.fetch({
				pattern: "issues-discord.tobys.cloud/*",
				zone: "tobys.cloud",
			}),
		],
	},
});
