# Node exporter on every Nomad client. The exec driver chroots the task and
# bind-mounts host /bin and /usr, which is where the packaged binary lives.
# There is no tailscale address attribute (unique.network.ip-address is the
# LAN or public address), so the script reads tailscale0. An empty address
# exits rather than listening on every interface. Alloy scrapes the MagicDNS
# name on port 9100.
#   nomad job run nomad/prometheus-node-exporter.hcl

job "prometheus-node-exporter" {
  datacenters = ["jvg", "kd", "se"]

  type = "system"

  group "servers" {
    task "exporter" {
      driver = "exec"

      template {
        destination = "local/run.sh"
        perms       = "755"
        data        = <<-EOH
#!/bin/sh
ip="{{ sockaddr "GetInterfaceIP \"tailscale0\"" }}"
test -n "$ip" || exit 1
bin=/usr/bin/prometheus-node-exporter
if [ ! -x "$bin" ]; then
  bin=/usr/local/bin/prometheus-node-exporter
fi
if [ ! -x "$bin" ]; then
  echo "prometheus-node-exporter is not in the chroot" >&2
  exit 1
fi
exec "$bin" \
  --collector.disable-defaults \
  --collector.loadavg \
  --collector.meminfo \
  --collector.netdev \
  --web.disable-exporter-metrics \
  --web.listen-address="${ip}:9100"
EOH
      }

      config {
        command = "/bin/sh"
        args    = ["/local/run.sh"]
      }

      resources {
        cpu    = 100
        memory = 128
      }
    }
  }
}
