import { expect, test } from "bun:test";
import { Pool } from "pg";
import { buildApi } from "../../src/api/app";

test("Swagger UI and OpenAPI describe the ticket routes", async () => {
  const db = new Pool();
  const app = await buildApi(db, 30, false);
  try {
    const page = await app.inject("/docs");
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Swagger UI");
    const script = await app.inject("/docs/static/swagger-ui-bundle.js");
    expect(script.statusCode).toBe(200);

    const spec = await app.inject("/docs/json");
    expect(spec.statusCode).toBe(200);
    const { paths } = spec.json();
    expect(Object.keys(paths).sort()).toEqual(["/tickets", "/tickets/{id}"]);
    expect(Object.keys(paths["/tickets"].post.responses)).toContain("202");
    expect(paths["/tickets"].get.parameters.map(({ name }: { name: string }) => name)).toEqual([
      "category", "priority", "limit", "cursor",
    ]);
    expect(paths["/tickets/{id}"].get.responses["404"]).toBeDefined();
  } finally {
    await app.close();
    await db.end();
  }
});
