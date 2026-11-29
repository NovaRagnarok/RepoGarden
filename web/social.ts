import { utcDay, worldName } from "../src/world";
import type { RequestBody } from "../src/world";
import { request } from "./api";
import { action, el, note } from "./ui";

export function wave(label: string, fromSeed: string, toGardenId: string, toSeed: string) {
  const status = note();
  // Pin the day to the offered action. A retry after midnight needs a new intent.
  const day = utcDay(new Date());
  const button = action(label, async () => {
    const result = await request("POST /v1/waves", "/v1/waves", { body: { fromSeed, toGardenId, toSeed, day } });
    status.textContent = result.status === 200 ? "You already waved to this garden today." : "Wave sent.";
    button.hidden = true;
  }, status);
  return el("div", button, status);
}

export function moderation(gardenId: string, afterBlock: () => void) {
  const status = note();
  const block = action("Block garden", async () => {
    if (!confirm("Block this garden? You will no longer see each other's creatures or waves while signed in.")) return;
    await request("PUT /v1/me/blocks/:G", "/v1/me/blocks/" + gardenId);
    afterBlock();
  }, status);
  const select = el("select");
  type Reason = RequestBody<"POST /v1/reports">["reason"];
  const reasons: Reason[] = ["privacy", "abuse", "impersonation"];
  for (const reason of reasons) select.add(new Option(reason, reason));
  const report = action("Send report", async () => {
    await request("POST /v1/reports", "/v1/reports", { body: { gardenId, reason: select.value as Reason } });
    status.textContent = "Report received.";
    report.hidden = true;
  }, status);
  return el("details", el("summary", "Block or report"), block, el("label", "Report reason ", select), report, status);
}

export function pickCreature(label: string, creatures: { seed: string }[]) {
  const select = el("select");
  for (const { seed } of creatures) select.add(new Option(worldName(seed), seed));
  return { label: el("label", label + " ", select), select };
}
