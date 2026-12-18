# Ansible

Static inventory of the Linux hosts on `finch-barb.ts.net`. Playbooks target the `fleet` group.

| Host | SSH user | |
| --- | --- | --- |
| `thinkcentre.finch-barb.ts.net` | `toby` | Debian 12. Passwordless sudo. Do not reboot: the disk is LUKS. |
| `se-01.finch-barb.ts.net` | `root` | Ubuntu 26.04. Package updates only. Config stays in the Puppet repo. |
| `kleipower.finch-barb.ts.net` | `pi` | Debian 12 on a Pi. Passwordless sudo. Nomad unit is `nomad-client`. |
| `pipower.finch-barb.ts.net` | `pi` | Debian 12 on a Pi, in the cellar. Passwordless sudo. Nomad unit is `nomad-client`. No power-meter USB or serial device; that stays on kleipower. HashiCorp `signed-by` path matches kleipower. No Grafana repo. |

`kleiflix`, `kleiflix-2`, `thinkboy`, personal devices, and `thinkcentre-rex` (nothing listens on port 22) are not in the inventory.

Ansible has to be installed on the machine you run this from, and that machine has to be on the tailnet. Host keys are checked. `known_hosts` had `kleipower` but not `kleipower.finch-barb.ts.net`, and Ansible will not prompt, so the full name is recorded there too.

```bash
cd ansible
ansible-playbook playbooks/check.yml
ansible-playbook playbooks/ensure.yml
ansible-playbook playbooks/ensure.yml --tags rex
```

From the repo root: `just ansible-check` and `just ansible-ensure`.

`ensure.yml` writes `/etc/docker/daemon.json` on hosts that set `docker_daemon`, then copies apt keys from `keys/`, the Rex apt source and pin, and installs `required_packages` and runs `apt-get upgrade`. thinkcentre's daemon config allows plain HTTP pulls from `zot.finch-barb.ts.net:80` and sets container DNS to `100.100.100.100` and `8.8.8.8`. A Nomad task that sets `dns_servers` keeps its own list. The daemon's own registry lookup uses the host resolver. Changing the file restarts `docker.service` and that host's containers. `--tags docker` does only that part. se-01 runs Docker, and its daemon config stays in Puppet. kleipower and pipower have no Docker. `fleet_apt_keys` is installed on every host. That list is the Rex key, `keys/rex-archive-keyring.gpg` (`E28636AC71905C6DDE40C1EDFAA6B80F641307A7`), at `/etc/apt/keyrings/rex-archive-keyring.gpg`. Each host's `apt_keys` are added to it. `files/rex.sources` points apt at `stable`, and `files/rex.pref` pins that origin at 1001 so Debian's Perl package of the same name does not win. HashiCorp is `D55C0D1AC78A8D8126CB631CFC9CA96ACA026560`. Grafana is `B53AE77BADB630A683046005963FA27710458545`. The `.asc` files are the armored keys the vendors publish. The `.gpg` files are the same keys dearmored, which is what apt reads from a binary `signed-by` path. It does not dist-upgrade or reboot. A pending reboot is printed and left alone.

The `rex` tasks set the login user's Tailscale identity from `rex_hostname`, `rex_tags`, and `rex_allow_tailnet_members`. That user is the SSH user, not the shared system user `rex`, and the system `rex.service` stays disabled. A drop-in under `~/.config/systemd/user/rex.service.d/` holds the start flags, the user unit is enabled, and linger is turned on, so a reboot brings the same server back. A server already running as that user is not restarted. `rex server tailscale on` and `rename` correct allow and the device name on a live server. Tags are applied the next time that server starts. If the login user has no server, any `rex server run` owned by someone else (except `rex`) is signed out and stopped, and the user unit is started. The first start of a new node can print a one-time Tailscale sign-in URL. No auth key is stored in this repo. `--tags rex` skips the apt upgrade.

`check.yml` does not change the hosts. It fails when `/` is over 90% full, when a `required_services` unit or the host's Nomad unit is not active, when a `required_packages` entry is missing, when `rex version` is not the Superlogical build, or when the login user's Rex server is not running with the inventory hostname, tags, and allow flag. It also fails when linger, the user-unit symlink, or the drop-in is missing. The summary includes that live state and leaves out sign-in URLs. `rex.service` is not a required system unit. Failed units, pending packages, and a reboot flag are reported. `openipmi.service` is failed on every host; none of them have IPMI hardware. Both Pis also fail `nvmf-autoconnect.service` (this kernel has no `nvme-fabrics` module) and `smartmontools.service` (no SMART disk). Those are reported and left enabled.
