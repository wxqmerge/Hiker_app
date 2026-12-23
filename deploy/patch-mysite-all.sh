#!/bin/bash

# Generate /etc/nginx/sites-available/mysite.conf (the SHARED apex vhost for
# every deployment - affects all instances, hence the -all name)
# Run on the server: sudo bash deploy/patch-mysite-all.sh
#
# Auto-detects deployment directories under /var/www/html/
# and generates a single mysite.conf with location blocks for each.
# For deployments that declare PORT in server/.env, the API routes and PWA
# manifest are proxied to that deployment's Express server (each install gets
# its own API + app name; the static dist/manifest.webmanifest always says
# "Hiker Trail App"). Without the /<name>/api/ proxy the SPA try_files
# fallback answers API calls with index.html (200 + HTML) and the app shows
# zero data - keep these blocks in sync with deploy/hiker.conf.example.

SITES_DIR="/etc/nginx/sites-available"
SITES_ENABLED="/etc/nginx/sites-enabled"
HTML_BASE="/var/www/html"
MYCONF="$SITES_DIR/mysite.conf"

# Server names: SERVER_NAMES (space-separated) lets one vhost answer several
# domains, e.g. during a domain migration:  SERVER_NAMES="chess4.us hiker4.us"
# The declaration with the MOST names wins: *-dev instances now carry
# chess4-only on purpose, and must never get to define the apex vhost just
# because their directory sorts first. Otherwise fall back to first DOMAIN=.
SERVER_NAMES=""
for dir in "$HTML_BASE"/*/; do
    [ -d "$dir" ] || continue
    if [ -f "$dir/server/.env" ] && grep -q '^SERVER_NAMES=' "$dir/server/.env"; then
        # strip surrounding quotes a .env may use (SERVER_NAMES="a b");
        # hostnames never contain quotes, spaces between names are kept
        cand=$(grep -m1 '^SERVER_NAMES=' "$dir/server/.env" | cut -d= -f2- | tr -d "\"'")
        cand_count=$(echo "$cand" | wc -w)
        best_count=$(echo "$SERVER_NAMES" | wc -w)
        if [ "$cand_count" -gt "$best_count" ]; then SERVER_NAMES="$cand"; fi
    fi
done
if [ -z "$SERVER_NAMES" ]; then
    for dir in "$HTML_BASE"/*/; do
        [ -d "$dir" ] || continue
        if [ -f "$dir/server/.env" ] && grep -q '^DOMAIN=' "$dir/server/.env"; then
            SERVER_NAMES=$(grep '^DOMAIN=' "$dir/server/.env" | head -1 | cut -d= -f2- | tr -d '[:space:]')
            break
        fi
    done
fi
SERVER_NAMES="${SERVER_NAMES:-example.com}"
echo "Server names: $SERVER_NAMES"
# Cert dir + ACME stay on the first name; the :80 redirect matches all names.
PRIMARY_DOMAIN=${SERVER_NAMES%% *}
HOST_REGEX=$(echo "$SERVER_NAMES" | tr ' ' '\n' | sed 's/\./\\./g' | paste -sd'|')
# Accept www.* on the same vhosts (cert SANs already cover them) so the
# canonical www->apex 301 inside the 443/80 blocks actually RECEIVES those
# requests; unmatched, they silently land on whatever vhost is 443 default
# and serve app pages from a bare-origins-only CORS world (dead-data pages,
# found 2026-11-28). server_name only - cert paths + HOST_REGEX stay bare.
WWW_NAMES=$(for d in $SERVER_NAMES; do printf 'www.%s ' "$d"; done)

# Legacy-domain migration: hiker apps (those carrying deploy/hiker.conf.example)
# get their chess4.us PAGE paths 302'd to the second SERVER_NAMES domain
# (hiker4.us), same path + query. Their /api/ and /health paths KEEP serving on
# the old domain: 301/302 turns PUT/POST into GET when followed, and installed
# PWAs keep calling the old origin until they are re-added.
# Use 302, not 301, while the new domain is young: browsers cache permanent
# redirects forever, and new domains sit in DNS blocklists (NextDNS nrd~month
# sinkholed hiker4.us until allowlisted) - a cached 301 would strand those
# users even on the old domain that still works. Flip to 301 once the new
# domain has aged out of the block feeds (~60 days).
SECOND_DOMAIN=$(echo "$SERVER_NAMES" | tr ' ' '\n' | sed -n '2p')
LEGACY_REDIRECT_STATUS=302

