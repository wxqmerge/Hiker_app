#!/bin/bash

# Verify the Hiker site deployment
# Usage: ./verify.sh [--fix]

FIX=false
for arg in "$@"; do
    case $arg in
        --fix) FIX=true ;;
    esac
done

# Load local deployment config
DEPLOY_DIR="$(cd "$(dirname "$0")" && pwd)"

SERVICE="${SERVICE_NAME:-$(basename "$PWD")}"
APP_NAME="${SERVICE//_/-}"
DEPLOY_PATH="${DEPLOY_PATH:-/var/www/html/$SERVICE}"
source "$DEPLOY_DIR/hiker-env.sh"

ERRORS=0
WARNINGS=0
DIR="$(pwd)"
ENV_FILE="$DIR/server/.env"
SECRET_FILE="$(hiker_secret_file_for "$SERVICE")"
if [ -f "$DIR/server/.env" ] && grep -q '^DOMAIN=' "$DIR/server/.env"; then
    PARENT_DOMAIN=$(grep '^DOMAIN=' "$DIR/server/.env" | head -1 | cut -d= -f2- | tr -d '[:space:]')
else
    PARENT_DOMAIN="example.com"
fi
DOMAIN="$(basename "$DIR").$PARENT_DOMAIN"
if [ -f "$DIR/server/.env" ] && grep -q '^PORT=' "$DIR/server/.env"; then
    SERVER_PORT=$(grep '^PORT=' "$DIR/server/.env" | head -1 | cut -d= -f2- | tr -d '[:space:]')
else
    SERVER_PORT=3000
fi
NGINX_CONF="/etc/nginx/sites-available/$SERVICE"
NGINX_ENABLED="/etc/nginx/sites-enabled/$SERVICE"

if [ -f "$NGINX_CONF" ]; then
    NGINX_PORT=$(grep "proxy_pass" "$NGINX_CONF" | grep -oE '[0-9]+' | tail -1)
    if [ -n "$NGINX_PORT" ] && [ "$NGINX_PORT" != "$SERVER_PORT" ]; then
        warn "Port mismatch: .env uses $SERVER_PORT, but Nginx proxies to $NGINX_PORT"
        SERVER_PORT=$NGINX_PORT
    fi
fi

# Track which categories have errors for targeted quick fixes
NEED_DEPS=false
NEED_BUILD=false
NEED_SERVER_BUILD=false
NEED_ENV=false
NEED_NGINX_CONF=false
NEED_NGINX_ENABLE=false
NEED_NGINX_RELOAD=false
NEED_SERVICE_START=false
NEED_ADMIN_KEY_ENV=false
NEED_PORT_CONFLICT=false

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

pass() { echo -e "${GREEN}✓${NC} $1"; }
fail() { echo -e "${RED}✗${NC} $1"; ERRORS=$((ERRORS + 1)); }
warn() { echo -e "${YELLOW}⚠${NC} $1"; WARNINGS=$((WARNINGS + 1)); }

echo "=== Verifying $DIR ==="
echo ""

# Deployment summary
echo "--- Deployment Info ---"
echo "  Service: $SERVICE"
echo "  Domain:  $DOMAIN"
echo "  Frontend URL: $FRONTEND_URL"
if [ -f "server/.env" ]; then
    SCHED_NAME=$(grep '^SCHEDULE_NAME=' server/.env | head -1 | cut -d= -f2- | tr -d '[:space:]')
    HIKE_DAYS=$(grep '^HIKE_DAYS=' server/.env | head -1 | cut -d= -f2- | tr -d '[:space:]')
    MAX_HIKES=$(grep '^MAX_HIKES_PER_DAY=' server/.env | head -1 | cut -d= -f2- | tr -d '[:space:]')
    NODE_ENV_VAL=$(grep '^NODE_ENV=' server/.env | head -1 | cut -d= -f2- | tr -d '[:space:]')
    echo "  Schedule Group: ${SCHED_NAME:-default}"
    echo "  Hike Days:      ${HIKE_DAYS:-3,5}"
    echo "  Max Hikes/Day:  ${MAX_HIKES:-3}"
    echo "  Node Env:       ${NODE_ENV_VAL:-development}"
else
    echo "  Schedule Group: default"
    echo "  Hike Days:      3,5"
    echo "  Max Hikes/Day:  3"
    echo "  Node Env:       development"
fi
echo ""

# 1. Git
echo "--- Git ---"
if git diff --quiet 2>/dev/null; then
    pass "No uncommitted changes"
else
    warn "Uncommitted changes detected"
fi

HEAD=$(git log --oneline -1 2>/dev/null || echo "unknown")
echo "  HEAD: $HEAD"

# 2. Node dependencies
echo ""
echo "--- Node ---"
if [ -d "node_modules" ]; then
    pass "node_modules exists"
else
    fail "node_modules missing — run npm install"
    NEED_DEPS=true
fi

if [ -f "package.json" ]; then
    pass "package.json exists"
else
    fail "package.json missing"
fi

# 3. Python dependencies (needed for .xls import)
echo ""
echo "--- Python ---"
PYTHON_CMD=""
if command -v python3 &>/dev/null; then
    PYTHON_CMD="python3"
elif command -v python &>/dev/null; then
    PYTHON_CMD="python"
fi

if [ -n "$PYTHON_CMD" ]; then
    pass "Python found ($PYTHON_CMD)"
    $PYTHON_CMD -c "import pandas" 2>/dev/null
    if [ $? -eq 0 ]; then
        pass "pandas is installed"
    else
        fail "pandas not installed — .xls import will fail"
        echo "  Fix: sudo apt install python3-pandas python3-openpyxl"
    fi
    $PYTHON_CMD -c "import xlrd" 2>/dev/null
    if [ $? -eq 0 ]; then
        pass "xlrd is installed"
    else
        fail "xlrd not installed — binary .xls import will fail"
        echo "  Fix: sudo apt install python3-xlrd"
    fi
    $PYTHON_CMD -c "import openpyxl" 2>/dev/null
    if [ $? -eq 0 ]; then
        pass "openpyxl is installed"
    else
        warn "openpyxl not installed — .xlsx import will fail"
        echo "  Fix: sudo apt install python3-openpyxl"
    fi
