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

/**
 * Plain-HTTP package sources, so the IDE can answer the guest's requests
 * itself (unkernel's net "routes": the page fetch()es them) and no proxy
 * server is needed. registry.npmjs.org sends CORS headers, so the page
 * fetches it directly. Alpine's mirror does not, so it goes through a
 * same-origin /mirror/ function. npm rewrites tarball URLs to the
 * configured registry (replace-registry-host), and package-lock.json keeps
 * the usual https:// URLs. Run as root.
 */
export const USE_HTTP_SOURCES = [
  "sed -i 's#^https://dl-cdn.alpinelinux.org#http://dl-cdn.alpinelinux.org#' /etc/apk/repositories",
  // fetch-retries: one failed request in the browser (a dropped connection) otherwise ends npm install.
  "printf 'registry=http://registry.npmjs.org/\\nfetch-retries=5\\nfetch-retry-mintimeout=2000\\nfetch-retry-maxtimeout=20000\\n' > /etc/npmrc",
  "mkdir -p /usr/etc && cp /etc/npmrc /usr/etc/npmrc",
].join(" && ");

/** unkernel net routes for USE_HTTP_SOURCES; `mirror` is the same-origin base for dl-cdn.alpinelinux.org. */
export function packageRoutes(mirror: string): Record<string, string> {
  return {
    "registry.npmjs.org": "https://registry.npmjs.org",
    "dl-cdn.alpinelinux.org": mirror.replace(/\/+$/, ""),
  };
}

/** The paths the /mirror/ function may fetch from dl-cdn.alpinelinux.org. */
export const MIRROR_ALLOWED = /^\/alpine\/(v\d+\.\d+|edge)\/(main|community)\/(aarch64|noarch)\/[\w.+~-]+$/;

// --- Python and Java (pip, Maven) -------------------------------------------------

/**
 * unkernel net routes for pip and Maven, next to packageRoutes(). `origin` is
 * the site that serves /pypi/, /pypi-files/ and /maven/ (src/package-proxy.ts).
 */
export function languageRoutes(origin: string): Record<string, string> {
  const o = origin.replace(/\/+$/, "");
  return {
    "pypi.org": `${o}/pypi`,
    // Same-origin, not the CORS host itself: see proxyPypiFiles (package-proxy.ts).
    "files.pythonhosted.org": `${o}/pypi-files`,
    "repo.maven.apache.org": `${o}/maven`,
    "repo1.maven.org": `${o}/maven`,
  };
}

/** pip uses plain-HTTP PyPI (answered by the page; see languageRoutes). Run as root. */
export const PIP_CONFIG = [
  "mkdir -p /etc",
  "printf '[global]\\nindex-url = http://pypi.org/simple/\\ntrusted-host = pypi.org files.pythonhosted.org\\ndisable-pip-version-check = true\\n' > /etc/pip.conf",
].join(" && ");

/**
 * Maven uses plain-HTTP Maven Central (answered by the page). The mirror
 * replaces every repository, and <blocked>false</blocked> keeps Maven's
 * default HTTP blocker from refusing it. Written for the user "user".
 */
export const MAVEN_SETTINGS = `<settings>
  <mirrors>
    <mirror>
      <id>unplayground-central</id>
      <mirrorOf>*</mirrorOf>
      <url>http://repo.maven.apache.org/maven2</url>
      <blocked>false</blocked>
    </mirror>
  </mirrors>
</settings>
`;

/**
 * Gradle's init script: every Maven Central (and Gradle plugin portal)
 * repository becomes plain-HTTP Maven Central, which the page answers. The
 * VM cannot reach the plugin portal, so plugins resolve from Maven Central
 * too (Spring Boot's are there; Micronaut's Gradle plugin is not).
 */
export const GRADLE_INIT = `// unplayground: Maven Central over plain HTTP (the page answers it). The VM reaches nothing else.
def central = 'http://repo.maven.apache.org/maven2/'
def useCentral = { RepositoryHandler repos ->
    repos.configureEach { r ->
        if (r instanceof MavenArtifactRepository && r.url?.host in ['repo.maven.apache.org', 'repo1.maven.org', 'plugins.gradle.org']) {
            r.url = central
            r.allowInsecureProtocol = true
        }
    }
}
beforeSettings { s ->
    // First in the list, so plugins never fall back to the plugin portal.
    s.pluginManagement.repositories.maven { url = central; allowInsecureProtocol = true; name = 'unplaygroundCentral' }
    useCentral(s.pluginManagement.repositories)
    useCentral(s.dependencyResolutionManagement.repositories)
    useCentral(s.buildscript.repositories)
}
allprojects {
    useCentral(buildscript.repositories)
    useCentral(repositories)
}
`;

/**
 * Gradle's own settings in the VM. The daemon stays (a warm daemon makes the
 * next build fast) with the same fast-start JVM flags as Maven; /work is an
 * in-memory mount, so no file-system watching there.
 */
export const GRADLE_PROPERTIES = [
  "org.gradle.jvmargs=-Xmx512m -XX:TieredStopAtLevel=1 -XX:+UseSerialGC -Xshare:auto",
  "org.gradle.vfs.watch=false",
  "org.gradle.welcome=never",
  "",
].join("\n");

/** Installs GRADLE_INIT (stdin) and GRADLE_PROPERTIES in /home/user/.gradle. Run as root; not chown -R: the caches there grow large. */
export const INSTALL_GRADLE_SETTINGS =
  `mkdir -p /home/user/.gradle/init.d && cat > /home/user/.gradle/init.d/unplayground.gradle && printf '${GRADLE_PROPERTIES.replaceAll("\n", "\\n")}' > /home/user/.gradle/gradle.properties && chown user:user /home/user/.gradle /home/user/.gradle/init.d /home/user/.gradle/init.d/unplayground.gradle /home/user/.gradle/gradle.properties`;

/** Installs MAVEN_SETTINGS (stdin) as /home/user/.m2/settings.xml. Run as root. */
export const INSTALL_MAVEN_SETTINGS =
  "mkdir -p /home/user/.m2 && cat > /home/user/.m2/settings.xml && chown -R user:user /home/user/.m2";
