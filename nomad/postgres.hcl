# Postgres on thinkcentre. One cluster, a database per application.
# Listens on 127.0.0.1:5432 only. Tailscale Serve publishes svc:psql tcp:5432,
# so clients use psql.finch-barb.ts.net:5432 with sslmode=disable.
# WireGuard is the encryption. Data is /opt/nomad/docker-volumes/postgres.
# The superuser password is nomad/jobs/postgres postgres_password.
#   nomad var put nomad/jobs/postgres postgres_password=<secret>
#   nomad job run nomad/postgres.hcl
# Add an application with CREATE ROLE and CREATE DATABASE. Do not tailscale serve reset.
# R2 backups are a later job.

job "postgres" {
  datacenters = ["jvg"]

  constraint {
    attribute = "${attr.unique.hostname}"
    value     = "thinkcentre"
  }

  type = "service"

  group "servers" {
    count = 1

    task "postgres" {
      driver = "docker"

      template {
        destination = "secrets/postgres.env"
        env         = true
        data        = <<EOH
{{ with nomadVar "nomad/jobs/postgres" }}
POSTGRES_PASSWORD={{ .postgres_password }}
POSTGRES_HOST_AUTH_METHOD=scram-sha-256
POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=peer
{{ end }}
EOH
      }

      config {
        image        = "postgres:17"
        network_mode = "host"
        # 256 MiB. Nomad's shm_size is bytes. Parallel workers use /dev/shm.
        shm_size = 268435456

        args = [
          "postgres",
          "-c", "listen_addresses=127.0.0.1",
          "-c", "max_connections=40",
          "-c", "shared_buffers=128MB",
        ]

        volumes = [
          "/opt/nomad/docker-volumes/postgres:/var/lib/postgresql/data",
        ]

        dns_servers = ["100.100.100.100", "8.8.8.8"]
      }

      resources {
        cpu    = 300
        memory = 512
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
          # Service serve. Leaves the other svc:* proxies alone.
          # Do not run `tailscale serve reset` from here.
          serve() {
            tailscale serve --service=svc:psql --https=443 off || true
            tailscale serve --yes --service=svc:psql --tcp=5432 tcp://127.0.0.1:5432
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
