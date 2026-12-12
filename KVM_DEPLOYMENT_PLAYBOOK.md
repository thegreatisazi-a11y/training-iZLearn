# izLearn on Ubuntu KVM: deployment and recovery playbook

**Recorded state:** initial installation on 1 November 2026; NetBird/HTTPS preparation updated 6 November 2026; HTTPS deployment/update correction recorded 24 November 2026. This is the procedure used for the Ubuntu 24.04.5 physical host and the `izlearn-vm` KVM guest. It complements [SERVER.md](SERVER.md), whose VM instructions target Hyper-V. Commands here are for an operator to run; they are not an unattended installation script.

## 1. Where everything runs

| Place | Purpose | How to reach it |
| --- | --- | --- |
| Windows administrator PC | SSH client and browser | Start PowerShell locally. |
| Physical host, `isazi-ubuntu-server` | Ubuntu 24.04.5, Cockpit, libvirt/KVM, existing software, existing Nginx and NetBird peer | From Windows: `ssh isazi@<HOST_LAN_IP>`; use the machine's local console if its network is down. |
| Cockpit on physical host | Manage the host and `izlearn-vm` | Open the SSH tunnel below, then browse to `https://localhost:19090` on Windows. |
| KVM guest, `izlearn` | Ubuntu 24.04.5, Docker, izLearn, MongoDB, Redis, local uploads and backups | From the physical host: `ssh isazi@192.168.122.56`; or use Cockpit **Virtual Machines → izlearn-vm → VNC console**. |
| izLearn in the guest | Website and `/api`; frontend Nginx serves both on guest port 80 | On the guest: `http://127.0.0.1`; from Windows use the separate website tunnel below. |
| Self-hosted NetBird | Remote private networking | The physical host, `izlearn-vm`, and an outside Windows PC are peers. The website is reachable over HTTPS through NetBird. An update initially removed the HTTPS listener; recreating the frontend with both Compose files restored access. Restricted 40-user access still needs review. |

Replace example usernames, addresses and domains for another installation. The `192.168.122.56` address belongs to this VM's libvirt `default` NAT network. It is **not** the physical host's LAN address or a public address.

### Administrator tunnels from Windows

```powershell
# Opens a secure path to Cockpit. Keep this PowerShell window open while using Cockpit.
ssh -o ExitOnForwardFailure=yes -N -L 127.0.0.1:19090:127.0.0.1:9090 isazi@<HOST_LAN_IP>
# Browser on Windows: https://localhost:19090
```

```powershell
# Opens a private test path to the website. Use a second PowerShell window.
ssh -o ExitOnForwardFailure=yes -N -L 127.0.0.1:18080:192.168.122.56:80 isazi@<HOST_LAN_IP>
# Browser on Windows: http://localhost:18080
```

`-N` intentionally leaves no shell prompt. Closing the PowerShell window closes that tunnel; it does **not** stop Cockpit, the VM or the website. Cockpit's own HTTPS certificate initially caused a browser trust warning. The team accessed it only over the verified SSH tunnel and did not change to HTTP. Port 9090 is bound to host loopback and must not be router-forwarded.

## 2. Completed installation, in order

### 2.1 Inspect the physical host — one-time sizing check

The host has an i5-6500T (4 logical CPUs, VT-x), 15 GiB RAM plus 4 GiB swap, and a 238.5 GiB SSD. Other software also runs there. We allocated **2 vCPUs and 8 GiB** to izLearn, retaining host capacity for that software. Verify before creating or resizing anything:

```bash
lscpu | grep -E 'Architecture:|Model name:|CPU\(s\):|Virtualization:'
free -h
lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINTS
df -h /
sudo pvs
sudo vgs
sudo lvs
systemd-detect-virt
ls -l /dev/kvm
kvm-ok
```

`systemd-detect-virt` returned `none`; `kvm-ok` reported that acceleration can be used. The initial host root LV was 100 GiB and the volume group had 135.42 GiB free. We **did not resize the host root filesystem**, because the other software's backup status was unknown.

### 2.2 Install and verify KVM/Cockpit — one-time host setup

On a fresh Ubuntu host, install the required packages, then check the actual services and networks:

```bash
sudo apt update
sudo apt install -y qemu-kvm libvirt-daemon-system libvirt-clients virtinst cpu-checker cockpit cockpit-machines
sudo systemctl enable --now cockpit.socket
sudo virsh -c qemu:///system list --all
sudo virsh -c qemu:///system net-list --all
sudo systemctl status cockpit.socket --no-pager
```

