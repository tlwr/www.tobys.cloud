import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "assets-tobys-cloud",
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
				pattern: "assets.tobys.cloud/*",
				zone: "tobys.cloud",
			}),
		],
		env: {
			ASSETS: bindings.assets(),
			// Licensed webfonts. Not in git.
			FONTS: bindings.r2({
				name: "tobys-cloud-fonts",
			}),
		},
	},
});
