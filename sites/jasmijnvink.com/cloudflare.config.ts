import { bindings, defineConfig, triggers } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "jasmijnvink-com",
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
		cache: {
			enabled: true,
			crossVersionCache: true,
		},
		// Default is the uncached www→apex gateway. Site caches HTML and images.
		// Workers Cache keys by path, not host, so the redirect must not share
		// the apex entrypoint.
		exports: {
			default: {
				type: "worker",
				cache: { enabled: false },
			},
			Site: {
				type: "worker",
				cache: { enabled: true },
			},
		},
		assets: {
			runWorkerFirst: true,
		},
		domains: [
			"jasmijnvink.com",
			"www.jasmijnvink.com",
		],
		triggers: [
			triggers.fetch({
				pattern: "jasmijnvink.com/*",
				zone: "jasmijnvink.com",
			}),
			triggers.fetch({
				pattern: "www.jasmijnvink.com/*",
				zone: "jasmijnvink.com",
			}),
		],
		env: {
			AUTH_ISSUER: bindings.text("https://auth.tobys.cloud"),
			PICTURES: bindings.kv({
				id: "a3cdb6a9c8f44b1b90e6a5315991a558",
			}),
			TAGS: bindings.kv({
				id: "8ea662cf4ce24b7f8a79b7b48f36eddd",
			}),
			IMAGES: bindings.r2({
				name: "jasmijnvink-com-images",
			}),
			// Same bucket as assets.tobys.cloud. Keys are jasmijn/<file>.
			FONTS: bindings.r2({
				name: "tobys-cloud-fonts",
			}),
			ASSETS: bindings.assets(),
		},
	},
});
