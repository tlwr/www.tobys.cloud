import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "logs-ingest",
		compatibilityDate: "2026-12-03",
		workersDev: false,
		// Issues only. Do not add logs export to logs-ingest-spike; this worker is that destination.
		observability: {
			issues: {
				enabled: true,
			},
		},
		entrypoint: "src/index.ts",
		domains: ["logs-ingest.tobys.cloud"],
		placement: {
			region: "gcp:europe-west1",
		},
		triggers: [
			triggers.fetch({
				pattern: "logs-ingest.tobys.cloud/*",
				zone: "tobys.cloud",
			}),
			triggers.scheduled({
				schedule: "0 3 * * *",
			}),
		],
		env: {
			TURBOPUFFER_REGION: bindings.text("gcp-europe-west1"),
			TURBOPUFFER_NAMESPACE: bindings.text("worker-logs"),
			RETENTION_DAYS: bindings.text("30"),
			INGEST_TOKEN: bindings.secret(),
			TURBOPUFFER_API_KEY: bindings.secret(),
			LOG_BUFFER: bindings.durableObject({
				class_name: "LogBuffer",
				storage: "sqlite",
			}),
		},
	},
});