else
    fail "Python not found — .xls import will fail"
    echo "  Fix: sudo apt install python3 python3-pandas python3-xlrd python3-openpyxl"
fi

# 4. Build output
echo ""
echo "--- Build ---"
if [ -d "dist" ]; then
    pass "dist/ exists"
    DIST_FILES=$(find dist/ -type f | wc -l)
    echo "  Files: $DIST_FILES"
    if [ -f "dist/index.html" ]; then
        pass "dist/index.html exists"
    else
        fail "dist/index.html missing"
        NEED_BUILD=true
    fi
else
    fail "dist/ missing — run npm run build"
    NEED_BUILD=true
fi

# 5. Server
echo ""
echo "--- Server ---"
if [ -d "server/dist" ]; then
    pass "server/dist/ exists"
    if [ -f "server/dist/index.js" ]; then
        pass "server/dist/index.js exists"
    else
        fail "server/dist/index.js missing"
        NEED_SERVER_BUILD=true
    fi
else
    fail "server/dist/ missing — run npm run build:server"
    NEED_SERVER_BUILD=true
fi

if [ -f "server/.env" ]; then
    pass "server/.env exists"

    # Check all required settings read by the server
    is_secret_var() {
        case "$1" in
            ADMIN_API_KEY|*API_KEY|*SECRET*|*TOKEN*) return 0 ;;
            *) return 1 ;;
        esac
    }

    check_env_var() {
        local varname="$1"
        local required="$2"
        local default_val="$3"
        if grep -q "^${varname}=" server/.env; then
            local val=$(grep "^${varname}=" server/.env | head -1 | cut -d= -f2- | tr -d '[:space:]')
            if [ -n "$val" ]; then
                if is_secret_var "$varname"; then
                    pass "$varname is set"
                else
                    pass "$varname is set ($val)"
                fi
            elif [ "$required" = false ]; then
                pass "$varname is empty (using default: $default_val)"
            else
                fail "$varname is set but empty in server/.env"
                NEED_ENV=true
            fi
        elif [ "$required" = false ]; then
            pass "$varname not set (using default: $default_val)"
        else
            fail "$varname not found in server/.env"
            NEED_ENV=true
        fi
    }

    check_env_var "PORT" false "3000"

    if hiker_has_env_value ADMIN_API_KEY "$SECRET_FILE" server/.env; then
        pass "ADMIN_API_KEY is set"
        if [ -f "$SECRET_FILE" ]; then
            echo "  Key source: $SECRET_FILE"
        fi
    else
        fail "ADMIN_API_KEY is missing or unreadable"
        NEED_ENV=true
    fi
    check_env_var "SCHEDULE_NAME" false "default"
    check_env_var "HIKE_DAYS" false "3,5"
    check_env_var "MAX_HIKES_PER_DAY" false "3"
    check_env_var "NODE_ENV" false "development"
    check_env_var "CORS_ORIGINS" false "* (any origin)"

    # Validate HIKE_DAYS format: comma-separated numbers 0-6
    if grep -q '^HIKE_DAYS=' server/.env; then
        HIKE_VAL=$(grep '^HIKE_DAYS=' server/.env | head -1 | cut -d= -f2- | tr -d '[:space:]')
        if [ -n "$HIKE_VAL" ]; then
            if echo "$HIKE_VAL" | grep -qE '^[0-6](,[0-6])*$'; then
                pass "HIKE_DAYS format valid ($HIKE_VAL)"
            else
                fail "HIKE_DAYS invalid format: '$HIKE_VAL' (expected comma-separated 0-6, e.g. 3,5)"
                NEED_ENV=true
            fi
        fi
    fi

    # Validate MAX_HIKES_PER_DAY format: integer 1-7
    if grep -q '^MAX_HIKES_PER_DAY=' server/.env; then
        MAX_HIKES_VAL=$(grep '^MAX_HIKES_PER_DAY=' server/.env | head -1 | cut -d= -f2- | tr -d '[:space:]')
        if [ -n "$MAX_HIKES_VAL" ]; then
            if echo "$MAX_HIKES_VAL" | grep -qE '^[1-7]$'; then
                pass "MAX_HIKES_PER_DAY format valid ($MAX_HIKES_VAL)"
            else
                fail "MAX_HIKES_PER_DAY invalid format: '$MAX_HIKES_VAL' (expected integer 1-7)"
                NEED_ENV=true
            fi
        fi
    fi

    # Validate SCHEDULE_NAME matches a schedule file
    if grep -q '^SCHEDULE_NAME=' server/.env; then
        SCHED_VAL=$(grep '^SCHEDULE_NAME=' server/.env | head -1 | cut -d= -f2- | tr -d '[:space:]')
        if [ -n "$SCHED_VAL" ]; then
            if [ -f "exported_data/schedule_${SCHED_VAL}.json" ]; then
                pass "Schedule file exists for group '$SCHED_VAL'"
            else
                warn "No schedule file for group '$SCHED_VAL' (expected exported_data/schedule_${SCHED_VAL}.json)"
            fi
        fi
    fi
else
    fail "server/.env missing — copy server/.env.example to server/.env"
    NEED_ENV=true
fi

# Check if server is actually responding locally
if command -v curl &>/dev/null; then
    if curl -sk --max-time 2 "http://localhost:$SERVER_PORT/health" >/dev/null 2>&1; then
        pass "Server responding on localhost:$SERVER_PORT"
    else
        warn "Server process might be running but not responding on localhost:$SERVER_PORT"
    fi
fi

