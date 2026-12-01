// New-project templates for Python and Java (templates.ts has the Node ones).
// The REST templates serve a small page at "/" that calls the API with
// relative URLs, so it works inside the IDE's preview (/preview/…).
import type { FileData } from "./project-fs";

export type MoreTemplateId = "python-basic" | "python-django" | "java-basic" | "java-spring";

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

function javaSpring(name: string): Record<string, FileData> {
  const artifact = slug(name);
  return {
    "/pom.xml": `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.4.1</version>
    <relativePath/>
  </parent>
  <groupId>com.example</groupId>
  <artifactId>${artifact}</artifactId>
  <version>0.0.1-SNAPSHOT</version>
  <name>${name}</name>
  <properties>
    <java.version>21</java.version>
  </properties>
  <dependencies>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-test</artifactId>
      <scope>test</scope>
    </dependency>
  </dependencies>
  <build>
    <finalName>app</finalName>
    <plugins>
      <plugin>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-maven-plugin</artifactId>
      </plugin>
    </plugins>
  </build>
</project>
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
    "/src/test/java/com/example/demo/ItemControllerTest.java": `package com.example.demo;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.Map;
import org.junit.jupiter.api.Test;

// A plain unit test (no Spring context), so it runs quickly in the VM.
class ItemControllerTest {
    @Test
    void addsAnItem() {
        ItemController c = new ItemController();
        ItemController.Item item = c.add(Map.of("name", "Test"));
        assertEquals("Test", item.name());
        assertEquals(3, c.list().size());
    }
}
`,
    "/README.md": `# ${name}

A minimal Spring Boot REST app for unplayground.

- **Start Spring Boot**: \`mvn package\`, then \`java -jar target/app.jar\` on port 8080. The preview shows it. The first run installs the JDK and Maven and downloads dependencies from Maven Central (several minutes); later runs reuse them.
- **mvn test** runs the unit tests.
- The page at \`/\` (src/main/resources/static/index.html) calls \`api/items\` with relative URLs, because the preview lives under \`/preview/\`.
`,
  };
}

export function generateMore(id: MoreTemplateId, name: string): Record<string, FileData> {
  switch (id) {
    case "python-basic": return pythonBasic(name);
    case "python-django": return pythonDjango(name);
    case "java-basic": return javaBasic(name);
    case "java-spring": return javaSpring(name);
  }
}
