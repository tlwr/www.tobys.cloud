import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "search",
		compatibilityDate: "2026-10-30",
		workersDev: false,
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
		domains: ["search.tobys.cloud"],
		placement: {
			region: "gcp:europe-west1",
		},
		triggers: [
			triggers.fetch({
				pattern: "search.tobys.cloud/*",
				zone: "tobys.cloud",
			}),
		],
		env: {
			TURBOPUFFER_REGION: bindings.text("gcp-europe-west1"),
			TURBOPUFFER_NAMESPACE: bindings.text("tobys-cloud-documents"),
			TURBOPUFFER_API_KEY: bindings.secret(),
		},
	},
});