# 6. File permissions (prevents data corruption)
echo ""
echo "--- File Permissions ---"
DEPLOY_USER=$(whoami)
SERVICE_USER=$(systemctl show -p User --value "$SERVICE" 2>/dev/null || echo "unknown")
if [ "$SERVICE_USER" = "unknown" ] || [ -z "$SERVICE_USER" ]; then
    SERVICE_USER="$DEPLOY_USER"
fi

# Check exported_data/ directory
EXPORTED_DIR="$DIR/exported_data"
if [ -d "$EXPORTED_DIR" ]; then
    pass "exported_data/ exists"

    # Multi-group check: schedule.json should not exist (use schedule_{group}.json)
    if [ -f "$EXPORTED_DIR/schedule.json" ]; then
        fail "Legacy schedule.json found in exported_data/ — this will cause conflicts in multi-group setup"
        echo "  Fix: sudo mv $EXPORTED_DIR/schedule.json $EXPORTED_DIR/schedule_backup.json"
    fi

    DIR_PERMS=$(stat -c '%a' "$EXPORTED_DIR" 2>/dev/null || echo "000")

    DIR_OWNER=$(stat -c '%U' "$EXPORTED_DIR" 2>/dev/null || echo "unknown")
    echo "  Owner: $DIR_OWNER Permissions: $DIR_PERMS"

    # Check if service user can write to exported_data/
    if [ "$DIR_OWNER" = "$SERVICE_USER" ] || [ "$DIR_PERMS" -ge 755 ]; then
        pass "exported_data/ is accessible by $SERVICE_USER"
    else
        fail "exported_data/ not writable by $SERVICE_USER (owner: $DIR_OWNER, perms: $DIR_PERMS)"
        echo "  Fix: sudo chown $SERVICE_USER:$SERVICE_USER $EXPORTED_DIR"
        echo "  Fix: sudo chmod 755 $EXPORTED_DIR"
    fi

    # Check JSON files
    for json_file in "$EXPORTED_DIR"/*.json; do
        if [ -f "$json_file" ]; then
            FILE_PERMS=$(stat -c '%a' "$json_file" 2>/dev/null || echo "000")
            FILE_OWNER=$(stat -c '%U' "$json_file" 2>/dev/null || echo "unknown")
            BASENAME=$(basename "$json_file")
            if [ "$FILE_OWNER" = "$SERVICE_USER" ] || [ "$FILE_PERMS" -ge 644 ]; then
                pass "$BASENAME readable ($FILE_PERMS)"
            else
                fail "$BASENAME not readable by $SERVICE_USER (owner: $FILE_OWNER, perms: $FILE_PERMS)"
                echo "  Fix: sudo chown $SERVICE_USER:$SERVICE_USER $json_file"
                echo "  Fix: sudo chmod 644 $json_file"
            fi
        fi
    done
else
    warn "exported_data/ missing"
fi

# Check Hike Data BaseM.xls
XLS_FILE="$DIR/Hike Data BaseM.xls"
if [ -f "$XLS_FILE" ]; then
    XLS_PERMS=$(stat -c '%a' "$XLS_FILE" 2>/dev/null || echo "000")
    XLS_OWNER=$(stat -c '%U' "$XLS_FILE" 2>/dev/null || echo "unknown")
    if [ "$XLS_OWNER" = "$SERVICE_USER" ] || [ "$XLS_PERMS" -ge 644 ]; then
        pass "Hike Data BaseM.xls readable ($XLS_PERMS)"
    else
        fail "Hike Data BaseM.xls not readable by $SERVICE_USER (owner: $XLS_OWNER, perms: $XLS_PERMS)"
        echo "  Fix: sudo chown $SERVICE_USER:$SERVICE_USER $XLS_FILE"
        echo "  Fix: sudo chmod 644 $XLS_FILE"
    fi
else
    warn "Hike Data BaseM.xls not found (needed for .xls import)"
fi

# Check environment file permissions
is_world_readable() {
    stat -c '%A' "$1" 2>/dev/null | grep -q '^.\{8\}r'
}

if [ -f "$DIR/server/.env" ]; then
    ENV_PERMS=$(stat -c '%a' "$DIR/server/.env" 2>/dev/null || echo "000")
    ENV_OWNER=$(stat -c '%U' "$DIR/server/.env" 2>/dev/null || echo "unknown")

    if [ -f "$SECRET_FILE" ]; then
        if is_world_readable "$DIR/server/.env"; then
            fail "server/.env is world-readable ($ENV_PERMS)"
            echo "  Fix: sudo chmod 640 $DIR/server/.env"
        else
            pass "server/.env is not world-readable ($ENV_PERMS)"
        fi
    elif [ "$ENV_OWNER" = "$SERVICE_USER" ] || { [ "$ENV_PERMS" -ge 600 ] && ! is_world_readable "$DIR/server/.env"; }; then
        pass "server/.env readable ($ENV_PERMS)"
    else
        fail "server/.env not readable by $SERVICE_USER (owner: $ENV_OWNER, perms: $ENV_PERMS)"
        echo "  Fix: sudo chown $SERVICE_USER:$SERVICE_USER $DIR/server/.env"
        echo "  Fix: sudo chmod 600 $DIR/server/.env"
    fi
else
    warn "server/.env missing"
fi

if [ -f "$SECRET_FILE" ]; then
    SECRET_PERMS=$(stat -c '%a' "$SECRET_FILE" 2>/dev/null || echo "000")
    SECRET_OWNER=$(stat -c '%U:%G' "$SECRET_FILE" 2>/dev/null || echo "unknown")
    if is_world_readable "$SECRET_FILE"; then
        fail "$SECRET_FILE is world-readable ($SECRET_PERMS)"
        echo "  Fix: sudo chmod 640 $SECRET_FILE"
    elif [ "$SECRET_PERMS" != "640" ] && [ "$SECRET_PERMS" != "600" ]; then
        warn "$SECRET_FILE permissions are $SECRET_PERMS (expected 640 or 600)"
    else
        pass "protected key file exists ($SECRET_PERMS, $SECRET_OWNER)"
    fi
fi

# 7. Nginx config
echo ""
echo "--- Nginx ---"
if [ -f "$NGINX_CONF" ]; then
    pass "Nginx config exists at $NGINX_CONF"

    # Check for conflicting server names
    CONFLICT_COUNT=$(grep -rl "server_name $DOMAIN" /etc/nginx/sites-enabled/ 2>/dev/null | wc -l)
    if [ "$CONFLICT_COUNT" -gt 1 ]; then
        fail "Conflicting nginx configs found ($CONFLICT_COUNT files with server_name $DOMAIN)"
        echo "  Files:"
        grep -rl "server_name $DOMAIN" /etc/nginx/sites-enabled/ 2>/dev/null | while read -r f; do echo "    - $f"; done
        NEED_NGINX_RELOAD=true
    fi

    if grep -qE "proxy_pass.*(localhost|127\.0\.0\.1):$SERVER_PORT" "$NGINX_CONF"; then
        pass "Proxy to Express configured (port $SERVER_PORT)"
    else
        warn "Proxy to Express not configured — all requests will fail"
    fi
    if grep -q "server_name $DOMAIN" "$NGINX_CONF"; then
        pass "server_name matches $DOMAIN"
    else
        warn "server_name mismatch — expected $DOMAIN"
        NEED_NGINX_RELOAD=true
        if [ "$FIX" = true ]; then
            echo "  Fix: sudo sed -i \"s/server_name .*/server_name $DOMAIN;/\" $NGINX_CONF"
        fi
    fi

    # Check SPA location block
    SPA_PATH=$(grep -oE 'location [^ ]+/' "$NGINX_CONF" | grep -v '/api/' | grep -v '/health' | grep -v '/\.' | head -1 | awk '{print $2}')
    if [ -n "$SPA_PATH" ]; then
        SPA_BLOCK=$(sed -n "#location ${SPA_PATH}#,/#}#p" "$NGINX_CONF")
        if echo "$SPA_BLOCK" | grep -q '^\s*alias'; then
            fail "SPA location $SPA_PATH uses 'alias' — breaks SPA refresh (use 'root' instead)"
            NEED_NGINX_RELOAD=true
        else
            pass "SPA location $SPA_PATH uses 'root' (correct for SPA)"
        fi
    fi

    if grep -q 'location ~ /\\.' "$NGINX_CONF"; then
        pass "Nginx denies dotfiles"
    else
        fail "Nginx does not deny dotfiles (add: location ~ /\\. { deny all; access_log off; return 404; })"
        NEED_NGINX_RELOAD=true
    fi
