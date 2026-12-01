// New-project templates for Python and Java (templates.ts has the Node ones).
// The REST templates serve a small page at "/" that calls the API with
// relative URLs, so it works inside the IDE's preview (/preview/…).
import type { FileData } from "./project-fs";

export type MoreTemplateId = "python-basic" | "python-django" | "java-basic" | "java-spring" | "java-micronaut";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "app";

/** The page both REST templates serve at "/": list items, add one. */
const restPage = (title: string, stack: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <style>
      /* Canvas/CanvasText follow the light or dark scheme, so the page never shows light text on a light background. */
      :root { font-family: system-ui, sans-serif; color-scheme: light dark; background: Canvas; color: CanvasText; }
      body { margin: 0; padding: 24px; max-width: 640px; }
      form { display: flex; gap: 8px; margin: 16px 0; }
      input, button { font: inherit; padding: 6px 10px; }
      li { padding: 4px 0; }
      code { font-size: 0.9em; }
    </style>
  </head>
  <body>
    <h1>${title}</h1>
    <p>A tiny REST API on ${stack}: <code>GET api/items</code> and <code>POST api/items</code>.</p>
    <form id="add"><input name="name" placeholder="New item" required /><button>Add</button></form>
    <ul id="items"></ul>
    <script>
      // Relative URLs: the IDE shows this page under /preview/.
      const list = document.getElementById("items");
      async function load() {
        const items = await (await fetch("api/items")).json();
        list.replaceChildren(...items.map((i) => Object.assign(document.createElement("li"), { textContent: i.id + ". " + i.name })));
      }
      document.getElementById("add").addEventListener("submit", async (e) => {
        e.preventDefault();
        const name = new FormData(e.target).get("name");
        await fetch("api/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
        e.target.reset();
        load();
      });
      load();
    </script>
  </body>
</html>
`;

function pythonBasic(name: string): Record<string, FileData> {
  return {
    "/main.py": `"""${name}: a small Python script. Run it with the Run button, or in the terminal: python3 main.py"""


def greet(who: str) -> str:
    return f"Hello, {who}!"


def fizzbuzz(n: int) -> str:
    return "FizzBuzz" if n % 15 == 0 else "Fizz" if n % 3 == 0 else "Buzz" if n % 5 == 0 else str(n)


if __name__ == "__main__":
    print(greet("unplayground"))
    print(" ".join(fizzbuzz(i) for i in range(1, 16)))
`,
    "/test_main.py": `import unittest

from main import fizzbuzz, greet


class MainTest(unittest.TestCase):
    def test_greet(self):
        self.assertEqual(greet("you"), "Hello, you!")

    def test_fizzbuzz(self):
        self.assertEqual([fizzbuzz(i) for i in (3, 5, 15, 7)], ["Fizz", "Buzz", "FizzBuzz", "7"])


if __name__ == "__main__":
    unittest.main()
`,
    "/README.md": `# ${name}

A Python project for unplayground.

- **Run main.py**: runs the script in the Linux VM.
- **Test**: \`python -m unittest discover -v\`.
- Add a \`requirements.txt\` for packages; **pip install** puts them in the project's venv, kept in this browser.
`,
  };
}

