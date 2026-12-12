# Restrict izLearn web access to NetBird

**Verified on 6 November 2026.** These steps apply to the Ubuntu 24.04.5 guest VM `izlearn-vm`. Its ordinary network interface is `enp1s0` (`192.168.122.56`), and its NetBird interface is `wt0` (`100.85.198.38`). The physical Ubuntu host runs other software and is **not** changed by this procedure.

## Why the guard exists

`docker-compose.server.yml` publishes the frontend as `80:80`. Docker therefore listens on every VM interface. NetBird policies control the `wt0` route, but the physical host could also reach the website directly at `http://192.168.122.56`, outside NetBird. Docker-published ports can bypass ordinary UFW rules. The guard drops web traffic entering the VM on `enp1s0` **before** Docker's port forwarding, while retaining access through `wt0`. It covers TCP **80 and 443** so the planned HTTPS listener is protected too. It does not change SSH on TCP 22 or the host's other services. [Docker port publishing](https://docs.docker.com/get-started/docker-concepts/running-containers/publishing-ports/), [nftables hook order](https://wiki.nftables.org/wiki-nftables/index.php/Netfilter_hooks).

The current Docker `ps` output still shows `0.0.0.0:80->80/tcp`. That describes the published port; the separate nftables guard controls which incoming interface may reach it. MongoDB, Redis and the backend are not published to the VM host.

## 1. Inspect the VM before applying

Run inside `izlearn-vm`:

```bash
ip -br -4 addr
ip -br -6 addr
sudo docker compose -f ~/izlearn/docker-compose.server.yml ps frontend
sudo iptables -S DOCKER-USER
sudo ufw status verbose
sudo nft --version
sudo nft list tables
sudo systemctl is-enabled nftables
```

For the verified setup, `enp1s0` had `192.168.122.56/24`, `wt0` had `100.85.198.38/16`, frontend listened on `0.0.0.0:80` and `[::]:80`, UFW was inactive, and `nftables.service` was disabled. **Adjust the interface name** in the rule if a rebuilt VM differs. Do not enable Ubuntu's default `nftables.service` for this rule: its default configuration can flush existing Docker and NetBird rules. [Ubuntu nftables documentation](https://documentation.ubuntu.com/security/security-features/network/firewall/nftables/).

## 2. Test a temporary rule

Run inside the VM:

```bash
sudo nft add table inet izlearn_web_guard
sudo nft 'add chain inet izlearn_web_guard prerouting { type filter hook prerouting priority -150; policy accept; }'
sudo nft 'add rule inet izlearn_web_guard prerouting iifname "enp1s0" tcp dport { 80, 443 } counter drop'
sudo nft list table inet izlearn_web_guard
```

The `inet` family covers IPv4 and IPv6. The `prerouting` hook sees incoming packets before Docker's destination NAT. The rule checks the **incoming interface**, so NetBird traffic arriving through `wt0` continues. This temporary rule disappears at reboot unless steps 3–4 are completed.

Test from the **physical host**:

```bash
curl -I --max-time 5 http://192.168.122.56/
```

Expected: `curl: (28) Connection timed out`.

Test from a **remote PC connected to NetBird**:

```powershell
curl.exe -I --max-time 10 http://100.85.198.38/
```

Expected: `HTTP/1.1 200 OK`. The VM's SSH connection should remain available. If NetBird web access fails unexpectedly, revert the temporary rule inside the VM:

```bash
sudo nft delete table inet izlearn_web_guard
```

## 3. Save the rule in its own file

After the temporary tests pass, run inside the VM:

```bash
sudo install -d -m 755 /etc/nftables.d
sudo tee /etc/nftables.d/izlearn-web-guard.nft >/dev/null <<'EOF'
destroy table inet izlearn_web_guard
table inet izlearn_web_guard {
    chain prerouting {
        type filter hook prerouting priority -150; policy accept;
        iifname "enp1s0" tcp dport { 80, 443 } counter drop
    }
}
EOF
sudo nft -c -f /etc/nftables.d/izlearn-web-guard.nft
```

The check should exit without output or error. `destroy table` makes a later load replace only this table, leaving Docker and NetBird tables alone. It also succeeds when the table is absent during boot. [nft command reference](https://netfilter.org/projects/nftables/manpage.html).

## 4. Load the guard before Docker at boot

Confirm `command -v nft` returns `/usr/sbin/nft`; use the actual path in the service if it differs. Then:

```bash
sudo tee /etc/systemd/system/izlearn-web-guard.service >/dev/null <<'EOF'
[Unit]
Description=Restrict izLearn web access to NetBird
After=local-fs.target
Before=docker.service

[Service]
Type=oneshot
ExecStart=/usr/sbin/nft -f /etc/nftables.d/izlearn-web-guard.nft
RemainAfterExit=yes

[Install]
RequiredBy=docker.service
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now izlearn-web-guard.service
sudo systemctl status izlearn-web-guard.service --no-pager
sudo nft list table inet izlearn_web_guard
```

Expect `active (exited)` and `status=0/SUCCESS`. Enabling creates a `docker.service.requires/izlearn-web-guard.service` link. On future boots Docker waits for the guard; if it fails to load, Docker does not start the izLearn containers. SSH remains separate so the VM can be repaired. Starting this service does not restart the currently running containers.

Repeat the host timeout and remote NetBird `200 OK` tests. Check the rule's `counter packets` afterward; it should increase when the physical host attempts access.

## 5. Verify after a VM reboot

Reboot **only the VM** from its own shell with `sudo reboot`. Reconnect from the physical host using `ssh isazi@192.168.122.56`. Then, inside the VM:

```bash
sudo systemctl status izlearn-web-guard.service --no-pager
sudo nft list table inet izlearn_web_guard
sudo docker compose -f ~/izlearn/docker-compose.server.yml ps
```

The verified reboot showed the guard `active (exited)`, all four containers up, and MongoDB and Redis healthy. The nft counter reset to zero at reboot, as expected. The physical host's HTTP request timed out again, and the remote NetBird HTTP request returned `200 OK`.

When HTTPS is enabled, repeat both tests on **TCP 443** as well: the physical host's `https://192.168.122.56/` connection should time out, and a NetBird client should reach `https://izlearn.internal.company.com/` with a valid certificate. Do not disable the guard when adding the HTTPS Compose overlay.

## Operations and recovery

- After changing VM networking, interface names, Docker port mappings, or adding another VM network interface, review and retest this rule. It specifically matches `enp1s0` and TCP 80/443.
- Keep NetBird access policies in place. This VM guard blocks the alternate VM-network path; NetBird policy decides which peers can use `wt0`.
- If Docker fails after a reboot, inspect `sudo systemctl status izlearn-web-guard.service --no-pager`, `sudo journalctl -u izlearn-web-guard.service -b --no-pager`, and `sudo nft -c -f /etc/nftables.d/izlearn-web-guard.nft`. Fix the rule file, then start the guard and Docker.
- To roll back **only if necessary**, run `sudo systemctl disable izlearn-web-guard.service` and `sudo nft delete table inet izlearn_web_guard`. The website will again be reachable through the VM network; reapply a restriction before normal use.
- These two files live in the VM's `/etc` directory. The website's in-app backup does not include them. Include them in protected VM configuration backups or reapply this procedure after rebuilding the VM.
