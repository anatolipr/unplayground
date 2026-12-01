// Runtimes: what a project is built and run with in the Linux guest.
//
// Node is the original path (esbuild in the page, npm and vite dev in the
// guest) and keeps its own code in ide-app.ts. Python and Java are described
// here as data: the Alpine packages they need and the shell commands for
// each action (install, build, run, test) and for the app server that the
// preview shows. A project can override the commands in /unplayground.json:
//
//   { "runtime": "python",
//     "actions": { "test": "python -m pytest -q" },
//     "app": { "cmd": "python app.py", "port": 5000 } }

export type RuntimeId = "node" | "python" | "java";

/** A command the toolbar, the palette and MCP's run_action offer. */
export type Action = { id: string; label: string; cmd: string; tip: string };

/** A long-running server in the guest that the preview shows. */
export type AppSpec = { cmd: string; port: number; label: string; show?: string };

export type ProjectView = {
  id: string;
  paths: string[];
  readText(path: string): string | undefined;
};

export type Runtime = {
  id: RuntimeId;
  label: string;
  /** Alpine packages (installed once; the VM's disk keeps them). */
  packages(p: ProjectView): string[];
  /** The packages are in Alpine's community repository. */
  community: boolean;
  /** Does the project look like one of this runtime's? */
  detect(p: ProjectView): boolean;
  actions(p: ProjectView): Action[];
  app(p: ProjectView): AppSpec | undefined;
};

export type Overrides = {
  runtime?: RuntimeId;
  actions?: Record<string, string>;
  app?: { cmd: string; port: number; label?: string };
};

export const OVERRIDES_FILE = "/unplayground.json";

export function readOverrides(p: ProjectView): Overrides {
  try {
    const o = JSON.parse(p.readText(OVERRIDES_FILE) ?? "{}");
    return o && typeof o === "object" ? (o as Overrides) : {};
  } catch {
    return {};
  }
}

/** Per-project caches on the VM's persistent disk (like node_modules). */
export const cacheDir = (projectId: string) => `/home/user/.cache/unplayground/${projectId.replace(/[^\w.-]/g, "_")}`;

const has = (p: ProjectView, path: string) => p.paths.includes(path);
const any = (p: ProjectView, re: RegExp) => p.paths.some((x) => re.test(x));

// --- Node (the original path; its actions are ide-app.ts's npm/vite code) ---------------

const node: Runtime = {
  id: "node",
  label: "Node",
  packages: () => ["nodejs", "npm"],
  community: true,
  detect: (p) => has(p, "/package.json") || any(p, /\.(ts|tsx|js|jsx|mjs)$/),
  actions: () => [
    { id: "bundle", label: "Bundle (fast)", cmd: "", tip: "esbuild in the page" },
    { id: "install", label: "npm install", cmd: "npm install --no-audit --no-fund", tip: "Install dependencies in Linux" },
    { id: "build", label: "npm run build", cmd: "npm run build", tip: "Run the build script in Linux" },
  ],
  app: () => ({ cmd: "vite dev", port: 5173, label: "vite dev" }),
};

// --- Python -------------------------------------------------------------------------

/**
 * Runs a command with the project's venv on PATH (made on first use; it
 * takes about 40 s in the VM). Projects without requirements use the
 * system python3 and skip it.
 */
function inVenv(p: ProjectView, cmd: string): string {
  if (!pyInstall(p) && !readOverrides(p).actions) return `alias python=python3 pip="python3 -m pip"; ${cmd.replace(/(^|&& |; )python /g, "$1python3 ")}`;
  const v = `${cacheDir(p.id)}/venv`;
  return `[ -x ${v}/bin/python ] || python3 -m venv ${v} || exit 1; export VIRTUAL_ENV=${v} PATH=${v}/bin:$PATH; ${cmd}`;
}

function pyInstall(p: ProjectView): string | undefined {
  if (has(p, "/requirements.txt")) return "pip install -r requirements.txt";
  if (has(p, "/pyproject.toml")) return "pip install -e .";
  return undefined;
}