function pythonDjango(name: string): Record<string, FileData> {
  return {
    "/requirements.txt": "Django>=5.2,<7\n",
    "/manage.py": `#!/usr/bin/env python
import os
import sys

if __name__ == "__main__":
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    from django.core.management import execute_from_command_line

    execute_from_command_line(sys.argv)
`,
    "/config/__init__.py": "",
    "/config/settings.py": `# A minimal Django project: no database, no admin, just views.
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
SECRET_KEY = "dev-only-not-secret"
DEBUG = True
ALLOWED_HOSTS = ["*"]
INSTALLED_APPS = ["items"]
MIDDLEWARE = ["django.middleware.common.CommonMiddleware"]
ROOT_URLCONF = "config.urls"
DATABASES = {}
USE_TZ = True
TEMPLATES = [{"BACKEND": "django.template.backends.django.DjangoTemplates", "DIRS": [BASE_DIR / "templates"]}]
`,
    "/config/urls.py": `from django.urls import path

from items import views

urlpatterns = [
    path("", views.index),
    path("api/items", views.items),
]
`,
    "/config/wsgi.py": `import os

from django.core.wsgi import get_wsgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
application = get_wsgi_application()
`,
    "/items/__init__.py": "",
    "/items/views.py": `import json

from django.http import JsonResponse
from django.shortcuts import render
from django.views.decorators.csrf import csrf_exempt

# In memory: the list starts again when the server restarts.
ITEMS = [{"id": 1, "name": "Write a view"}, {"id": 2, "name": "Call it from the page"}]


def index(request):
    return render(request, "index.html")


@csrf_exempt
def items(request):
    if request.method == "POST":
        name = json.loads(request.body or "{}").get("name", "").strip()
        if not name:
            return JsonResponse({"error": "name is required"}, status=400)
        item = {"id": max((i["id"] for i in ITEMS), default=0) + 1, "name": name}
        ITEMS.append(item)
        return JsonResponse(item, status=201)
    return JsonResponse(ITEMS, safe=False)
`,
    "/items/tests.py": `import json

from django.test import SimpleTestCase


class ItemsApiTest(SimpleTestCase):
    def test_list(self):
        r = self.client.get("/api/items")
        self.assertEqual(r.status_code, 200)
        self.assertIsInstance(r.json(), list)

    def test_add(self):
        r = self.client.post("/api/items", json.dumps({"name": "Test"}), content_type="application/json")
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.json()["name"], "Test")
`,
    "/templates/index.html": restPage(name, "Django"),
    "/README.md": `# ${name}

A minimal Django REST app for unplayground (no database).

- **Start Django**: installs \`requirements.txt\` into the project's venv (the first time takes a minute or two), then runs \`manage.py runserver\` on port 8000. The preview shows it.
- **Test**: \`python manage.py test\`.
- The page at \`/\` calls \`api/items\` with relative URLs, because the preview lives under \`/preview/\`.
`,
  };
}

function javaBasic(name: string): Record<string, FileData> {
  return {
    "/src/Main.java": `// ${name}: plain Java, compiled with javac. Run it with the Run button.
public class Main {
    public static void main(String[] args) {
        System.out.println(Greeter.greet("unplayground"));
        StringBuilder out = new StringBuilder();
        for (int i = 1; i <= 15; i++) out.append(Greeter.fizzbuzz(i)).append(' ');
        System.out.println(out.toString().trim());
    }
}
`,
    "/src/Greeter.java": `public final class Greeter {
    private Greeter() {}

    public static String greet(String who) {
        return "Hello, " + who + "!";
    }

    public static String fizzbuzz(int n) {
        if (n % 15 == 0) return "FizzBuzz";
        if (n % 3 == 0) return "Fizz";
        if (n % 5 == 0) return "Buzz";
        return Integer.toString(n);
    }
}
`,
    "/README.md": `# ${name}

Plain Java for unplayground: no build tool.

- **javac** compiles every \`.java\` file into \`out/\`.
- **Run Main** compiles and runs \`Main\`.
- The JDK is installed with apk the first time (about 2.5 minutes), then kept in this browser. Each JVM start takes 15–20 s in the emulated VM.
`,
  };
}

// Spring Boot and Micronaut: the same REST app on each, built with Gradle.
//
// Gradle comes from Alpine (8.14, run on OpenJDK 21). The VM reaches Maven
// Central but not the Gradle plugin portal, so the builds use only plugins
// published to Maven Central: Spring Boot's own, and for Micronaut the plain
// "application" plugin with Micronaut's annotation processors (its Gradle
// plugin is on the portal only). Groovy DSL: Kotlin DSL scripts take minutes
// to compile on the emulated CPU.

const SPRING_BOOT = "3.5.16";
const DEPENDENCY_MANAGEMENT = "1.1.7";
const MICRONAUT = "4.10.25";

/** The controller test both templates share: plain JUnit, no framework context, so it runs quickly in the VM. */
const itemTest = (pkg: string, cls: string) => `package ${pkg};

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.Map;
import org.junit.jupiter.api.Test;

// A plain unit test (no application context), so it runs quickly in the VM.
class ${cls}Test {
    @Test
    void addsAnItem() {
        ${cls} c = new ${cls}();
        ${cls}.Item item = c.add(Map.of("name", "Test"));
        assertEquals("Test", item.name());
        assertEquals(3, c.list().size());
    }
}
`;

