# Executor 2 on thinkcentre. One container, embedded PGlite, no separate database.
# Data is /opt/nomad/docker-volumes/executor, mounted at /app/data. First boot
# creates product/, encryption.key, and auth-secret.key there. Leave the
# directory empty, and do not set EXECUTOR_ENCRYPTION_KEY or BETTER_AUTH_SECRET.
# One process may open the database. Stop the job before changing the image:
#   nomad job stop -yes executor
#   nomad job run nomad/executor.hcl
# Listens on 127.0.0.1:4400. Tailscale Serve publishes svc:executor as
# http://executor.finch-barb.ts.net/. Define that service with tcp:80 and
# approve the host before opening it. Do not run `tailscale serve reset`.
# SSO reads nomad/jobs/executor. Until client_id and client_secret are both
# set, the task starts with SSO off. Filling them in restarts the task.
#   nomad var put nomad/jobs/executor client_id=oc_executor client_secret=<secret>
# Discovery is https://auth.tobys.cloud/.well-known/openid-configuration.
# Allowed email domain is toby.codes. The redirect is
# http://executor.finch-barb.ts.net/api/auth/callback/sso.
# Provider account connect uses /api/oauth/callback on that same origin.
# HTTP callbacks are allowed only for origins listed in
# EXECUTOR_URL_ALLOW_HTTP_ORIGINS.
# The image is zot. thinkcentre's Docker daemon allows plain HTTP for this name.
#   docker pull ghcr.io/usefulsoftwareco/executor-selfhost:2.0.0-beta.94
#   docker tag ghcr.io/usefulsoftwareco/executor-selfhost:2.0.0-beta.94 zot.finch-barb.ts.net:80/executor:2.0.0-beta.94
#   docker push zot.finch-barb.ts.net:80/executor:2.0.0-beta.94

job "executor" {
  datacenters = ["jvg"]

  constraint {
    attribute = "${attr.unique.hostname}"
    value     = "thinkcentre"
  }

  type = "service"

  group "servers" {
    count = 1

    task "executor" {
      driver = "docker"

      kill_timeout = "30s"

      env {
        HOST                              = "127.0.0.1"
        PORT                              = "4400"
        BETTER_AUTH_URL                   = "http://executor.finch-barb.ts.net"
        EXECUTOR_APPS_ALLOW_PRIVATE_FETCH = "true"
        EXECUTOR_APPS_PLATFORM            = "true"
        EXECUTOR_URL_ALLOW_HTTP_ORIGINS   = "[\"http://executor.finch-barb.ts.net\"]"
      }

      # Both keys must be set. A half-filled variable would fail startup,
      # because Executor requires the secret once discovery is configured.
      template {
        destination = "secrets/sso.env"
        env         = true
        change_mode = "restart"
        data        = <<-EOH
          {{ if nomadVarExists "nomad/jobs/executor" }}
          {{ with nomadVar "nomad/jobs/executor" }}
          {{ if and .client_id .client_secret }}
          SSO_DISCOVERY_URL=https://auth.tobys.cloud/.well-known/openid-configuration
          SSO_CLIENT_ID={{ .client_id }}
          SSO_CLIENT_SECRET={{ .client_secret }}
          SSO_ALLOWED_DOMAINS=toby.codes
          {{ end }}
          {{ end }}
          {{ end }}
        EOH
      }

      config {
        image        = "zot.finch-barb.ts.net:80/executor:2.0.0-beta.94"
        network_mode = "host"

        volumes = [
          "/opt/nomad/docker-volumes/executor:/app/data",
        ]

        dns_servers = ["100.100.100.100", "8.8.8.8"]
      }

      resources {
        # workerd and PGlite share this task. Upstream builds have grown past
        # a gigabyte after a day with many apps, so the limit starts high.
        cpu    = 500
        memory = 2048
      }
    }

    task "serve" {
      driver = "docker"

      template {
        destination = "local/run.sh"
        perms       = "755"
        data        = <<-EOH
#!/bin/sh
set -eu
# Plain HTTP. Tailscale is the encryption. Leaves the other svc:* proxies alone.
# Do not run `tailscale serve reset` from here.
serve() {
  tailscale serve --service=svc:executor --https=443 off || true
  tailscale serve --yes --service=svc:executor --tcp=80 tcp://127.0.0.1:4400
}
serve
while true; do
  sleep 3600
  serve
done
EOH
      }

      config {
        image        = "tailscale/tailscale:v1.104.2"
        network_mode = "host"
        entrypoint   = ["/bin/sh", "/local/run.sh"]

        volumes = [
          "local/run.sh:/local/run.sh:ro",
          "/var/run/tailscale/tailscaled.sock:/var/run/tailscale/tailscaled.sock",
        ]

        dns_servers = ["100.100.100.100", "8.8.8.8"]
      }

      resources {
        cpu    = 50
        memory = 64
      }
    }
  }
}