const python: Runtime = {
  id: "python",
  label: "Python",
  packages: () => ["python3", "py3-pip"],
  community: false,
  detect: (p) => has(p, "/requirements.txt") || has(p, "/pyproject.toml") || has(p, "/manage.py") || any(p, /^\/[^/]+\.py$/),
  actions(p) {
    const out: Action[] = [];
    const install = pyInstall(p);
    const stamp = has(p, "/requirements.txt") ? ` && cp requirements.txt ${cacheDir(p.id)}/venv/.requirements.txt` : "";
    if (install) out.push({ id: "install", label: "pip install", cmd: inVenv(p, install + stamp), tip: "Install requirements into the project's venv (kept in this browser)" });
    const main = ["/main.py", "/app.py"].find((m) => has(p, m));
    if (main && !has(p, "/manage.py")) out.push({ id: "run", label: `Run ${main.slice(1)}`, cmd: inVenv(p, `python ${main.slice(1)}`), tip: "Run the script; output goes to the build log" });
    const reqs = p.readText("/requirements.txt") ?? "";
    const test = has(p, "/manage.py") ? "python manage.py test" : /^pytest\b/m.test(reqs) ? "python -m pytest -q" : "python -m unittest discover -v";
    out.push({ id: "test", label: "Test", cmd: inVenv(p, test), tip: test });
    return out;
  },
  app(p) {
    if (!has(p, "/manage.py")) return undefined;
    // pip install again only when requirements.txt changed (pip's own start-up is slow in the VM).
    const stamp = `${cacheDir(p.id)}/venv/.requirements.txt`;
    const install = has(p, "/requirements.txt")
      ? `{ cmp -s requirements.txt ${stamp} || { pip install -q -r requirements.txt && cp requirements.txt ${stamp}; }; } && `
      : "";
    return {
      show: "python manage.py runserver 127.0.0.1:8000",
      cmd: inVenv(p, `${install}exec python manage.py runserver 127.0.0.1:8000`),
      port: 8000,
      label: "Django",
    };
  },
};

// --- Java ---------------------------------------------------------------------------

