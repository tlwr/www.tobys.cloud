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
```

From the repo root: `just ansible-check` and `just ansible-ensure`.

`ensure.yml` copies each host's `apt_keys` from `keys/`, then the Rex apt files, then installs `required_packages` and runs `apt-get upgrade`. The Rex key is `keys/rex-archive-keyring.gpg` (`E28636AC71905C6DDE40C1EDFAA6B80F641307A7`). `files/rex.sources` points apt at `stable`, and `files/rex.pref` pins that origin at 1001 so Debian's Perl package of the same name does not win. HashiCorp is `D55C0D1AC78A8D8126CB631CFC9CA96ACA026560`. Grafana is `B53AE77BADB630A683046005963FA27710458545`. The `.asc` files are the armored keys the vendors publish. The `.gpg` files are the same keys dearmored, which is what apt reads from a binary `signed-by` path. It does not dist-upgrade, reboot, enable `rex.service`, or sign a server into Tailscale. A pending reboot is printed and left alone. Signing a Rex server in is done once, by hand, on each host.

`check.yml` does not change the hosts. It fails when `/` is over 90% full, when a `required_services` unit or the host's Nomad unit is not active, when a `required_packages` entry is missing, or when `rex version` is not the Superlogical build. Those lists are in `inventory/group_vars/fleet.yml`. `rex.service` is not one of them. Failed units, pending packages, and a reboot flag are reported. `openipmi.service` is failed on every host; none of them have IPMI hardware. Both Pis also fail `nvmf-autoconnect.service` (this kernel has no `nvme-fabrics` module) and `smartmontools.service` (no SMART disk). Those are reported and left enabled.
