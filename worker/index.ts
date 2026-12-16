import { Hono } from "hono";
import { API_HEALTH_PATH, createHealthPayload } from "@dotteam/shared";

const app = new Hono<{ Bindings: Env }>();

app.get(API_HEALTH_PATH, (c) => {
  return c.json(createHealthPayload(), 200, {
    "Cache-Control": "no-store",
  });
});

app.all("/api/*", (c) => {
  return c.json(
    { ok: false, error: "NOT_FOUND" },
    404,
    {
      "Cache-Control": "no-store",
    },
  );
});

app.all("*", (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.text("Not Found", 404);
});

export default {
  fetch(request, env, ctx) {
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