/** The class with a main method: package + file name (plain javac projects). */
function mainClass(p: ProjectView): string | undefined {
  const files = p.paths.filter((x) => x.endsWith(".java"));
  const pick = files.find((f) => f.endsWith("/Main.java")) ?? files.find((f) => /static\s+void\s+main\s*\(/.test(p.readText(f) ?? ""));
  if (!pick) return undefined;
  const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(p.readText(pick) ?? "")?.[1];
  const cls = pick.split("/").pop()!.replace(/\.java$/, "");
  return pkg ? `${pkg}.${cls}` : cls;
}

/** A Gradle build (and no pom.xml: with both, Maven wins). */
const isGradle = (p: ProjectView) => !has(p, "/pom.xml") && (has(p, "/build.gradle") || has(p, "/build.gradle.kts"));
/** The build file's text: pom.xml or build.gradle(.kts). */
const buildText = (p: ProjectView) => p.readText("/pom.xml") ?? p.readText("/build.gradle") ?? p.readText("/build.gradle.kts") ?? "";
const isSpring = (p: ProjectView) => /spring-boot|org\.springframework\.boot/.test(buildText(p));
const isMicronaut = (p: ProjectView) => /io\.micronaut/.test(buildText(p));

/**
 * The JDK a project needs: Java 25 (Micronaut 4, new Spring) gets OpenJDK 25, the rest OpenJDK 21.
 * Gradle projects always get 21: Alpine's Gradle (8.14) does not run on Java 25.
 */
export function jdkFor(p: ProjectView): "21" | "25" {
  if (isGradle(p)) return "21";
  const pom = p.readText("/pom.xml") ?? "";
  const m = /<(java\.version|jdk\.version|maven\.compiler\.release|release)>\s*(\d+)\s*</.exec(pom);
  return m && Number(m[2]) > 21 ? "25" : "21";
}

/** JVM flags that shorten start-up in the emulated guest: C1 only (no C2 compiler threads), serial GC, CDS. */
const JVM = "-XX:TieredStopAtLevel=1 -XX:+UseSerialGC -Xshare:auto";

/**
 * Every Java command runs with that JDK first on PATH (both may be
 * installed), and Maven's own JVM with the same fast-start flags: a short
 * Maven run otherwise spends much of the emulated CPU on the C2 compiler.
 */
const withJdk = (p: ProjectView, cmd: string) => {
  const home = `/usr/lib/jvm/java-${jdkFor(p)}-openjdk`;
  return `export JAVA_HOME=${home} PATH=${home}/bin:$PATH MAVEN_OPTS="${JVM}" GRADLE_OPTS="${JVM}"; ${cmd}`;
};
const JAR = "$(ls target/*.jar | grep -v original | head -1)";

/**
 * Gradle, with its per-project cache (.gradle/) on the VM's disk: /work is
 * an in-memory mount that syncs to the project, and that cache is
 * thousands of small files.
 */
const gradle = (p: ProjectView) => `gradle --console=plain --project-cache-dir ${cacheDir(p.id)}/gradle`;
/** Written after a successful Gradle build, for the "nothing changed" check. */
const GRADLE_STAMP = "build/.unplayground-built";
const gradleFresh = `[ -e ${GRADLE_STAMP} ] && [ -z "$(find src build.gradle build.gradle.kts settings.gradle settings.gradle.kts gradle.properties -newer ${GRADLE_STAMP} -type f 2>/dev/null | head -1)" ]`;

/**
 * What a Gradle project packages and how it starts: Spring Boot's runnable
 * jar (bootJar), or the "application" plugin's start script (installDist,
 * as Micronaut does without its own plugin). Plain libraries have none.
 */
function gradleTarget(p: ProjectView): { task: string; run: (jvm: string, args: string) => string; show: string } | undefined {
  const b = buildText(p);
  if (/org\.springframework\.boot/.test(b)) {
    const jar = "$(ls build/libs/*.jar | grep -v -- '-plain\\.jar$' | head -1)";
    return { task: "bootJar", run: (jvm, args) => `exec java ${jvm} -jar ${jar} ${args}`, show: "java -jar build/libs/*.jar" };
  }
  if (/['"](io\.micronaut\.)?application['"]|^\s*application\s*\{/m.test(b)) {
    const name = /rootProject\.name\s*=\s*['"]([^'"]+)['"]/.exec(p.readText("/settings.gradle") ?? p.readText("/settings.gradle.kts") ?? "")?.[1] ?? "<name>";
    const bin = "$(ls build/install/*/bin/* | grep -v '\\.bat$' | head -1)";
    return { task: "installDist", run: (jvm, args) => `export JAVA_OPTS="${jvm}"; exec ${bin} ${args}`, show: `build/install/${name}/bin/${name}` };
  }
  return undefined;
}

/** Build with Gradle unless nothing changed since the last build. */
const gradleBuild = (p: ProjectView, task: string) =>
  `if ${gradleFresh}; then echo "build/ is up to date: skipping gradle ${task}"; else ${gradle(p)} ${task} && touch ${GRADLE_STAMP} || exit 1; fi`;

const java: Runtime = {
  id: "java",
  label: "Java",
  packages: (p) => [`openjdk${jdkFor(p)}-jdk`, ...(has(p, "/pom.xml") ? ["maven"] : isGradle(p) ? ["gradle"] : [])],
  community: true,
  detect: (p) => has(p, "/pom.xml") || has(p, "/build.gradle") || has(p, "/build.gradle.kts") || any(p, /\.java$/),
  actions(p) {
    return javaActions(p).map((a) => ({ ...a, cmd: withJdk(p, a.cmd) }));
  },
  app(p) {
    const a = javaApp(p);
    return a && { ...a, cmd: withJdk(p, a.cmd) };
  },
};

function javaActions(p: ProjectView): Action[] {
  if (isGradle(p)) {
    const t = gradleTarget(p);
    const task = t?.task ?? "assemble";
    const out: Action[] = [
      { id: "build", label: `gradle ${task}`, cmd: `${gradle(p)} ${task} && touch ${GRADLE_STAMP}`, tip: "Compile and package into build/" },
      { id: "test", label: "gradle test", cmd: `${gradle(p)} test`, tip: "Run the tests" },
    ];
    if (t && !isSpring(p) && !isMicronaut(p)) out.push({ id: "run", label: "Run", cmd: `${gradleBuild(p, t.task)}; ${t.run(JVM, "")}`, tip: "Build and run" });
    return out;
  }
  if (has(p, "/pom.xml")) {
    const out: Action[] = [
      { id: "install", label: "mvn dependencies", cmd: "mvn -B dependency:resolve dependency:resolve-plugins", tip: "Download dependencies from Maven Central (kept in this browser)" },
      { id: "build", label: "mvn package", cmd: "mvn -B package -DskipTests", tip: "Compile and package into target/" },
      { id: "test", label: "mvn test", cmd: "mvn -B test", tip: "Run the tests" },
    ];
    if (!isSpring(p) && !isMicronaut(p)) out.push({ id: "run", label: "Run jar", cmd: `mvn -B -q package -DskipTests && java ${JVM} -jar ${JAR}`, tip: "Package and run" });
    return out;
  }
  const main = mainClass(p);
  const compile = "rm -rf out && mkdir -p out && javac -d out $(find . -name '*.java' -not -path './out/*')";
  return [
    { id: "build", label: "javac", cmd: compile, tip: "Compile every .java file into out/" },
    ...(main ? [{ id: "run", label: `Run ${main}`, cmd: `${compile} && java ${JVM} -cp out ${main}`, tip: "Compile and run" }] : []),
  ];
}

function javaApp(p: ProjectView): AppSpec | undefined {
  if (!(isSpring(p) || isMicronaut(p))) return undefined;
  if (isGradle(p)) {
    const t = gradleTarget(p);
    if (!t) return undefined;
    const props = isMicronaut(p) ? " -Dmicronaut.server.host=127.0.0.1 -Dmicronaut.server.port=8080" : "";
    // Lazy beans: Spring starts noticeably faster on the emulated CPU (beans are made on first use).
    const args = isSpring(p) ? "--server.address=127.0.0.1 --server.port=8080 --spring.main.lazy-initialization=true" : "";
    return {
      show: `${t.show}${isSpring(p) ? " --server.port=8080" : ""}`,
      cmd: `${gradleBuild(p, t.task)}; ${t.run(JVM + props, args)}`,
      port: 8080,
      label: isSpring(p) ? "Spring Boot" : "Micronaut",
    };
  }
  if (!has(p, "/pom.xml")) return undefined;
  // Package again only when a source is newer than the jar: Maven alone takes minutes in the VM.
  const fresh = `[ -n "$(ls target/*.jar 2>/dev/null)" ] && [ -z "$(find src pom.xml -newer ${JAR} -type f 2>/dev/null | head -1)" ]`;
  // Lazy beans: Spring starts noticeably faster on the emulated CPU (beans are made on first use).
  const flags = isSpring(p) ? "--server.address=127.0.0.1 --server.port=8080 --spring.main.lazy-initialization=true" : "";
  const props = isMicronaut(p) ? "-Dmicronaut.server.host=127.0.0.1 -Dmicronaut.server.port=8080" : "";
  return {
    show: `java -jar target/*.jar${isSpring(p) ? " --server.port=8080" : ""}`,
    cmd: `{ ${fresh} && echo "target/ is up to date: skipping mvn package"; } || mvn -B package -Dmaven.test.skip=true || exit 1; exec java ${JVM} ${props} -jar ${JAR} ${flags}`,
    port: 8080,
    label: isSpring(p) ? "Spring Boot" : "Micronaut",
  };
}

export const RUNTIMES: Record<RuntimeId, Runtime> = { node, python, java };
export const RUNTIME_IDS: RuntimeId[] = ["node", "python", "java"];

/** The project's runtime: /unplayground.json, else Python or Java files without a package.json, else Node. */
export function detectRuntime(p: ProjectView): RuntimeId {
  const o = readOverrides(p).runtime;
  if (o && o in RUNTIMES) return o;
  if (has(p, "/package.json")) return "node";
  if (java.detect(p)) return "java";
  if (python.detect(p)) return "python";
  return "node";
}

/** Actions with /unplayground.json applied (it can change or add commands, not Node's). */
export function actionsFor(rt: RuntimeId, p: ProjectView): Action[] {
  const list = RUNTIMES[rt].actions(p);
  if (rt === "node") return list;
  const o = readOverrides(p).actions ?? {};
  for (const [id, cmd] of Object.entries(o)) {
    const wrapped = rt === "python" ? inVenv(p, cmd) : cmd;
    const i = list.findIndex((a) => a.id === id);
    if (i >= 0) list[i] = { ...list[i], cmd: wrapped, tip: cmd };
    else list.push({ id, label: id, cmd: wrapped, tip: cmd });
  }
  return list;
}

export function appFor(rt: RuntimeId, p: ProjectView): AppSpec | undefined {
  if (rt === "node") return RUNTIMES.node.app(p);
  const o = readOverrides(p).app;
  if (o?.cmd && o.port) return { cmd: rt === "python" ? inVenv(p, o.cmd) : o.cmd, port: o.port, label: o.label ?? `app :${o.port}` };
  return RUNTIMES[rt].app(p);
}

// --- Run: one button, every step in order ---------------------------------------------

/** One step of Run. `cmd` runs in /work; a step without cmd is done by the IDE (Linux, packages, the app server). */
export type RunStep = { id: string; label: string; cmd?: string; hint?: string; /** The command as a person would type it (shown; cmd has the setup around it). */ show?: string };

/**
 * What Run does for a Python or Java project: its steps (each skips itself
 * when there is nothing to do), then either an app server for the preview
 * or a program whose output goes to the log. Node's Run is in ide-app.ts
 * (npm install when needed, then vite dev).
 */
export function runPlan(rt: RuntimeId, p: ProjectView): { steps: RunStep[]; app?: AppSpec; finalCmd?: RunStep } {
  const app = appFor(rt, p);
  const acts = actionsFor(rt, p);
  const act = (id: string) => acts.find((a) => a.id === id);
  const steps: RunStep[] = [];
  if (rt === "python") {
    if (pyInstall(p)) {
      const v = `${cacheDir(p.id)}/venv`;
      const stamp = `${v}/.requirements.txt`;
      const req = has(p, "/requirements.txt") ? "requirements.txt" : "pyproject.toml";
      steps.push({
        id: "deps", label: "Dependencies", show: pyInstall(p),
        cmd: inVenv(p, `if cmp -s ${req} ${stamp}; then echo "Dependencies are up to date."; else ${pyInstall(p)} && cp ${req} ${stamp}; fi`),
        hint: "pip installs the packages in requirements.txt into the project's venv. The first time takes a minute or two.",
      });
    }
    if (app) return { steps, app };
    const run = act("run");
    const main = ["/main.py", "/app.py"].find((m) => has(p, m));
    return { steps, finalCmd: run && { id: "run", label: run.label, cmd: run.cmd, show: main && `python3 ${main.slice(1)}` } };
  }
  if (rt === "java") {
    const build = act("build");
    if (isGradle(p)) {
      const t = gradleTarget(p);
      const task = t?.task ?? "assemble";
      steps.push({
        id: "build", label: "Build (Gradle)", show: `gradle ${task}`,
        cmd: withJdk(p, gradleBuild(p, task)),
        hint: "Gradle compiles and packages the app. The first build installs Gradle, starts its daemon and downloads dependencies from Maven Central (several minutes); later builds reuse them.",
      });
      if (app) return { steps, app };
      return { steps, finalCmd: t && { id: "run", label: "Run", cmd: withJdk(p, t.run(JVM, "")), show: t.show } };
    }
    if (has(p, "/pom.xml")) {
      const fresh = `[ -n "$(ls target/*.jar 2>/dev/null)" ] && [ -z "$(find src pom.xml -newer ${JAR} -type f 2>/dev/null | head -1)" ]`;
      steps.push({
        id: "build", label: "Build (Maven)", show: "mvn -B package -Dmaven.test.skip=true",
        // -Dmaven.test.skip: tests are not even compiled (Test does that); -DskipTests still compiles them.
        cmd: withJdk(p, `if ${fresh}; then echo "target/ is up to date."; else mvn -B package -Dmaven.test.skip=true; fi`),
        hint: "Maven compiles and packages the app. The first build downloads dependencies from Maven Central (several minutes); later builds reuse them.",
      });
      if (app) return { steps, app };
      return { steps, finalCmd: { id: "run", label: "Run", cmd: withJdk(p, `java ${JVM} -jar ${JAR}`), show: "java -jar target/*.jar" } };
    }
    if (build) steps.push({ id: "build", label: "Compile (javac)", cmd: build.cmd, show: "javac -d out $(find . -name '*.java')", hint: "javac compiles every .java file into out/." });
    const main = mainClass(p);
    return { steps, finalCmd: main ? { id: "run", label: `Run ${main}`, cmd: withJdk(p, `java ${JVM} -cp out ${main}`), show: `java -cp out ${main}` } : undefined };
  }
  return { steps, app };
}

/** The decisive lines of a failed step's output, and what to do about it. */
export function explainFailure(output: string, exitCode: number): { line: string; hint: string } {
  const lines = output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").split("\n").map((l) => l.trimEnd()).filter(Boolean);
  const find = (re: RegExp) => lines.find((l) => re.test(l));
  const net = find(/fetch failed|Failed to fetch|Could not transfer artifact|Connection (refused|reset)|Temporary failure in name resolution|ECONNRESET|ETIMEDOUT|NewConnectionError|Read timed out|Operation timed out|Could not (GET|HEAD) '/i);
  if (net) return { line: net, hint: "A download failed (network). Check your connection and press Run again: finished steps are kept." };
  const mvn = find(/^\[ERROR\] (?!-|To see|Re-run|For more|$)/);
  if (mvn) return { line: mvn, hint: "Maven reported an error. The full output is in the build log." };
  const py = [...lines].reverse().find((l) => /^\w*(Error|Exception)\b.*:/.test(l));
  if (py) return { line: py, hint: "Python raised an error. The traceback is in the build log." };
  const apk = find(/^ERROR: [\w.+-]+-\d[\w.]*-r\d+: /);
  if (apk) return { line: apk, hint: "apk could not install a package. Press Run again: the packages already installed are kept." };
  const pip = find(/^ERROR: /);
  if (pip) return { line: pip, hint: "pip could not install the requirements. The full output is in the build log." };
  const javac = find(/\.java:\d+: error:/);
  if (javac) return { line: javac, hint: "The Java code does not compile. Fix the line above and press Run again." };
  const wrong = lines.findIndex((l) => l === "* What went wrong:");
  if (wrong >= 0 && lines[wrong + 1]) return { line: lines[wrong + 1], hint: "Gradle reported an error. The full output is in the build log." };
  if (exitCode === 127) return { line: find(/not found/) ?? "command not found", hint: "A command is missing in Linux. Press Run again; if it repeats, open the log." };
  if (exitCode === 137) return { line: "killed (out of memory or stopped)", hint: "The process was killed. Close other projects or tabs and press Run again." };
  return { line: lines.at(-1) ?? `exit code ${exitCode}`, hint: "See the build log for the full output." };
}
