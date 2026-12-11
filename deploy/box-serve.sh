#!/bin/bash
# Adds the live server to the collector's box, and the tunnel that lets Cloudflare reach it.
#
#   sudo bash deploy/box-serve.sh <region> <bucket> <key parameter> <tunnel parameter>
#
# Run on the box, as root, after a release is installed (it is in /opt/longtail/deploy). Safe to run again.
# The box still takes no connections from outside: cloudflared dials out to Cloudflare and holds the line open,
# and the live server listens on the box itself only. Both secrets are read from Parameter Store into memory when
# a service starts, and are never written to disk here.
#
# What it sets up:
#   longtail-serve.service    src/cli.mjs serve, on 127.0.0.1:8787, reading the collector's own store
#   longtail-tunnel.service   cloudflared, with the tunnel's token
#   longtail-site-update      fetches the built site (release/site.tar.gz in the bucket) the live server answers from
set -euo pipefail
REGION=${1:?region} BUCKET=${2:?bucket} KEY_PARAM=${3:?key parameter} TUNNEL_PARAM=${4:?tunnel parameter}

# cloudflared, from Cloudflare's own package repository (signed packages).
if ! command -v cloudflared >/dev/null; then
  curl -fsSL -o /etc/yum.repos.d/cloudflared.repo https://pkg.cloudflare.com/cloudflared.repo
  dnf install -y cloudflared
fi

cat > /usr/local/bin/longtail-site-update <<EOF
#!/bin/bash
set -euo pipefail
TMP=\$(mktemp -d)
aws s3 cp --region $REGION s3://$BUCKET/release/site.tar.gz "\$TMP/site.tar.gz"
mkdir "\$TMP/new" && tar -xzf "\$TMP/site.tar.gz" -C "\$TMP/new"
[ -f "\$TMP/new/index.html" ] || { echo "no index.html in the site archive"; exit 1; }
chmod -R a+rX "\$TMP/new"
rm -rf /opt/longtail-site.old
[ -d /opt/longtail-site ] && mv /opt/longtail-site /opt/longtail-site.old
mv "\$TMP/new" /opt/longtail-site
chown -R root:root /opt/longtail-site
rm -rf /opt/longtail-site.old "\$TMP"
systemctl try-restart longtail-serve || true
echo "site installed"
EOF

cat > /usr/local/bin/longtail-serve <<EOF
#!/bin/bash
set -euo pipefail
COINGECKO_API_KEY=\$(aws ssm get-parameter --region $REGION --name $KEY_PARAM --with-decryption --query Parameter.Value --output text)
export COINGECKO_API_KEY
export LONGTAIL_HOST=remote
export LONGTAIL_DB=/var/lib/longtail/longtail.db
cd /opt/longtail
# The caller header is written by the Worker in front (deploy/cloudflare/api-worker.mjs): one visitor, one share.
exec /usr/local/bin/node src/cli.mjs serve --dir /opt/longtail-site --host 127.0.0.1 --port 8787 --caller-header x-lr-caller
EOF

cat > /usr/local/bin/longtail-tunnel <<EOF
#!/bin/bash
set -euo pipefail
TUNNEL_TOKEN=\$(aws ssm get-parameter --region $REGION --name $TUNNEL_PARAM --with-decryption --query Parameter.Value --output text)
export TUNNEL_TOKEN
exec /usr/bin/cloudflared tunnel --no-autoupdate run
EOF
chmod 755 /usr/local/bin/longtail-site-update /usr/local/bin/longtail-serve /usr/local/bin/longtail-tunnel

# The live server shares the box with the collector, which matters more: it gets a memory ceiling and a hard cap
# on processor time. The box earns processor time as credits, a fifth of one processor in all. The live server and
# the tunnel may use 7% each, so together with the collector they stay under what is earned and a flood of
# questions can never run the credits down.
cat > /etc/systemd/system/longtail-serve.service <<'EOF'
[Unit]
Description=Launch Replay live server (lookups and wallet reads)
After=network-online.target
Wants=network-online.target
ConditionPathExists=/opt/longtail-site/index.html
[Service]
User=longtail
ExecStart=/usr/local/bin/longtail-serve
Restart=always
RestartSec=30
MemoryHigh=250M
MemoryMax=320M
CPUWeight=40
CPUQuota=7%
Nice=5
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/longtail
PrivateTmp=true
[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/longtail-tunnel.service <<'EOF'
[Unit]
Description=Tunnel from the Launch Replay box out to Cloudflare
After=network-online.target
Wants=network-online.target
[Service]
User=longtail
ExecStart=/usr/local/bin/longtail-tunnel
Restart=always
RestartSec=30
MemoryMax=160M
CPUWeight=40
CPUQuota=7%
NoNewPrivileges=true
ProtectSystem=strict
PrivateTmp=true
[Install]
WantedBy=multi-user.target
EOF

# A new release must restart the live server too, or it goes on running the old code.
grep -q longtail-serve /usr/local/bin/longtail-update || sed -i 's/^systemctl start longtail$/systemctl start longtail\nsystemctl try-restart longtail-serve || true/' /usr/local/bin/longtail-update
grep -q longtail-serve /usr/local/bin/longtail-update || { echo "could not teach longtail-update to restart the live server"; exit 1; }

systemctl daemon-reload
systemctl enable longtail-serve.service longtail-tunnel.service
/usr/local/bin/longtail-site-update
systemctl restart longtail-serve.service longtail-tunnel.service
echo "live server and tunnel set up"
