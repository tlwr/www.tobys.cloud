import { bindings, defineConfig, triggers } from "cf/config";

// Indexer. Deploy with wrangler.index.toml. The request worker is cloudflare.config.ts.
export default defineConfig({
	worker: {
		name: "search-index",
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
		entrypoint: "src/indexer.ts",
		placement: {
			region: "gcp:europe-west1",
		},
		triggers: [
			triggers.scheduled({
				schedule: "0 * * * *",
			}),
		],
		env: {
			TURBOPUFFER_REGION: bindings.text("gcp-europe-west1"),
			TURBOPUFFER_NAMESPACE: bindings.text("tobys-cloud-documents"),
			POSTS: bindings.kv({
				id: "eee5ba33649d476ba1ae336acec193ce",
			}),
			TURBOPUFFER_API_KEY: bindings.secret(),
		},
	},
});
