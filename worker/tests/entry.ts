import worker from "../index";
import type { Env } from "../context";

const outbound = globalThis.fetch;
globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
  const response = await outbound(...args);
  if (response.headers.has("x-fixture-network-error"))
    throw new TypeError("Fixture network failure");
  return response;
};

export default {
  scheduled: worker.scheduled,
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    Date.now = () => Number(request.headers.get("test-time"));
    return worker.fetch(request, env, ctx);
  },
};
