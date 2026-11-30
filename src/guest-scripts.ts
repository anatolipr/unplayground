// Shell snippets for the Alpine guest, shared by the IDE (linux.ts) and the
// library (lib/linux.ts). No imports, so the library can use them without
// pulling in unkernel.

/** npm is in Alpine's community repository, which the image leaves off. Run as root. */
export const ENABLE_COMMUNITY =
  "grep -q community /etc/apk/repositories || sed 's#/main$#/community#' /etc/apk/repositories | head -1 >> /etc/apk/repositories";

/**
 * /usr/local/bin/{node,npm,npx}: Node and npm from Alpine (apk), installed on
 * first use. Without these, a shell finds unkernel's kw shim
 * (/usr/lib/kw/bin, last on PATH), which downloads Node from
 * unofficial-builds.nodejs.org, a host the IDE's proxy does not allow.
 */
export const NODE_WRAPPER = `#!/bin/sh
# unkernel IDE: node, npm and npx come from Alpine's packages.
name=\$(basename "\$0")
if [ ! -x "/usr/bin/\$name" ]; then
  echo "[\$name] first use: installing nodejs and npm with apk (about 10 s)..." >&2
  grep -q community /etc/apk/repositories || sed 's#/main\$#/community#' /etc/apk/repositories | head -1 | sudo tee -a /etc/apk/repositories >/dev/null
  if ! sudo apk add --no-progress -q nodejs npm >&2; then
    echo "[\$name] apk add failed: the VM has no network. Turn it on with the Network button in the IDE toolbar." >&2
    exit 127
  fi
fi
exec "/usr/bin/\$name" "\$@"
`;

/** Installs NODE_WRAPPER as /usr/local/bin/{node,npm,npx} (stdin: NODE_WRAPPER). Run as root. */
export const INSTALL_NODE_WRAPPER =
  "cat > /usr/local/bin/node && chmod 755 /usr/local/bin/node && ln -sf node /usr/local/bin/npm && ln -sf node /usr/local/bin/npx";