else
    fail "Nginx config missing at $NGINX_CONF"
    NEED_NGINX_CONF=true
    NEED_NGINX_ENABLE=true
    if [ "$FIX" = true ]; then
        echo "  Fix: sudo cp deploy/hiker.conf $NGINX_CONF"
        echo "  Fix: sudo sed -i \"s/server_name .*/server_name $DOMAIN;/\" $NGINX_CONF"
    fi
fi

if [ -f "$NGINX_ENABLED" ]; then
    pass "Nginx site enabled"
else
    fail "Nginx site not enabled"
    NEED_NGINX_ENABLE=true
    if [ "$FIX" = true ]; then
        echo "  Fix: sudo ln -s $NGINX_CONF $NGINX_ENABLED"
    fi
fi

if command -v nginx &>/dev/null; then
    if sudo nginx -t 2>&1 | grep -q "syntax is ok"; then
        pass "Nginx config test passed"
    else
        fail "Nginx config test failed"
        sudo nginx -t 2>&1 | head -5
    fi
else
    warn "nginx not installed"
fi

# 8. Service
echo ""
echo "--- Service ---"
if command -v systemctl &>/dev/null; then
    # A stray EnvironmentFile= from a neighbouring instance (a copied unit file)
    # silently wins over this instance's own config: systemd applies EnvironmentFile
    # lines in order and later entries override earlier ones, so PORT and
    # ADMIN_API_KEY come from the other site.
    UNIT_ENV_FILES=$(systemctl cat "$SERVICE" 2>/dev/null | grep -E '^EnvironmentFile=' | sed -E 's/^EnvironmentFile=-?//')
    FOREIGN_ENV_FOUND=false
    while IFS= read -r envf; do
        [ -n "$envf" ] || continue
        foreign_reason=""
        foreign_owner=""
        foreign_pat=""
        case "$envf" in
            "$DEPLOY_PATH"/*) ;;
            /var/www/html/*/*)
                foreign_owner=${envf#/var/www/html/}
                foreign_owner=${foreign_owner%%/*}
                [ "$foreign_owner" = "$SERVICE" ] || { foreign_reason="belongs to instance '$foreign_owner' (overrides $SERVICE)"; foreign_pat=".*${foreign_owner}/"; }
                ;;
            /etc/hiker/*.env)
                foreign_owner=${envf#/etc/hiker/}
                foreign_owner=${foreign_owner%.env}
                [ "$foreign_owner" = "$SERVICE" ] || { foreign_reason="belongs to instance '$foreign_owner' (overrides $SERVICE)"; foreign_pat="${foreign_owner}\.env"; }
                ;;
        esac
        if [ -n "$foreign_reason" ]; then
            fail "EnvironmentFile $envf $foreign_reason"
            echo "  Fix: sudo sed -i '\\|^EnvironmentFile=.*${foreign_pat}|d' $(systemctl show -p FragmentPath --value "$SERVICE" 2>/dev/null || echo "/etc/systemd/system/$SERVICE.service")"
            echo "       sudo systemctl daemon-reload && sudo systemctl restart $SERVICE"
            FOREIGN_ENV_FOUND=true
        fi
    done <<< "$UNIT_ENV_FILES"
    if [ "$FOREIGN_ENV_FOUND" = false ] && [ -n "$UNIT_ENV_FILES" ]; then
        pass "EnvironmentFile entries all belong to $SERVICE"
    fi

    SERVICE_STATE=$(systemctl show -p ActiveState --value "$SERVICE" 2>/dev/null || echo "unknown")
    if systemctl is-active --quiet "$SERVICE"; then
        pass "$SERVICE service is running"

        MAIN_PID=$(systemctl show -p MainPID --value "$SERVICE" 2>/dev/null || echo "")
        if [ -n "$MAIN_PID" ] && [ "$MAIN_PID" != "0" ]; then
            if [ "$(id -u)" -eq 0 ]; then
                SERVICE_ENV_CMD=(cat "/proc/$MAIN_PID/environ")
            elif sudo -n true >/dev/null 2>&1; then
                SERVICE_ENV_CMD=(sudo -n cat "/proc/$MAIN_PID/environ")
            else
                SERVICE_ENV_CMD=()
            fi

            if [ "${#SERVICE_ENV_CMD[@]}" -gt 0 ]; then
                if "${SERVICE_ENV_CMD[@]}" 2>/dev/null | tr '\0' '\n' | grep -q '^ADMIN_API_KEY=.'; then
                    pass "Running service has ADMIN_API_KEY loaded"
                else
                    fail "Running service does not have ADMIN_API_KEY loaded"
                    echo "  Check EnvironmentFile, key file permissions, and service group membership."
                fi
            else
                warn "Could not read $SERVICE environment without sudo"
            fi
        fi

        # Everything above needs privileges the deploy user may not have, and none of
        # it can see the one failure mode that matters: the key file exists and is
        # readable by ROOT but not by the service user, so EnvironmentFile=- skips it
        # silently, the process starts, /health answers 200, and every admin route
        # returns 403. Ask the running process instead — this needs no privileges.
        if hiker_probe_admin_key_loaded "http://localhost:$SERVER_PORT"; then
            pass "Running process has ADMIN_API_KEY loaded (/api/auth/verify $HIKER_ADMIN_PROBE_CODE)"
        elif [ "$HIKER_ADMIN_PROBE_CODE" = "403" ]; then
            fail "Running process has NO ADMIN_API_KEY (/api/auth/verify returns 403, not 401)"
            SERVICE_USER=$(systemctl show -p User --value "$SERVICE" 2>/dev/null || echo "")
            echo "  $SECRET_FILE may be readable to root but not to the service user,"
            echo "  and a leading '-' on EnvironmentFile makes that silent. Check:"
            echo "    sudo systemctl cat $SERVICE | grep -E 'EnvironmentFile|^User=|^Group='"
            echo "    sudo ls -ld $HIKER_SECRET_DIR $SECRET_FILE"
            [ -n "$SERVICE_USER" ] && echo "    getent group $HIKER_SECRET_GROUP   # is $SERVICE_USER a member?"
            [ -n "$SERVICE_USER" ] && echo "    sudo usermod -aG $HIKER_SECRET_GROUP $SERVICE_USER && sudo systemctl restart $SERVICE"
            NEED_ADMIN_KEY_ENV=true
        else
            warn "Could not probe /api/auth/verify (HTTP $HIKER_ADMIN_PROBE_CODE) — is port $SERVER_PORT answering?"
        fi
    elif systemctl show -p ActiveState --value "$SERVICE" | grep -q "activating"; then
        warn "$SERVICE service is activating (it may take a moment to respond)"
    else
        fail "$SERVICE service is not running ($(systemctl show -p ActiveState --value "$SERVICE" || echo "unknown"))"
        NEED_SERVICE_START=true
        if [ "$FIX" = true ]; then
            echo "  Fix: sudo systemctl start $SERVICE"
        fi
    fi
else
    warn "systemctl not available (non-Linux?)"
fi

# 8b. Who actually owns the port?
echo ""
echo "--- Port Ownership ---"
PORT_OWNER_PID=$(hiker_port_owner_pid "$SERVER_PORT" || true)
UNIT_MAIN_PID=$(systemctl show -p MainPID --value "$SERVICE" 2>/dev/null || echo "")
if [ -n "$PORT_OWNER_PID" ] && [ -n "$UNIT_MAIN_PID" ] && [ "$UNIT_MAIN_PID" != "0" ] &&
   [ "$PORT_OWNER_PID" != "$UNIT_MAIN_PID" ]; then
    fail "Port $SERVER_PORT is owned by PID $PORT_OWNER_PID, but $SERVICE's MainPID is $UNIT_MAIN_PID"
    echo "  nginx is being served by a process this unit does not control. The unit then"
    echo "  dies on every start with EADDRINUSE and restart-loops, while the orphan keeps"
    echo "  answering with whatever environment it was started with (often no key):"
    ps -o pid,user,lstart,args -p "$PORT_OWNER_PID" --no-headers 2>/dev/null | sed 's/^/    /'
    OWNER_UNIT=$(hiker_process_unit "$PORT_OWNER_PID" || true)
    [ -n "$OWNER_UNIT" ] && echo "    owning unit: $OWNER_UNIT"
    if [ "$OWNER_UNIT" = "$SERVICE.service" ]; then
        echo "    that is $SERVICE's own process, so the unit is restart-looping rather than"
        echo "    being blocked by an orphan — read the journal for why it keeps dying."
    elif hiker_process_in_dir "$PORT_OWNER_PID" "$DIR"; then
        echo "    cwd is inside $DIR — a stale copy of this instance, safe to kill."
    else
        echo "    cwd is NOT under $DIR — do not kill it; two instances share this PORT."
    fi
    NEED_PORT_CONFLICT=true
elif [ -n "$PORT_OWNER_PID" ] && [ "${SERVICE_STATE:-}" != "active" ]; then
    fail "Port $SERVER_PORT is held by PID $PORT_OWNER_PID while $SERVICE is not active"
    ps -o pid,user,lstart,args -p "$PORT_OWNER_PID" --no-headers 2>/dev/null | sed 's/^/    /'
    OWNER_UNIT=$(hiker_process_unit "$PORT_OWNER_PID" || true)
    [ -n "$OWNER_UNIT" ] && echo "    owning unit: $OWNER_UNIT"
    if hiker_process_in_dir "$PORT_OWNER_PID" "$DIR"; then
        echo "    cwd is inside $DIR — a stale copy of this instance, safe to kill."
    else
        echo "    cwd is NOT under $DIR — do not kill it; two instances share this PORT."
    fi
    NEED_PORT_CONFLICT=true
elif [ -n "$PORT_OWNER_PID" ]; then
    pass "Port $SERVER_PORT is held by $SERVICE (PID $PORT_OWNER_PID)"
else
    warn "Could not determine what listens on port $SERVER_PORT (need ss or lsof)"
fi

# 9. Disk Space
echo ""
echo "--- Disk Space ---"
DISK_USAGE=$(df / --output=pcent | tail -1 | tr -dc '0-9')
if [ "$DISK_USAGE" -gt 90 ]; then
    fail "Disk space is critically low ($DISK_USAGE% used)"
else
    pass "Disk space is healthy ($DISK_USAGE% used)"
fi

# 10. SSL certificate
echo ""
echo "--- SSL ---"
if command -v certbot &>/dev/null; then
    CERT_LIST=$(sudo certbot certificates 2>/dev/null || true)
    if echo "$CERT_LIST" | grep -q "$DOMAIN"; then
        pass "SSL certificate exists for $DOMAIN"
        EXPIRY=$(echo "$CERT_LIST" | grep -A5 "$DOMAIN" | grep "expires" | head -1)
        if [ -n "$EXPIRY" ]; then
            echo "  $EXPIRY"
        fi
    else
        warn "No SSL certificate for $DOMAIN — run certbot --nginx -d $DOMAIN"
    fi
else
    warn "certbot not installed"
fi

# 11. HTTPS checks
echo ""
echo "--- HTTPS Check ---"
if command -v curl &>/dev/null; then
    # Use FRONTEND_URL if set, otherwise default to the domain root or app path
    if [ -z "$FRONTEND_URL" ]; then
        if [[ "$DOMAIN" == *".${PARENT_DOMAIN}" ]]; then
            FRONTEND_URL="https://$PARENT_DOMAIN/$APP_NAME/"
        else
            FRONTEND_URL="https://$DOMAIN/"
        fi
    fi

    # --- Frontend Check ---
    HTTPS_CODE=$(curl -sk --max-time 5 -o /dev/null -w "%{http_code}" "$FRONTEND_URL" 2>/dev/null | tr -d '[:space:]')
    if [[ "$HTTPS_CODE" =~ ^0+$ || -z "$HTTPS_CODE" ]]; then
        SUBPATH=$(echo "$FRONTEND_URL" | sed -E 's|^https?://[^/]+||')
        LOCAL_FRONTEND_URL="http://localhost:$SERVER_PORT$SUBPATH"
        LOCAL_HTTPS_CODE=$(curl -sk --max-time 5 -o /dev/null -w "%{http_code}" "$LOCAL_FRONTEND_URL" 2>/dev/null | tr -d '[:space:]')
        if [[ "$LOCAL_HTTPS_CODE" =~ ^0+$ || -z "$LOCAL_HTTPS_CODE" ]]; then
            HTTPS_CODE="000"
        elif [ "$LOCAL_HTTPS_CODE" = "200" ]; then
            warn "Public $FRONTEND_URL unreachable (DNS/NAT?), but $LOCAL_FRONTEND_URL is OK"
            HTTPS_CODE="200"
        else
            HTTPS_CODE="$LOCAL_HTTPS_CODE"
        fi
    fi

    if [ "$HTTPS_CODE" = "200" ]; then
        pass "HTTPS 200 from $FRONTEND_URL (frontend)"
    else
        fail "HTTPS $HTTPS_CODE from $FRONTEND_URL (frontend)"
    fi

    # --- Server Health Check ---
    HEALTH_CODE=$(curl -sk --max-time 5 -o /dev/null -w "%{http_code}" "https://$DOMAIN/health" 2>/dev/null | tr -d '[:space:]')
    if [[ "$HEALTH_CODE" =~ ^0+$ || -z "$HEALTH_CODE" ]]; then
        HEALTH_CODE=$(curl -sk --max-time 5 -o /dev/null -w "%{http_code}" "http://localhost:$SERVER_PORT/health" 2>/dev/null | tr -d '[:space:]')
        if [[ "$HEALTH_CODE" =~ ^0+$ || -z "$HEALTH_CODE" ]]; then
            HEALTH_CODE="000"
        elif [ "$HEALTH_CODE" = "200" ]; then
            warn "HTTPS $DOMAIN/health unreachable (DNS?), but http://localhost:$SERVER_PORT/health is OK"
            HEALTH_CODE="200"
        fi
    fi

    if [ "$HEALTH_CODE" = "200" ]; then
        pass "HTTPS 200 from /health (server)"
    else
        fail "HTTPS $HEALTH_CODE from /health (server)"
    fi

    # --- Manifest Check (server) ---
    MANIFEST_RESPONSE=$(curl -sk --max-time 5 -H "X-App-Name: $APP_NAME" "http://localhost:$SERVER_PORT/manifest.webmanifest" 2>/dev/null)
    if [ -n "$MANIFEST_RESPONSE" ]; then
        MANIFEST_NAME=$(echo "$MANIFEST_RESPONSE" | python3 -c "import sys,json; print(json.load(sys.stdin).get('name',''))" 2>/dev/null)
        if [ "$MANIFEST_NAME" = "$APP_NAME" ]; then
            pass "Manifest serves app name '$APP_NAME'"
        else
            fail "Manifest name is '$MANIFEST_NAME', expected '$APP_NAME'"
            echo "  Fix: check X-App-Name header in nginx config"
        fi
    else
        fail "Cannot fetch manifest from http://localhost:$SERVER_PORT/manifest.webmanifest"
    fi

    # --- Manifest Check (via nginx deployment path) ---
    MANIFEST_HTTPS_URL="${FRONTEND_URL%/}/manifest.webmanifest"
    PUBLIC_HOST=$(printf '%s\n' "$FRONTEND_URL" | sed -E 's|^https?://||; s|[:/].*||')
    MANIFEST_HTTPS_CODE=$(curl -sk --max-time 5 -o /dev/null -w "%{http_code}" "$MANIFEST_HTTPS_URL" 2>/dev/null | tr -d '[:space:]' || echo "")
    MANIFEST_HTTPS=$(curl -sk --max-time 5 "$MANIFEST_HTTPS_URL" 2>/dev/null || echo "")
    MANIFEST_FAILED=false

    if [[ "$MANIFEST_HTTPS_CODE" =~ ^0+$ || -z "$MANIFEST_HTTPS_CODE" || -z "$MANIFEST_HTTPS" ]]; then
        if [ -n "$PUBLIC_HOST" ] && curl --help all 2>/dev/null | grep -q -- '--resolve'; then
            LOCAL_NGINX_CODE=$(curl -sk --max-time 5 --resolve "$PUBLIC_HOST:443:127.0.0.1" -o /dev/null -w "%{http_code}" "$MANIFEST_HTTPS_URL" 2>/dev/null | tr -d '[:space:]' || echo "")
            LOCAL_NGINX_MANIFEST=$(curl -sk --max-time 5 --resolve "$PUBLIC_HOST:443:127.0.0.1" "$MANIFEST_HTTPS_URL" 2>/dev/null || echo "")
        else
            LOCAL_NGINX_CODE=""
            LOCAL_NGINX_MANIFEST=""
        fi

        if [ -n "$LOCAL_NGINX_MANIFEST" ]; then
            warn "Public $MANIFEST_HTTPS_URL unreachable (DNS/NAT?), but local nginx serves it"
            MANIFEST_HTTPS_CODE="$LOCAL_NGINX_CODE"
            MANIFEST_HTTPS="$LOCAL_NGINX_MANIFEST"
        else
            fail "Cannot fetch manifest via HTTPS ($MANIFEST_HTTPS_URL)"
            echo "  PWA install will fail. Check nginx and server."
            MANIFEST_FAILED=true
        fi
    fi

    if [ "$MANIFEST_FAILED" != true ]; then
        MANIFEST_HTTPS_NAME=$(echo "$MANIFEST_HTTPS" | python3 -c "import sys,json; print(json.load(sys.stdin).get('name',''))" 2>/dev/null)
        MANIFEST_HTTPS_START=$(echo "$MANIFEST_HTTPS" | python3 -c "import sys,json; print(json.load(sys.stdin).get('start_url',''))" 2>/dev/null)
        if [ "$MANIFEST_HTTPS_CODE" = "200" ] && [ "$MANIFEST_HTTPS_NAME" = "$APP_NAME" ]; then
            pass "Manifest via HTTPS ($MANIFEST_HTTPS_CODE, name='$APP_NAME')"
            if [ "$MANIFEST_HTTPS_START" = "/$APP_NAME/" ]; then
                pass "Manifest start_url is '/$APP_NAME/' (correct)"
            else
                fail "Manifest start_url is '$MANIFEST_HTTPS_START', expected '/$APP_NAME/'"
                echo "  PWA will open wrong URL. Check server manifest route."
            fi
        elif [ "$MANIFEST_HTTPS_CODE" != "200" ]; then
            fail "Manifest via HTTPS returns $MANIFEST_HTTPS_CODE (expected 200)"
            echo "  Fix: check nginx 'location ~ /manifest.webmanifest' proxy"
        else
            fail "Manifest via HTTPS name is '$MANIFEST_HTTPS_NAME', expected '$APP_NAME'"
            echo "  Fix: check nginx X-App-Name header for manifest proxy"
        fi
    fi

    # --- Port 80 is NOT ours (Cloudflare Tunnel) ---
    # Since 2026-12-01 hiker ships no :80 vhost at all: the tunnel posts these
    # names to http://localhost:80, where security's zz-http-bridge.conf is the
    # single legitimate listener (this project's RP5.md, "Rule 5"). Our stubs
    # listen on 8081. So an http: probe here is answered by the bridge, and the
    # old "HTTP redirects to HTTPS" expectation is no longer hiker's contract -
    # reporting it as a warning caused exactly the kind of well-meant "fix"
    # that re-armed the loop. Report only.
    HTTP_PROBE=$(curl -sk --max-time 5 -s -o /dev/null -w "%{http_code}" "http://$DOMAIN/" 2>/dev/null | tr -d '[:space:]')
    case "$HTTP_PROBE" in
        ''|*[!0-9]*|000)
            pass "Port-80 probe for $DOMAIN: no direct answer (http is the tunnel bridge's job, not a hiker vhost)"
            ;;
        *)
            pass "Port-80 probe for $DOMAIN: HTTP $HTTP_PROBE (answered by the tunnel bridge, not a hiker vhost)"
            ;;
    esac
else
    warn "curl not available — skipping HTTPS check"
fi

# Summary
echo ""
echo "=== Summary ==="
# Compute app URL for display
if [ -z "$FRONTEND_URL" ]; then
    if [[ "$DOMAIN" == *".${PARENT_DOMAIN}" ]]; then
        APP_URL="https://$PARENT_DOMAIN/$APP_NAME/"
    else
        APP_URL="https://$DOMAIN/"
    fi
else
    APP_URL="$FRONTEND_URL"
fi
if [ $ERRORS -eq 0 ] && [ $WARNINGS -eq 0 ]; then
    echo -e "${GREEN}All checks passed.${NC}"
elif [ $ERRORS -eq 0 ]; then
    echo -e "${YELLOW}No errors, $WARNINGS warning(s).${NC}"
else
    echo -e "${RED}$ERRORS error(s), $WARNINGS warning(s).${NC}"
    echo ""

    # Diagnostic info when there are errors
    echo "--- Diagnostics ---"
    echo ""
    echo "Service status:"
    if sudo systemctl is-active "$SERVICE" 2>/dev/null; then
        echo "  Running"
    else
        echo "  NOT running"
        NEED_SERVICE_START=true
    fi
    echo ""
    echo "Nginx status:"
    if sudo systemctl is-active nginx 2>/dev/null; then
        echo "  Running"
    else
        echo "  NOT running"
        NEED_NGINX_RELOAD=true
    fi
    echo ""
    echo "Nginx config test:"
    sudo nginx -t 2>&1
    echo ""
    echo "Nginx sites-enabled:"
    ls -la /etc/nginx/sites-enabled/ 2>/dev/null || echo "  No sites-enabled directory"
    echo ""
    echo "Nginx proxy_pass:"
    grep -n "proxy_pass" "$NGINX_CONF" 2>/dev/null || echo "  No proxy_pass found"
    echo ""
    echo "Conflicting server names:"
    grep -rl "server_name $DOMAIN" /etc/nginx/sites-enabled/ 2>/dev/null | wc -l | xargs -I{} echo "  {} file(s) found"
    grep -rl "server_name $DOMAIN" /etc/nginx/sites-enabled/ 2>/dev/null | while read -r f; do echo "    - $f"; done
    echo ""
    echo "Local server health test:"
    LOCAL_HEALTH=$(curl -sk --max-time 5 -o /dev/null -w "%{http_code}" "http://localhost:$SERVER_PORT/health" 2>/dev/null | tr -d '[:space:]' || echo "000")
    echo "  HTTP $LOCAL_HEALTH"
    echo ""
    echo "Direct server health (port $SERVER_PORT):"
    DIRECT_HEALTH=$(curl -s --max-time 5 -o /dev/null -w "%{http_code}" "http://localhost:$SERVER_PORT/health" 2>/dev/null | tr -d '[:space:]' || echo "000")
    echo "  HTTP $DIRECT_HEALTH"
    echo ""
    echo "Quick fixes:"
    if [ "$NEED_DEPS" = true ]; then
        echo "  npm install && (cd server && npm install)"
    fi
    if [ "$NEED_BUILD" = true ] || [ "$NEED_SERVER_BUILD" = true ]; then
        echo "  npm run build:all"
    fi
    if [ "$NEED_ENV" = true ]; then
        echo "  cp server/.env.example server/.env && nano server/.env"
    fi
    if [ "$NEED_ADMIN_KEY_ENV" = true ]; then
        echo "  sudo systemctl cat $SERVICE | grep -E 'EnvironmentFile|^User=|^Group='"
        echo "  sudo usermod -aG $HIKER_SECRET_GROUP \$(systemctl show -p User --value $SERVICE)"
        echo "  sudo systemctl daemon-reload && sudo systemctl restart $SERVICE"
    fi
    if [ "$NEED_PORT_CONFLICT" = true ]; then
        echo "  If the PID above is a stale copy of $DIR:"
        echo "    sudo kill $PORT_OWNER_PID"
        echo "    sudo systemctl reset-failed $SERVICE && sudo systemctl restart $SERVICE"
        echo "  If it is a DIFFERENT instance, do NOT kill it — one of them needs its own"
        echo "  PORT in server/.env, then re-run the deploy so nginx proxy_pass follows."
    fi
    if [ "$NEED_NGINX_CONF" = true ]; then
        echo "  sudo cp deploy/hiker.conf $NGINX_CONF"
        echo "  sudo sed -i \"s/server_name .*/server_name $DOMAIN;/\" $NGINX_CONF"
    fi
    if [ "$NEED_NGINX_ENABLE" = true ]; then
        echo "  sudo ln -s $NGINX_CONF $NGINX_ENABLED"
    fi
    if [ "$NEED_NGINX_RELOAD" = true ]; then
        echo "  sudo nginx -t && sudo systemctl reload nginx"
    fi
    CONFLICT_COUNT=$(grep -rl "server_name $DOMAIN" /etc/nginx/sites-enabled/ 2>/dev/null | wc -l)
    if [ "$CONFLICT_COUNT" -gt 1 ]; then
        echo "  Remove conflicting configs:"
        grep -rl "server_name $DOMAIN" /etc/nginx/sites-enabled/ 2>/dev/null | while read -r f; do echo "    sudo rm $f"; done
        echo "  sudo systemctl reload nginx"
    fi
    if [ "$NEED_SERVICE_START" = true ]; then
        echo "  sudo systemctl enable --now $SERVICE"
    fi
    if [ "$DIRECT_HEALTH" != "200" ]; then
        echo "  sudo systemctl restart $SERVICE"
    fi
fi

# Show the public URL and write a protected access URL only to a mode-0600 file.
# The URL is not echoed because the terminal, shell history, and CI logs may retain it.
echo ""
echo "--- Access ---"
ADMIN_KEY=$(hiker_read_env_value ADMIN_API_KEY "$SECRET_FILE" server/.env || true)
if [ -n "$ADMIN_KEY" ]; then
    umask 077
    ACCESS_URL_FILE="$HOME/hiker-access-url-${SERVICE}.txt"
    printf '%s#apikey=%s\n' "$APP_URL" "$ADMIN_KEY" > "$ACCESS_URL_FILE"
    chmod 600 "$ACCESS_URL_FILE" 2>/dev/null || true
    echo "  $APP_URL"
    echo "  Protected access URL written to: $ACCESS_URL_FILE"
    echo "  Securely delete the access URL file after copying it."
else
    echo "  $APP_URL"
fi

exit $ERRORS