# Per-domain apex landing: PRIMARY_DOMAIN keeps the historical /index.html;
# the secondary apex (hiker4.us) serves a self-contained mirror of the club's
# Google Sites home page (survives a Google outage: inline CSS, no scripts,
# no hotlinked assets). Exact-hostname map keys; unknown hosts hit default.
# NOTE: this vhost is NOT nginx's default_server — rp5's implicit 443 default
# is the alphabetically-first conf (legacy chess-era files), per the verified
# 2026-12-01 architecture notes. Kept empty when the box has a single apex.
LANDING_MAP=""
if [ -n "$SECOND_DOMAIN" ]; then
    LANDING_MAP="
    $SECOND_DOMAIN          /landing-hiker.html;
    www.$SECOND_DOMAIN      /landing-hiker.html;"
fi

# Collect deployment directories
DEPLOYMENTS=()
for dir in "$HTML_BASE"/*/; do
    [ -d "$dir" ] || continue
    subdir=$(basename "$dir")
    dist_dir="$dir/dist"
    [ -d "$dist_dir" ] || continue
    DEPLOYMENTS+=("$subdir:$dist_dir")
done

if [ ${#DEPLOYMENTS[@]} -eq 0 ]; then
    echo "No deployments found under $HTML_BASE"
    exit 1
fi

# Back up the previous config: this script regenerates mysite.conf from
# scratch, so any hand-edited locations are otherwise lost silently.
if [ -f "$MYCONF" ]; then
    cp "$MYCONF" "$MYCONF.bak.$(date +%Y%m%d-%H%M%S)"
    cp "$MYCONF" "$MYCONF.bak"
    echo "Backed up existing config to $MYCONF.bak"
fi

# Install the hiker apex page into the docroot (the map + location = / above
# serve it as the hiker4.us root). Committed in deploy/ so every deployment
# checkout carries it. Refresh content by updating landing-hiker.html.
LANDING_SRC="$(dirname "$0")/landing-hiker.html"
if [ -f "$LANDING_SRC" ]; then
    install -m 644 -D "$LANDING_SRC" "$HTML_BASE/landing-hiker.html"
else
    echo "WARN: $LANDING_SRC missing - hiker4.us root will 404 until it exists" >&2
fi

# Generate the config
cat > "$MYCONF" << HEADER
# Per-domain landing for the shared apex vhost: the secondary apex (hiker4.us)
# root serves the hiking landing page, everything else keeps the historical
# /index.html (chess4.us). Consumed by the "location = /" below.
map \$host \$apex_index {$LANDING_MAP
    default                 /index.html;
}

server {
    server_name $SERVER_NAMES $WWW_NAMES;

    root /var/www/html;
    index index.html;

    # Canonical host: www.<domain> -> bare domain. The TLS certs already cover
    # the www names (verified 2026-11-28), and app pages loaded from www would
    # otherwise die SILENTLY: the Node CORS_ORIGINS list carries bare origins
    # only, so every cross-origin API call from a www page is blocked. 301 so
    # browsers and search engines converge on the bare host permanently.
    if (\$host ~ ^www\.(.+)\$) {
        return 301 https://\$1\$request_uri;
    }

    # Tunnel-era companion to the rule above: an https:// Cloudflare Tunnel
    # entry makes cloudflared rewrite Host to the service host (localhost), so
    # \$host is blind to the www. SNI still selected THIS vhost, so
    # \$server_name knows which www name the client actually asked for.
    if (\$server_name ~ ^www\.(.+)\$) {
        return 301 https://\$1\$request_uri;
    }

    # Security headers for every app served by this apex vhost (nginx, not
    # Node, serves the HTML - helmet in server/src/index.ts only covers /api
    # proxied to Express). Mirrors the helmet CSP. Deliberately NO
    # X-Frame-Options / frame-ancestors: the app MUST stay frameable by the
    # club's Google Sites page. connect-src MUST include the wildcard app
    # hosts: a page served at hiker4.us/<name>/ rewrites its API base to
    # https://<name>.hiker4.us (client getApiBase), and 'self' alone makes
    # the browser block every data fetch (zero-data bug, 2026-11-28).
    # img-src needs the same wildcard app hosts - snapshot <img> tags load
    # through the rewritten API base, and 'self' alone blocked them (GPS
    # Review / trail detail, 2026-12-23).
    # Cloudflare Web Analytics injects beacon.min.js into every HTML this
    # zone serves; without these two allowances CSP blocks it (console spam
    # + zero traffic stats). connect-src needs the rum endpoint too.
    add_header Content-Security-Policy "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.hiker4.us https://*.chess4.us; connect-src 'self' https://*.hiker4.us https://*.chess4.us https://cloudflareinsights.com https://api.weather.gov https://api.open-meteo.com; font-src 'self'; object-src 'none'; base-uri 'self'" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;

    # keep ?key= config URLs out of access.log (serve index.html in this
    # location via break, so access_log off applies to the whole request)
    location ~ ^/(?<app>[a-z0-9-]+)/dist/$ {
        access_log off;
        rewrite ^ /\$app/dist/index.html break;
    }

    # Apex root only: per-domain landing page via the \$apex_index map.
    # (If landing-hiker.html is ever missing, hiker4.us root 404s cleanly;
    # chess4.us is unaffected.)
    location = / {
        try_files \$apex_index =404;
    }

    location / {
        try_files \$uri \$uri/ =404;
    }

    # Belt for the apex vhost (subdomain vhosts already do this via
    # hiker.conf.example): the checkout IS the web root (dist is copied over
    # it), so server/.env (ADMIN_API_KEY), exported_data/, .git, etc. sit under
    # the docroot. Deny them by config instead of relying on file permissions.
    # Only the SECOND path segment is matched, so legitimate endpoints
    # (/NAME/api/, /NAME/health, /NAME/manifest.webmanifest, /NAME/dist/,
    # /NAME/assets/...) never match. Regex locations win over the /NAME/
    # prefix alias, so these run before any alias try_files could serve them.
    location ~ ^/[a-z0-9-]+/(server|deploy|src|shared|scripts|node_modules|exported_data|tmp|data|GPX|tools|orphan|travel_data|public|coverage|\.git)(/|\$) {
        access_log off;
        return 404;
    }

    # Checkout-root noise files (quarter XLSX, pipeline .py/.cjs/.tsv, docs,
    # bat/ps1 helpers): no legitimate URL under /NAME/ has these extensions -
    # the app shell is index.html + content-hashed assets/ + sw.js +
    # manifest.webmanifest + the guide pages. Deny by extension so a future
    # file dropped in the checkout is not web-reachable by default.
    location ~ ^/[a-z0-9-]+/[^/]+\.(xlsx|xls|py|cjs|tsv|md|sh|ps1|bat|env|log|zip|gz|tar)(/|\$) {
        access_log off;
        return 404;
    }

    # Dotfiles (.env, .git anywhere) - no legitimate URL has a path segment
    # starting with a dot (manifest.webmanifest has no slash before its dot).
    location ~ /\\. {
        access_log off;
        return 404;
    }

HEADER

for dep in "${DEPLOYMENTS[@]}"; do
    name="${dep%%:*}"
    path="${dep##*:}"
    port=$(grep -m1 '^PORT=' "$HTML_BASE/$name/server/.env" 2>/dev/null | cut -d= -f2- | tr -dc '0-9')

    # Host policy inside this block. NOT default_server (rp5's implicit 443
    # default is the alphabetically-first conf), but hosts without a dedicated
    # vhost can still reach mysite depending on conf load order (e.g.
    # NAME.hiker4.us once its subdomain alias is trimmed). Serving must not
    # fall out of matching by accident:
    #  - migrated apps: PAGES on PRIMARY redirect to SECOND; served elsewhere
    #    (apps answer on both domains' vhosts anyway)
    #  - *-dev instances live on PRIMARY only: PAGES serve for $host exactly
    #    PRIMARY, any other host 302s there; api/health/manifest 404 for every
    #    host under SECOND (their chess4 subdomains have dedicated vhosts).
    # if+return only - no other directives inside if (nginx "if is evil" rule).
    api_guard=""
    redirect_block=""
    dist_block=""
    if [ -n "$SECOND_DOMAIN" ] && [ -f "$HTML_BASE/$name/deploy/hiker.conf.example" ]; then
        case "$name" in
            *-dev)
                redirect_block="
        if (\$host != $PRIMARY_DOMAIN) { return $LEGACY_REDIRECT_STATUS https://$PRIMARY_DOMAIN\$request_uri; }"
                # exact-match so it wins over the shared /<app>/dist/ regex shortcut above
                dist_block="
    location = /$name/dist/ {
        if (\$host != $PRIMARY_DOMAIN) { return $LEGACY_REDIRECT_STATUS https://$PRIMARY_DOMAIN\$request_uri; }
        rewrite ^ /$name/dist/index.html break;
    }
"
                sd_re=$(echo "$SECOND_DOMAIN" | sed 's/\./\\./g')
                api_guard="
        if (\$host ~* \\.${sd_re}\$) { return 404; }"
                ;;
            *)
                redirect_block="
        if (\$host = $PRIMARY_DOMAIN) { return $LEGACY_REDIRECT_STATUS https://$SECOND_DOMAIN\$request_uri; }"
                dist_block="
    location = /$name/dist/ {
        if (\$host = $PRIMARY_DOMAIN) { return $LEGACY_REDIRECT_STATUS https://$SECOND_DOMAIN\$request_uri; }
        rewrite ^ /$name/dist/index.html break;
    }
"
                ;;
        esac
    fi

    if [ -n "$port" ]; then
        cat >> "$MYCONF" << EOF
    # API + health -> Express (prefix /$name stripped by proxy_pass URI)
    location /$name/api/ {$api_guard
        proxy_pass http://127.0.0.1:$port/api/;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-App-Name $name;
        proxy_read_timeout 86400;
        proxy_send_timeout 86400;
    }

    location /$name/health {$api_guard
        proxy_pass http://127.0.0.1:$port/health;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    # PWA manifest -> Express (dynamic app name)
    location ~ ^/$name/manifest\\.webmanifest\$ {$api_guard
        proxy_pass http://127.0.0.1:$port;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-App-Name $name;
    }

EOF
    fi

    cat >> "$MYCONF" << EOF
    location /$name/ {$redirect_block
        alias $path/;
        access_log off;
        try_files \$uri \$uri/ /$name/index.html;
    }
$dist_block
EOF
done

cat >> "$MYCONF" << SSL
    listen 443 ssl;
    ssl_certificate /etc/letsencrypt/live/$PRIMARY_DOMAIN/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$PRIMARY_DOMAIN/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    client_max_body_size 200m;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;
}

server {
    # PORT 80 IS NOT OURS (2026-12-01, see this project's RP5.md "Rule 5").
    # The Cloudflare Tunnel posts *.chess4.us and *.hiker4.us to
    # http://localhost:80, where security's zz-http-bridge.conf is the single
    # legitimate listener. A name-matching :80 vhost here stole those names
    # from the bridge, and the https-forcing \`return 301
    # https://\$host\$request_uri\` it used to carry looped them forever: an
    # https request arrives on :80, is told to go to https, arrives on :80
    # again. Measured on the pinned dev instances. Inert 8081 stub is the shape
    # security's retire-port80-to-8081.sh leaves behind, so the two tools agree.
    listen 8081;
    listen [::]:8081;
    server_name $SERVER_NAMES $WWW_NAMES;
    client_max_body_size 200m;
    return 404;
}
SSL

sudo ln -sf "$MYCONF" "$SITES_ENABLED/mysite.conf"
sudo nginx -t 2>&1 && sudo systemctl reload-or-restart nginx
echo "Generated $MYCONF with ${#DEPLOYMENTS[@]} deployment(s)"