const gradleReadme = (name: string, stack: string, run: string, extra: string) => `# ${name}

A minimal ${stack} REST app for unplayground, built with Gradle. Make one project from each Java template (Spring Boot, Micronaut) to compare them: same API, same page, same test.

- **Run**: \`${run}\` on port 8080. The preview shows it. The first run installs the JDK and Gradle and downloads dependencies from Maven Central (several minutes); later runs reuse them.
- **gradle test** runs the unit tests.
- The page at \`/\` (src/main/resources/${stack === "Spring Boot" ? "static" : "public"}/index.html) calls \`api/items\` with relative URLs, because the preview lives under \`/preview/\`.
${extra}`;

function javaSpring(name: string): Record<string, FileData> {
  const artifact = slug(name);
  return {
    "/settings.gradle": `// Plugins come from Maven Central: the VM cannot reach the Gradle plugin portal.
pluginManagement {
    repositories {
        mavenCentral()
    }
}

rootProject.name = '${artifact}'
`,
    "/build.gradle": `plugins {
    id 'java'
    id 'org.springframework.boot' version '${SPRING_BOOT}'
    id 'io.spring.dependency-management' version '${DEPENDENCY_MANAGEMENT}'
}

group = 'com.example'
version = '0.0.1-SNAPSHOT'

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(21)
    }
}

repositories {
    mavenCentral()
}

dependencies {
    implementation 'org.springframework.boot:spring-boot-starter-web'
    testImplementation 'org.springframework.boot:spring-boot-starter-test'
    testRuntimeOnly 'org.junit.platform:junit-platform-launcher'
}

// One runnable jar: build/libs/app.jar (no "-plain" jar next to it).
bootJar {
    archiveFileName = 'app.jar'
}
jar {
    enabled = false
}

tasks.named('test') {
    useJUnitPlatform()
}
`,
    "/src/main/java/com/example/demo/DemoApplication.java": `package com.example.demo;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication
public class DemoApplication {
    public static void main(String[] args) {
        SpringApplication.run(DemoApplication.class, args);
    }
}
`,
    "/src/main/java/com/example/demo/ItemController.java": `package com.example.demo;

import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
public class ItemController {
    public record Item(long id, String name) {}

    // In memory: the list starts again when the server restarts.
    private final AtomicLong ids = new AtomicLong(2);
    private final List<Item> items = new CopyOnWriteArrayList<>(List.of(new Item(1, "Write a controller"), new Item(2, "Call it from the page")));

    @GetMapping("/api/items")
    public List<Item> list() {
        return items;
    }

    @PostMapping("/api/items")
    @ResponseStatus(HttpStatus.CREATED)
    public Item add(@RequestBody Map<String, String> body) {
        String name = body.getOrDefault("name", "").trim();
        if (name.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "name is required");
        Item item = new Item(ids.incrementAndGet(), name);
        items.add(item);
        return item;
    }
}
`,
    "/src/main/resources/static/index.html": restPage(name, "Spring Boot"),
    "/src/main/resources/application.properties": `spring.application.name=${artifact}
spring.main.banner-mode=off
spring.jmx.enabled=false
`,
    "/src/test/java/com/example/demo/ItemControllerTest.java": itemTest("com.example.demo", "ItemController"),
    "/README.md": gradleReadme(name, "Spring Boot", "gradle bootJar, then java -jar build/libs/app.jar", `
Spring Boot finds its beans at run time (classpath scanning, reflection). The IDE starts it with lazy initialization, which makes start-up in the VM noticeably faster.
`),
  };
}

