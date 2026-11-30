#!/bin/sh
set -eu

desktop_file="/usr/share/applications/opencode-go-widget.desktop"
sandbox="/opt/OpenCode Go Widget/chrome-sandbox"
launcher="/usr/local/bin/opencode-go-widget-launcher"

cat > "$launcher" <<'EOF'
#!/bin/sh
export ELECTRON_OZONE_PLATFORM_HINT=x11
exec "/opt/OpenCode Go Widget/opencode-go-widget" --ozone-platform=x11 --disable-gpu --no-sandbox "$@"
EOF
chmod 755 "$launcher"

if [ -f "$desktop_file" ]; then
  sed -i 's|^Exec=.*|Exec=/usr/local/bin/opencode-go-widget-launcher %U|' "$desktop_file"
  command -v update-desktop-database >/dev/null 2>&1 &&
    update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
fi

# Electron requires the setuid sandbox helper to be owned by root with mode 4755.
if [ -f "$sandbox" ]; then
  chown root:root "$sandbox"
  chmod 4755 "$sandbox"
fi
