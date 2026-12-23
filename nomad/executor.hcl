# Executor 2 on thinkcentre. One container, embedded PGlite, no separate database.
# Data is /opt/nomad/docker-volumes/executor, mounted at /app/data. First boot
# creates product/, encryption.key, and auth-secret.key there. Leave the
# directory empty, and do not set EXECUTOR_ENCRYPTION_KEY or BETTER_AUTH_SECRET.
# One process may open the database. Stop the job before changing the image:
#   nomad job stop -yes executor
#   nomad job run nomad/executor.hcl
# Listens on 127.0.0.1:4400. Tailscale Serve terminates TLS for svc:executor
# and proxies to that port, as https://executor.finch-barb.ts.net/.
# The service definition advertises tcp:80 and tcp:443. Do not run `tailscale serve reset`.
# SSO reads nomad/jobs/executor. The task does not start unless client_id
# and client_secret are both set. Changing them restarts the task.
#   nomad var put nomad/jobs/executor client_id=oc_executor client_secret=<secret>
# Discovery is https://auth.tobys.cloud/.well-known/openid-configuration.
# Allowed email domain is toby.codes. The redirect is
# https://executor.finch-barb.ts.net/api/auth/callback/sso.
# Provider account connect uses /api/oauth/callback on that same origin.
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
        BETTER_AUTH_URL                   = "https://executor.finch-barb.ts.net"
        EXECUTOR_APPS_ALLOW_PRIVATE_FETCH = "true"
        EXECUTOR_APPS_PLATFORM            = "true"
      }

      # Both keys must be set. Nomad denies sprig's fail, and nomadVar is empty
      # on the first render pass, so there is no else branch. Once the variable
      # is present, an empty key reads a key that is not there.
      # error_on_missing_key turns that into a render error. A missing variable
      # blocks in nomadVar, so the task does not start with SSO off.
      template {
        destination          = "secrets/sso.env"
        env                  = true
        change_mode          = "restart"
        error_on_missing_key = true
        data                 = <<-EOH
          {{ with nomadVar "nomad/jobs/executor" }}
          {{ if or (not .client_id) (not .client_secret) }}{{ .nomad_jobs_executor_requires_client_id_and_client_secret }}{{ end }}
          SSO_DISCOVERY_URL=https://auth.tobys.cloud/.well-known/openid-configuration
          SSO_CLIENT_ID={{ .client_id }}
          SSO_CLIENT_SECRET={{ .client_secret }}
          SSO_ALLOWED_DOMAINS=toby.codes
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
# Tailscale terminates TLS on 443 and forwards raw HTTP on 80.
# The service definition requires both ports. Leaves other svc:* proxies alone.
# Do not run `tailscale serve reset` from here.
serve() {
  tailscale serve --yes --service=svc:executor --https=443 127.0.0.1:4400
  tailscale serve --yes --service=svc:executor --tcp=80 tcp://127.0.0.1:4400
}
while ! serve; do
  sleep 15
done
while true; do
  sleep 3600
  serve || true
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
