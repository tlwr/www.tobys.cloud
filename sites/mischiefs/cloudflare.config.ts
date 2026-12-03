import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "mischiefs",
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
		assets: {
			notFoundHandling: "404-page",
		},
		domains: [
			"mischiefs.nl",
			"www.mischiefs.nl",
		],
		env: {
			ASSETS: bindings.assets(),
		},
	},
});
