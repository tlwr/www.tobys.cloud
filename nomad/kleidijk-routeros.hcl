# Tailscale Service for the Kleidijk RouterOS web UI at 192.168.88.1:80.
# socat binds 127.0.0.1:8080. tailscale serve publishes svc:routeros.
# Direct http://kleipower.finch-barb.ts.net:8080/ does not accept connections.
#   nomad job run nomad/kleidijk-routeros.hcl
#   curl http://routeros.finch-barb.ts.net/

job "kleidijk-routeros" {
  datacenters = ["kd"]

  constraint {
    attribute = "${attr.unique.hostname}"
    value     = "kleipower"
  }

  type = "service"

  group "servers" {
    count = 1

    task "socat" {
      driver = "raw_exec"

      template {
        destination = "local/run.sh"
        perms       = "755"
        data        = <<-EOH
#!/bin/sh
/usr/bin/tailscale serve --yes --service=svc:routeros --https=443 127.0.0.1:8080
/usr/bin/tailscale serve --yes --service=svc:routeros --tcp=80 tcp://127.0.0.1:8080
exec /usr/bin/socat "TCP-LISTEN:8080,bind=127.0.0.1,fork,reuseaddr" TCP:192.168.88.1:80
EOH
      }

      config {
        command = "/bin/sh"
        args    = ["${NOMAD_TASK_DIR}/run.sh"]
      }

      resources {
        cpu    = 50
        memory = 64
      }
    }
  }
}