On this host, libvirt's `default` NAT network was active and set to autostart. Cockpit showed **Virtual Machines** in its menu. Log in to Cockpit with a normal Ubuntu account that has sudo rights. `sudo` access is separate from knowing or enabling a root login password. If a host administrator must grant sudo membership, run `sudo usermod -aG sudo <username>` as an already privileged account and have that user log out and in again.

Cockpit was restricted to `127.0.0.1:9090`. To reproduce that on a new host, while SSH and local-console recovery are available:

```bash
sudo mkdir -p /etc/systemd/system/cockpit.socket.d
printf '%s\n' '[Socket]' 'ListenStream=' 'ListenStream=127.0.0.1:9090' | sudo tee /etc/systemd/system/cockpit.socket.d/listen.conf
sudo systemctl daemon-reload
sudo systemctl restart cockpit.socket
sudo ss -ltnp | grep ':9090'
```

The expected listener is `127.0.0.1:9090`; `<HOST_LAN_IP>:9090` should fail. The Windows SSH tunnel provides browser access. Cockpit documents [socket address overrides](https://cockpit-project.org/guide/195/listen.html).

### 2.3 Make a dedicated VM storage area — **one-time, destructive if pointed at the wrong LV**

We used 110 GiB of previously **unallocated** space in `ubuntu-vg`, leaving about 25.42 GiB unallocated. Confirm the VG and target names with `pvs`, `vgs`, and `lvs` before executing any creation or formatting command. The resulting mount and pool are `/var/lib/libvirt/izlearn-vms` and `izlearn-vms`.

```bash
sudo lvcreate -L 110G -n izlearn-vms ubuntu-vg
sudo mkfs.ext4 /dev/ubuntu-vg/izlearn-vms
sudo mkdir -p /var/lib/libvirt/izlearn-vms
sudo blkid /dev/ubuntu-vg/izlearn-vms
```

Add its **actual** UUID to `/etc/fstab` (example format below), then mount and verify. Do not reuse an example UUID or format an existing LV.

```text
UUID=<ACTUAL_UUID> /var/lib/libvirt/izlearn-vms ext4 defaults,nosuid,nodev,noexec 0 2
```

```bash
sudo mount -a
findmnt /var/lib/libvirt/izlearn-vms
df -h /var/lib/libvirt/izlearn-vms
sudo virsh -c qemu:///system pool-define-as izlearn-vms dir --target /var/lib/libvirt/izlearn-vms
sudo virsh -c qemu:///system pool-start izlearn-vms
sudo virsh -c qemu:///system pool-autostart izlearn-vms
sudo virsh -c qemu:///system pool-list --all
```

The verified pool was active and autostarted, with about **103 GiB available** before the VM image was populated. Recreating the LV, filesystem or pool on the working host is **not** a routine step.

### 2.4 Prepare installation media and VM — one-time

Download the Ubuntu **24.04.5 Server** ISO to the physical host's `/var/lib/libvirt/boot/`, and verify it against the matching official `SHA256SUMS`. For example, use files from the same [Ubuntu 24.04 release directory](https://releases.ubuntu.com/24.04/):

```bash
sudo wget -O /var/lib/libvirt/boot/ubuntu-24.04.5-live-server-amd64.iso https://releases.ubuntu.com/24.04/ubuntu-24.04.5-live-server-amd64.iso
sudo wget -O /var/lib/libvirt/boot/SHA256SUMS https://releases.ubuntu.com/24.04/SHA256SUMS
cd /var/lib/libvirt/boot
sha256sum -c SHA256SUMS --ignore-missing
```

The ISO line reported **OK**. In Cockpit, create the VM on the **System** connection, using local ISO media, Ubuntu 24.04 LTS, **2 vCPUs** with host passthrough, **8 GiB RAM**, BIOS firmware and the active `default` NAT network. The virtual disk is a **90 GiB qcow2 file inside the `izlearn-vms` pool**; the final path was `/var/lib/libvirt/izlearn-vms/izlearn-vm.qcow2`. The disk was created as a pool volume and then selected as an **existing volume** in Cockpit:

```bash
sudo virsh -c qemu:///system vol-create-as izlearn-vms izlearn-vm.qcow2 90G --format qcow2
sudo virsh -c qemu:///system vol-info izlearn-vm.qcow2 --pool izlearn-vms
```

Cockpit's **Create new qcow2 volume** choice can target its default storage location, so verify the final **Disks → Source** path before installation. In the VM's boot-order editor, enable and move the ISO CD-ROM **above** the qcow2 disk for installation. The VM must be shut off to edit boot order.

### 2.5 Install the guest OS — one-time

In the VM's VNC console, select **Try or Install Ubuntu Server**, then:

1. English; standard **Ubuntu Server**; third-party drivers unchecked.
2. Normal keyboard layout; DHCP on the VM's virtual NIC; proxy blank; default Ubuntu mirror.
3. **Use an entire disk**: confirm it is **`/dev/vda`, 90.000G**, the VM's virtual disk. We unchecked **Set up this disk as an LVM group**, resulting in an ext4 `/` of about 89.997 GiB. Confirm the final summary mentions only `/dev/vda` before approving disk writes.
4. Create the guest hostname `izlearn`, a guest administrator username and a private password. These are **Ubuntu VM credentials**, separate from izLearn website credentials.
5. Select **Install OpenSSH server**. Password authentication was enabled initially because no SSH key was imported. Skip optional featured snaps.
6. Wait for **Installation complete!**, select **Reboot Now**, eject the ISO from Cockpit's CD-ROM when prompted, and confirm that normal boots use the qcow2 disk. Enable VM **Autostart** after installation.

Successful guest login showed `Ubuntu 24.04.5 LTS izlearn tty1`. Inside the VM we checked `hostname -I`, `systemctl is-active ssh`, `df -h /` and `free -h`; root had roughly 77 GiB available and guest RAM roughly 7.4 GiB available. On Ubuntu 24.04, check `systemctl is-active ssh.socket` and `sudo ss -ltnp | grep ':22 '` before interpreting an `inactive` `ssh.service`; socket activation may still be listening.

### 2.6 Make the VM address stable — one-time host setup

The VM's MAC was `52:54:00:15:be:79`. Libvirt issued it `192.168.122.56/24`. The host saved a DHCP reservation without restarting the NAT network:

```bash
sudo virsh -c qemu:///system domiflist izlearn-vm
sudo virsh -c qemu:///system net-dhcp-leases default
sudo virsh -c qemu:///system net-update default add ip-dhcp-host "<host mac='52:54:00:15:be:79' name='izlearn' ip='192.168.122.56'/>" --live --config
sudo virsh -c qemu:///system net-dumpxml default | grep '52:54:00:15:be:79'
```

For a different VM, use **its** MAC and an unused IP in its libvirt network. The host successfully reached the guest with `ssh isazi@192.168.122.56`. Libvirt documents [DHCP reservations on virtual NAT networks](https://wiki.libvirt.org/Networking).

### 2.7 Update Ubuntu and install Docker **inside the VM** — one-time

```bash
sudo apt update
sudo apt upgrade
# Only if Ubuntu reports a reboot is required; then reconnect from the host.
sudo reboot
```

We installed Docker Engine plus Compose plugin from [Docker's official Ubuntu repository](https://docs.docker.com/engine/install/ubuntu/), not with Docker Desktop:

```bash
sudo apt install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
printf '%s\n' 'Types: deb' 'URIs: https://download.docker.com/linux/ubuntu' 'Suites: noble' 'Components: stable' 'Architectures: amd64' 'Signed-By: /etc/apt/keyrings/docker.asc' | sudo tee /etc/apt/sources.list.d/docker.sources
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl is-active docker
sudo docker compose version
sudo docker run --rm hello-world
```

Docker reported `active`, Compose ran, and `hello-world` printed its success message. Use `sudo docker` for administration; Docker group membership grants extensive host privileges and was not needed.

### 2.8 Put code and private configuration on the VM — one-time first deployment

The project was cloned from GitHub to `~/izlearn` by the operator. The repository was made public for that clone; arrange a deploy key before making it private again, so future updates still work. Confirm the GitHub copy contains the desired release before cloning. Do not put `.env`, passwords, backups or uploaded files in the repository.

```bash
git --version
git clone https://github.com/<OWNER>/<REPOSITORY>.git ~/izlearn
cd ~/izlearn
ls -l docker-compose.server.yml .env.server.example backend/Dockerfile frontend/Dockerfile
cp .env.server.example .env
chmod 600 .env
openssl rand -hex 48
openssl rand -hex 48
nano .env
```

The two random outputs are separate `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` values; keep them private. For this **fresh database**, use:

```ini
STORAGE_DRIVER=local
BACKUP_STORAGE_DRIVER=local
FRONTEND_ORIGIN=http://localhost:18080
SEED_ADMIN_USERNAME=admin
SEED_ADMIN_PASSWORD=<NEW_UNIQUE_PASSWORD_AT_LEAST_12_CHARACTERS>
SEED_ADMIN_EMAIL=<ADMIN_EMAIL>
JWT_ACCESS_SECRET=<FIRST_RANDOM_VALUE>
JWT_REFRESH_SECRET=<SECOND_RANDOM_VALUE>
```

Use real values, without angle brackets. `DATABASE_URL` defaults to the internal `mongo` replica set; Redis is internal too. The initially chosen `FRONTEND_ORIGIN` is the Windows test tunnel URL. It must be changed or expanded to the actual NetBird website origin when that is ready. Validate without printing secrets:

```bash
sudo docker compose -f docker-compose.server.yml config -q
```

The first izLearn **System Administrator / Super Admin** has username `SEED_ADMIN_USERNAME` (default `admin`), password `SEED_ADMIN_PASSWORD`, and email `SEED_ADMIN_EMAIL`. The bootstrap code also initially sets the e-signature password to that same password. Clearing `.env` later does not reset either account password. Change the e-signature password in the website after first login.

### 2.9 Build and initialize the fresh stack — **bootstrap is one-time per new database**

Inside `~/izlearn` in the VM, run sequentially and stop at the first failure:

```bash
sudo docker compose -f docker-compose.server.yml build
sudo docker compose -f docker-compose.server.yml up -d mongo redis
sudo docker compose -f docker-compose.server.yml ps
sudo docker compose -f docker-compose.server.yml run --rm backend npx prisma db push --skip-generate
sudo docker compose -f docker-compose.server.yml run --rm backend npm run setup:bootstrap
sudo docker compose -f docker-compose.server.yml run --rm backend npm run setup:release
sudo docker compose -f docker-compose.server.yml run --rm backend npm run setup:audit
```

MongoDB and Redis both reported **healthy**. The first build is large because the backend image contains Chromium, LibreOffice and MongoDB tools; 2 vCPUs make it slower. `db push` initializes the Prisma Mongo schema/indexes. `setup:bootstrap` creates baseline roles/config and the first admin. `setup:release` applies versioned, idempotent release data changes. `setup:audit` checks role identity and assignment without changing data. **Do not rerun bootstrap as part of normal startup or upgrades**; do not use it to reset the admin password.

After successful bootstrap, edit `.env` so `SEED_ADMIN_PASSWORD=` is empty. Then:

```bash
sudo docker compose -f docker-compose.server.yml config -q
sudo docker compose -f docker-compose.server.yml up -d backend frontend
sudo docker compose -f docker-compose.server.yml ps
curl -fsS http://127.0.0.1/api/health
```

All four containers were **Up**, Mongo and Redis healthy. `/api/health` reported `status: ok` with database, Redis and audit checks true. From Windows, the `18080` tunnel opened the login page and the dashboard worked. The containers use persistent Docker volumes named for Mongo, Redis, uploads and backups. The guest's frontend publishes port 80 **inside the VM's NAT network**; Mongo, Redis and backend ports are not published to the guest host.

### 2.10 Persistence and backup checks — performed; restore drill pending

A test record and PDF survived a **VM reboot**. A manual backup from the website's **Backup & Restore** page succeeded. The backup bundle includes the application MongoDB database and local uploads; it does **not** include `.env`, Docker Compose files, the VM image, NetBird/DNS/TLS settings, or Redis queue state. See [RESTORE.md](RESTORE.md) for exact contents and controlled restore procedure.

Download/copy backup bundles to **another physical device or location**. The current `backups` Docker volume is on the same VM and physical SSD as the live data; it cannot recover from SSD loss. Keep a protected recovery copy of `.env` and deployment settings separately. Verification and a **test restore to a disposable environment** are still required before relying on disaster recovery. Automatic pruning is not implemented; monitor disk usage and define retention.

## 3. One-time steps versus ongoing steps

| One-time for this host/VM/database | Repeat when needed |
| --- | --- |
| Enable VT-x/KVM, install Cockpit/libvirt, restrict Cockpit to loopback, create and mount host LV/pool, verify ISO, create 90 GiB VM, install Ubuntu, enable VM autostart, reserve guest DHCP address | Check host/guest disk and memory, patch Ubuntu, renew certificates, test SSH/Cockpit access, inspect host NIC stability |
| Install Docker/Compose in guest, clone code, create `.env` and JWT secrets | Build new images from reviewed code; keep dependencies, OS and Docker updated |
| `prisma db push` for the first empty database; `setup:bootstrap` creates the first admin; initial `setup:release` | Before releases: verified backup, schema sync if changed, role audit, release migrations, restart app, smoke test. Never rerun bootstrap as a routine step. |
| Save NetBird group/policy and website DNS/TLS/proxy configuration once designed | Review access policies and user access, backup/verify on schedule, restore drill, disk monitoring |

For later restarts, Docker's `restart: unless-stopped` policy brings the app containers back when Docker starts. Use the HTTPS routine commands below to check container status and health inside the guest. A **host reboot** also needs the libvirt pool and VM autostart settings; because other software runs on the host, coordinate any host reboot with its owner.

For later application releases, preserve the deployed release identifier, take and verify a backup, stop writes, update reviewed code, build, apply any schema/release steps specified for that release, audit, then start and smoke-test. Schema sync and release migration are **not** automatic at backend startup. Do not use `docker compose down -v`: `-v` removes the named data volumes.

**The current deployment uses HTTPS. Always include both `-f docker-compose.server.yml -f docker-compose.server.https.yml` in subsequent deployment commands.** Using only the base file can recreate the frontend with HTTP port 80 only, removing port 443 and the TLS configuration. The initial-installation commands above record the earlier HTTP setup; the routine and release commands below use the current HTTPS setup. See [NETBIRD_HTTPS.md](NETBIRD_HTTPS.md).

### Routine command map

Run these on the **physical host** to inspect or control the VM. `shutdown` requests a graceful guest shutdown; wait for `shut off` before changing VM hardware or boot order. `start` boots it. Check autostart before relying on recovery after a host reboot.

```bash
sudo virsh -c qemu:///system domstate izlearn-vm
sudo virsh -c qemu:///system dominfo izlearn-vm
sudo virsh -c qemu:///system net-dhcp-leases default
sudo virsh -c qemu:///system autostart izlearn-vm
sudo virsh -c qemu:///system shutdown izlearn-vm
sudo virsh -c qemu:///system start izlearn-vm
```

The `autostart` command **enables** it, so use `dominfo` alone when only checking. On the **VM**, inspect the stack and disk; use the last command only when you intend to start stopped containers. Replace `izlearn.internal.company.com` below with your actual certificate hostname. `--resolve` checks HTTPS locally while preserving hostname/certificate verification; do not add `-k` for routine verification:

```bash
cd ~/izlearn
sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml ps
sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml logs --tail=100 backend frontend mongo redis
curl --fail --show-error --silent \
     --resolve izlearn.internal.company.com:443:127.0.0.1 \
     https://izlearn.internal.company.com/api/health
df -h /
sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml up -d
```

Cockpit is the web **management console**, opened through the Windows `19090` SSH tunnel; it is not the izLearn login page. The website is opened through the separate `18080` tunnel until the NetBird URL is configured. The VM's VNC console is available under Cockpit **Virtual Machines → izlearn-vm → Console**, including when guest SSH is unavailable.

### Deploy an updated GitHub release to the running VM — repeat for each release

These commands are for **you to run inside the VM**, after you have pushed and reviewed the intended changes on GitHub. Connect first from the physical host with `ssh isazi@192.168.122.56`. The examples assume the deployment branch is `main`; substitute your actual branch if different. Schedule a short maintenance window if users are active. A Git push by itself does **not** update the running containers. These commands assume HTTPS is already installed, with certificates in `/etc/ssl/izlearn`. Keep both Compose files in every command, including the final `up`. Replace the example HTTPS hostname with your actual certificate hostname before the health check.

1. **Record and protect the current state while the existing site still works.** In the website's **Backup & Restore** page, create a complete backup, wait for its job to succeed, verify the bundle, and copy it to storage **off this physical server**. Record the current deployed Git commit and keep a protected copy of `.env` and any host Nginx/TLS configuration. The website backup does not contain code or secrets. Avoid user writes during the backup because Mongo and files are copied sequentially.

   ```bash
   cd ~/izlearn
   git status --short
   git branch --show-current
   git rev-parse HEAD
   sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml ps
   ```

   If `git status --short` lists local changes, inspect them before pulling; do not discard or overwrite them blindly. Do not print `.env` or copy it to GitHub.

2. **Fetch and review the intended release.** If the GitHub repository has become private, first configure a **read-only deploy key** or another approved noninteractive credential for this VM. `git pull` will otherwise fail when the VM no longer has access. Check any release notes for new `.env` values, Docker/Compose changes, schema changes and special migration instructions.

   ```bash
   git fetch origin main
   git log --oneline HEAD..origin/main
   git pull --ff-only origin main
   git rev-parse HEAD
   sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml config -q
   ```

   `--ff-only` refuses a divergent checkout instead of silently creating a merge commit on the server. If a new commit changes `.env.server.example`, compare it with your **private** `.env` and add only the settings this release requires. The `.env` file is Git-ignored and survives a normal pull. Optionally set `APP_VERSION` in `.env` to the deployed commit or release tag so the next backup manifest identifies it. Keep the same `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` unless an intentional rotation is planned; changing them invalidates existing sessions.

3. **Build while the old application is still serving.** This builds updated backend and frontend images; it does not replace the running containers or reset the database. A build failure here leaves the old application running.

   ```bash
   sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml build backend frontend
   ```

4. **Apply any release setup in the maintenance window.** Stop the website and API so no training records or uploaded files change while the update runs. Keep Mongo and Redis running. For a release that changes `backend/prisma/schema.prisma`, run the schema command after reviewing the specific change and the verified backup; otherwise skip that line. `prisma db push` is a schema synchronization step, **not** a substitute for a reviewed data migration. Run the release command for versioned data/permission changes, and check roles before and after.

   ```bash
   sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml stop frontend backend
   sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml run --rm backend npm run setup:audit
   # Only when this release changes the Prisma schema:
   sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml run --rm backend npx prisma db push --skip-generate
   sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml run --rm backend npm run setup:release
   sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml run --rm backend npm run setup:audit
   ```

   Stop if any command fails. **Do not run `setup:bootstrap` again** on the existing database. Do not use `docker compose down -v`; it removes persistent volumes. If this release changes Mongo/Redis images, Compose topology, storage configuration, or authentication, follow its specific migration procedure instead of assuming the generic commands above cover it.

5. **Start and verify the new application.** The existing Mongo, Redis, upload and backup volumes stay attached. Wait for the backend to start and the health check to succeed before announcing the site is available.

   ```bash
   sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml up -d backend frontend
   sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml ps
   sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml logs --tail=100 backend frontend
   curl --fail --show-error --silent \
        --resolve izlearn.internal.company.com:443:127.0.0.1 \
        https://izlearn.internal.company.com/api/health
   ```

   Confirm `ps` lists the frontend publication for **443**, the HTTPS health response reports `status: ok`, and the database and Redis checks pass. If port 443 is absent, do not treat a successful HTTP response as deployment success. From an authorised NetBird-connected device outside the office, open the **actual HTTPS company URL**, sign in, and check an existing course, a PDF, roles/permissions and the feature changed by this release. Make a note of the deployed commit and the backup used for this release.

**If deployment fails:** a failure before step 4 leaves the previous containers serving; correct the build/configuration issue before stopping them. A failure during schema or release setup can leave partially changed data. Keep the site in maintenance, inspect the error and compare it with the recorded release instructions; do not blindly restart old code against changed data or rerun commands until the failure is understood. For an incompatible data change, recover the matching previous code **and** its verified pre-release Mongo/files backup using the controlled procedure in [RESTORE.md](RESTORE.md), then recheck representative records. A routine container restart or Git checkout alone is not a data rollback.

## 4. Troubleshooting: issues actually encountered

| Symptom | Finding and action |
| --- | --- |
| `sudo`/`usermod: Permission denied`, cannot lock `/etc/passwd` | The shell was not privileged. Use `sudo usermod -aG sudo <username>` from an account that already has sudo rights, then log out/in. Root login is not required for Cockpit. |
| Browser says Cockpit's connection is not private | Cockpit's initial certificate is locally generated. Confirm the SSH destination is the correct host, use `https://localhost:19090` through the SSH tunnel and retain HTTPS. Do not forward 9090 from the router. |
| SSH tunnel says `bind [127.0.0.1]:9090: Address already in use` | Local port 9090 was occupied (or the tunnel was started on the wrong computer). Run it in **Windows PowerShell** with local port **19090**, and use the host's LAN IP rather than a name resolving to `127.0.1.1`. `ExitOnForwardFailure=yes` makes a failed tunnel obvious. |
| `ssh: connect to host ... port 22: Connection timed out` | Check host power, correct LAN IP (`hostname -I` on local console), `Test-NetConnection <HOST_LAN_IP> -Port 22` on Windows, and host SSH service. Host kernel logs showed physical NIC `r8169 ... Link is Down/Up` events during this incident. Inspect cable, switch port and link stability before 40-user use; the precise physical cause was not established. |
| VM creation picked `lost+found` or default disk location | Choose/create the dedicated `izlearn-vms` pool volume. Verify VM **Disks → Source** is `/var/lib/libvirt/izlearn-vms/izlearn-vm.qcow2` and capacity is 90 GiB before installing. |
| VNC says `Display output is not active`; serial console is blank | The VM was running with a `virtio` video model. On this installation, changing only the stopped VM's `<video><model type='virtio'.../>` to `type='vga'` in `sudo env EDITOR=nano virsh -c qemu:///system edit izlearn-vm` restored VNC output. Request `virsh shutdown`; if an unfinished installer will not respond, `virsh destroy izlearn-vm` is a **hard power-off** of that VM only and loses unsaved installer progress. [Cockpit issue discussion](https://github.com/cockpit-project/cockpit-machines/discussions/1670). |
| VM showed `8.1 / 8 GiB` in red, while host had 6 GiB available | Cockpit showed the QEMU process footprint (guest allocation plus VM/video overhead), not confirmed application memory use inside Ubuntu. Check `free -h` **inside guest** and on host, plus kernel OOM logs, before changing VM RAM. |
| After the interrupted installation, VM booted to `localhost.localdomain login:` | Boot-order editor revealed that only the qcow2 disk was enabled; the ISO CD-ROM was unchecked. With VM shut off, enable ISO and move it above disk, boot the installer and finish installation. After completion, eject ISO and boot from disk. |
| VNC text fields appeared to jump on typed letters | Click inside the field and use Enter/Tab deliberately. If VNC key mapping remains unusable, Ubuntu's installer Help menu (F1) provides [installer-over-SSH](https://discourse.ubuntu.com/t/how-to-operate-the-server-installer/16689); never share the temporary password. The exact cause of this one-off keyboard behavior was not proven. |
| `ssh` to guest warns **REMOTE HOST IDENTIFICATION HAS CHANGED** | Reinstalling the guest regenerated SSH host keys at the same `192.168.122.56` address. Verify the ED25519 fingerprint in the VM console with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. Only if it exactly matches SSH's reported key, remove that IP's old record on the physical host with `ssh-keygen -f /home/isazi/.ssh/known_hosts -R 192.168.122.56`, reconnect and accept the verified key. |
| `docker-ce` and Compose plugin had **no installation candidate** | `/etc/apt/sources.list.d/docker.sources` did not exist. Create the Docker source file and signing key as in §2.7, run `sudo apt update`, then confirm `apt-cache policy docker-ce` has a Candidate. |
| Bootstrap rejected `SEED_ADMIN_PASSWORD` | The password was empty, short or still started with the template's `REPLACE-WITH`. Put a unique 12+ character password in the guest's `.env`, then rerun **only** `setup:bootstrap`. The validation happened before admin creation. Keep the password private and clear it from `.env` after success. |
| Website says **site can’t be reached** immediately after an otherwise successful update | Encountered after the update used only `docker-compose.server.yml`: the frontend was recreated without HTTPS port 443 and its TLS mounts. In the VM run `sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml up -d backend frontend`, confirm `ps` shows port 443, then test HTTPS health and the actual company URL. This preserves the data volumes. If it still fails, inspect backend/frontend logs and NetBird/DNS connectivity; do not reset the database. |
| Windows `mongodump` was not found during an earlier Atlas backup | MongoDB Database Tools were not on `PATH`; using the verified `mongodump.exe` with its full path worked. This Atlas archive was **not** imported: the VM was started with a fresh DB. The server backend image already contains MongoDB Database Tools for its in-app backups. |
| Render backup previously failed with `EACCES: mkdir '/app/backups'` or `spawn mongodump ENOENT` | Those were cloud-runtime filesystem/tooling problems. This KVM backend image includes `mongodump`, has a persistent backups volume, and a manual in-app backup succeeded. It still needs off-host copying and a restore drill. |

## 5. Common issues not encountered here

| Symptom | First check / safe response |
| --- | --- |
| `/dev/kvm` absent or `kvm-ok` fails | Check VT-x/AMD-V in firmware, host virtualization state and KVM packages before creating a VM. |
| Cockpit 9090 or SSH 22 unreachable after firewall change | Use the physical console. Check the host IP, `ss -ltnp` and firewall policy; retain SSH access before enabling or changing UFW. Cockpit should remain loopback-only. |
| VM has no internet, `apt`/Docker pulls fail | Check libvirt `default` network state, guest DHCP/default route/DNS, host internet and outbound firewall. Avoid changing the physical NIC to a bridge while connected only over SSH. |
| VM disk fills although host SSD appears large | Check **both** `df -h /` in guest and `df -h /var/lib/libvirt/izlearn-vms` on host, then `sudo docker system df` in guest. The VM qcow2 is capped at 90 GiB and the host pool is 110 GiB; backup bundles and temporary dumps also require free space. |
| Mongo/Redis not healthy or backend repeatedly restarts | `sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml ps` and `sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml logs --tail=100 mongo redis backend`; confirm `.env`, schema/bootstrap/release marker, storage permissions and volume space before any data-changing repair. |
| Login gives origin/CORS error after changing website URL | Make `FRONTEND_ORIGIN` match the actual browser **scheme, hostname and port**. It supports comma-separated origins during migration. Recreate the backend with `sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml up -d --force-recreate backend`; a simple restart retains old container environment. |
| A backup job succeeds but files are absent after restore | Check that `STORAGE_DRIVER` matches the backup manifest's mode and that the backup contains local uploads. A plain Atlas `mongodump` is **not** a full website backup when uploads are stored on disk. Use a verified full bundle and a disposable restore rehearsal. |
| PDF generation/conversion fails | Check backend logs, disk space and the image build; the backend image includes Chromium and LibreOffice. New images must be rebuilt after source or Dockerfile updates. |
| Host Nginx port conflict when adding remote access | Inspect `sudo nginx -T` and `sudo ss -ltnp` first. On this host Nginx already binds LAN `:80`, NetBird `:80` and NetBird `:8080`; do not replace existing server blocks. Test any new configuration with `sudo nginx -t` before reload. |
| `git pull` says permission denied or repository not found after making GitHub private | The VM's existing public HTTPS clone no longer has access. Configure a read-only deploy key or approved credential for that repository, then fetch again. Do not put a personal access token in a command, remote URL, or `.env`. |
| `git pull --ff-only` refuses to update | The VM checkout has local commits or diverged. Record `git status --short`, `git branch --show-current` and `git log --oneline --decorate -5`; reconcile the checkout deliberately. Do not force-reset a production checkout. |
| New code is visible in Git but the site still shows the old version | Git changes files on disk, while Docker serves previously built images. In the VM build the affected images, run any required setup, then run the full two-file `up -d backend frontend` command from release step 5 and verify HTTPS logs/health. A browser hard refresh may be needed for a cached frontend bundle. |
| New backend refuses to start after a release | Read `sudo docker compose -f docker-compose.server.yml -f docker-compose.server.https.yml logs --tail=100 backend`; check that any required schema sync and `setup:release` succeeded, `.env` has required values, and `setup:audit` passes. Keep the site unavailable if setup is incomplete rather than hiding the error. |

## 6. Work still required before 40-user company access

1. **Private name and HTTPS:** `izlearn-vm` is now its own NetBird peer. The [VM web guard](NETBIRD_WEB_GUARD.md) was verified after reboot: the physical host's direct VM-network request times out, while the remote NetBird request succeeds. NetBird Custom Zones can supply `izlearn.internal.company.com` without a public Namecheap A record. Review any broad `company.com` zone for effects on other company names. HTTPS is now enabled with the Compose overlay and access was restored after the update correction. Continue using the manual DNS-01 renewal procedure; monitor certificate expiry and verify the HTTPS company URL and TCP 443 guard after changes. See [NETBIRD_HTTPS.md](NETBIRD_HTTPS.md).
2. **Restricted access:** give each user their own NetBird client/account. In NetBird, inspect the permissive default **All-to-All** policy before enrolling 40 users. Arrange an IT-managed training group whose devices can reach only the VM's website listener on TCP 443; preserve separate administrator access to the physical host's SSH/Cockpit and its other software. Neither a static office IP nor router forwarding is needed for the NetBird client path if its self-hosted management/relay service remains reachable to remote peers. [NetBird access policies](https://docs.netbird.io/manage/access-control/manage-network-access).
3. **Database hardening:** the current `docker-compose.server.yml` leaves MongoDB authentication **off** (Mongo is internal to the Docker network). Add replica-set authentication/keyfile and protected credentials, and test backup/restore with authentication, before treating the system as company-ready. Do not expose Mongo `27017`, Redis `6379`, backend `4000`, guest SSH or Cockpit to training users.
4. **Recovery:** copy a verified full backup and a protected deployment/secrets record off the physical SSD; test restore into a disposable environment. Set a schedule, retention and disk alert. The manual backup alone is not proof that restoration works.
5. **Operational checks:** test from an outside user device, verify role scoping, PDF upload/view, e-signature, reports, logout/relogin, VM restart and backend restart. Observe CPU, memory, disk and NetBird relay latency with a realistic concurrent group. Investigate the host Ethernet link flaps. Protect the public GitHub repository with a deploy key before returning it to private.

## 7. Reference documentation

- [Ubuntu Server installer](https://ubuntu.com/tutorials/install-ubuntu-server)
- [Cockpit socket address](https://cockpit-project.org/guide/195/listen.html) and [Virtual Machines](https://cockpit-project.org/guide/195/feature-virtualmachines.html)
- [Libvirt virtual NAT networking](https://wiki.libvirt.org/Networking)
- [Docker Engine on Ubuntu](https://docs.docker.com/engine/install/ubuntu/)
- [NetBird access policies](https://docs.netbird.io/manage/access-control/manage-network-access)
- [izLearn complete backup/restore](RESTORE.md)

