import { Hono } from "hono";
import type { ExamplesResponse } from "../../shared/types.js";
import { clearExamples, countExamples } from "../examples.js";

export const exampleRoutes = new Hono();

exampleRoutes.get("/examples", (c) => c.json<ExamplesResponse>({ count: countExamples() }));

// "Forget my examples": deletes every saved rewrite
exampleRoutes.post("/examples/clear", async (c) => {
  await clearExamples();
  return c.json<ExamplesResponse>({ count: countExamples() });
});
