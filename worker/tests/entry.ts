import worker from "../index";
import type { Env } from "../context";
export default {
  fetch(request: Request, env: Env) {
    Date.now = () => Number(request.headers.get("test-time"));
    return worker.fetch(request, env);
  },
};
