# Ansible

Static inventory of the Linux hosts on `finch-barb.ts.net`. Playbooks target the `fleet` group.

| Host | SSH user | |
| --- | --- | --- |
| `thinkcentre.finch-barb.ts.net` | `toby` | Debian 12. Passwordless sudo. Do not reboot: the disk is LUKS. |
| `se-01.finch-barb.ts.net` | `root` | Ubuntu 26.04. Package updates only. Config stays in the Puppet repo. |
| `kleipower.finch-barb.ts.net` | `pi` | Debian 12 on a Pi. Passwordless sudo. Nomad unit is `nomad-client`. |
| `pipower.finch-barb.ts.net` | `pi` | Commented out in the inventory. It is offline. |

`kleiflix`, `kleiflix-2`, `thinkboy`, personal devices, and `thinkcentre-rex` (nothing listens on port 22) are not in the inventory.

Ansible has to be installed on the machine you run this from, and that machine has to be on the tailnet. Host keys are checked. `known_hosts` had `kleipower` but not `kleipower.finch-barb.ts.net`, and Ansible will not prompt, so the full name is recorded there too.

```bash
cd ansible
ansible-playbook playbooks/check.yml
ansible-playbook playbooks/update.yml
```

From the repo root: `just ansible-check` and `just ansible-update`.

`update.yml` copies each host's `apt_keys` from `keys/` before `apt-get upgrade`. Those are the public signing keys. HashiCorp is `D55C0D1AC78A8D8126CB631CFC9CA96ACA026560`. Grafana is `B53AE77BADB630A683046005963FA27710458545`. The `.asc` files are the armored keys the vendors publish. The `.gpg` files are the same keys dearmored, which is what apt reads from a binary `signed-by` path. It does not dist-upgrade, and it does not reboot. A pending reboot is printed and left alone.

`check.yml` does not change the hosts. It fails when `/` is over 90% full, or when `ssh`, `tailscaled`, or Nomad is not active. Failed units, pending packages, and a reboot flag are reported. `thinkcentre` and `se-01` both have `openipmi.service` failed; neither machine has IPMI hardware.