function javaMicronaut(name: string): Record<string, FileData> {
  const artifact = slug(name);
  return {
    "/settings.gradle": `rootProject.name = '${artifact}'
`,
    "/build.gradle": `// Micronaut without its Gradle plugin (that plugin is on the Gradle plugin
// portal, which the VM cannot reach): the platform BOM, the annotation
// processors that write the beans at compile time, and the "application" plugin.
plugins {
    id 'java'
    id 'application'
}

group = 'com.example'
version = '0.1'

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(21)
    }
}

repositories {
    mavenCentral()
}

def micronautVersion = '${MICRONAUT}'

dependencies {
    annotationProcessor platform("io.micronaut.platform:micronaut-platform:$micronautVersion")
    annotationProcessor 'io.micronaut:micronaut-inject-java'
    annotationProcessor 'io.micronaut.serde:micronaut-serde-processor'

    implementation platform("io.micronaut.platform:micronaut-platform:$micronautVersion")
    implementation 'io.micronaut:micronaut-http-server-netty'
    implementation 'io.micronaut.serde:micronaut-serde-jackson'
    runtimeOnly 'ch.qos.logback:logback-classic'

    testImplementation platform("io.micronaut.platform:micronaut-platform:$micronautVersion")
    testImplementation 'org.junit.jupiter:junit-jupiter'
    testRuntimeOnly 'org.junit.platform:junit-platform-launcher'
}

application {
    mainClass = 'com.example.Application'
}

tasks.withType(JavaCompile).configureEach {
    options.compilerArgs += ['-parameters']
}

tasks.named('test') {
    useJUnitPlatform()
}
`,
    "/src/main/java/com/example/Application.java": `package com.example;

import io.micronaut.runtime.Micronaut;

public class Application {
    public static void main(String[] args) {
        Micronaut.run(Application.class, args);
    }
}
`,
    "/src/main/java/com/example/ItemController.java": `package com.example;

import io.micronaut.http.HttpStatus;
import io.micronaut.http.annotation.Body;
import io.micronaut.http.annotation.Controller;
import io.micronaut.http.annotation.Get;
import io.micronaut.http.annotation.Post;
import io.micronaut.http.annotation.Status;
import io.micronaut.http.exceptions.HttpStatusException;
import io.micronaut.serde.annotation.Serdeable;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicLong;

@Controller("/api/items")
public class ItemController {
    @Serdeable
    public record Item(long id, String name) {}

    // In memory: the list starts again when the server restarts.
    private final AtomicLong ids = new AtomicLong(2);
    private final List<Item> items = new CopyOnWriteArrayList<>(List.of(new Item(1, "Write a controller"), new Item(2, "Call it from the page")));

    @Get
    public List<Item> list() {
        return items;
    }

    @Post
    @Status(HttpStatus.CREATED)
    public Item add(@Body Map<String, String> body) {
        String name = body.getOrDefault("name", "").trim();
        if (name.isEmpty()) throw new HttpStatusException(HttpStatus.BAD_REQUEST, "name is required");
        Item item = new Item(ids.incrementAndGet(), name);
        items.add(item);
        return item;
    }
}
`,
    "/src/main/resources/public/index.html": restPage(name, "Micronaut"),
    "/src/main/resources/application.properties": `micronaut.application.name=${artifact}
micronaut.router.static-resources.default.enabled=true
micronaut.router.static-resources.default.mapping=/**
micronaut.router.static-resources.default.paths=classpath:public
`,
    "/src/main/resources/logback.xml": `<configuration>
  <appender name="STDOUT" class="ch.qos.logback.core.ConsoleAppender">
    <encoder><pattern>%d{HH:mm:ss.SSS} %-5level %logger{36} - %msg%n</pattern></encoder>
  </appender>
  <root level="info"><appender-ref ref="STDOUT" /></root>
</configuration>
`,
    "/src/test/java/com/example/ItemControllerTest.java": itemTest("com.example", "ItemController"),
    "/README.md": gradleReadme(name, "Micronaut", "gradle installDist, then build/install/" + artifact + "/bin/" + artifact, `
Micronaut writes its beans and JSON (de)serializers at compile time (annotation processors), so the app starts without classpath scanning or reflection.
`),
  };
}

export function generateMore(id: MoreTemplateId, name: string): Record<string, FileData> {
  switch (id) {
    case "python-basic": return pythonBasic(name);
    case "python-django": return pythonDjango(name);
    case "java-basic": return javaBasic(name);
    case "java-spring": return javaSpring(name);
    case "java-micronaut": return javaMicronaut(name);
  }
}
