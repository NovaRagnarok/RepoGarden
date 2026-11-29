import worker from "../index";
import type { Env } from "../context";
export default {
  scheduled: worker.scheduled,
  fetch(request: Request, env: Env) {
    Date.now = () => Number(request.headers.get("test-time"));
    return worker.fetch(request, env);
  },
};
