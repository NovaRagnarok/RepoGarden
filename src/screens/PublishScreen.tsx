import { Box, Text } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";
import { useInput } from "../hooks/use-input";
import { useTerminalSize } from "../hooks/use-terminal-size";
import { useMotion } from "../components/ui/theme-provider";
import { TextInput } from "../components/ui/text-input";
import { usePrivacy } from "../components/privacy-context";
import { writeToSystemClipboard } from "../lib/clipboard";
import { quadrantChar } from "../lib/sprite";
import type { ScannedRepo } from "../lib/scanner-types";
import { ContractError } from "../world/snapshot";
import { worldName, worldPortrait } from "../world/identity";
import {
  active,
  atomic,
  backup,
  BackupPermissionError,
  chosenFile,
  restore,
  serviceOrigin,
} from "../lib/world-publish/storage";
import { beginPairing, redeem } from "../lib/world-publish/client";
import { Publication, type Draft } from "../lib/world-publish/publication";

type Edit = NonNullable<Parameters<Publication["preview"]>[1]>;
type Prompt = "link" | "backup" | "restore" | "replace" | "export" | "revoke";
const prompts: Record<Prompt, string> = {
  link: "GitHub repository ID (Enter checks the public link)",
  export: "Save the displayed JSON to a new file",
  backup: "Save your publisher secret to a new private file",
  restore: "Restore from a private backup file",
  replace: "Replace this garden’s publisher secret? Press y to confirm.",
  revoke: "Revoke this terminal’s credential? Press y to confirm.",
};
export function PublishScreen({ scan, onClose }: { scan: ScannedRepo; onClose: () => void }) {
  const [mode, setMode] = useState<string>();
  const [origin] = useState(serviceOrigin);
  const [cred, setCred] = useState(() => (origin ? active(origin) : undefined));
  const session = useMemo(
    () => (origin && cred ? new Publication(origin, cred, setMode) : undefined),
    [origin, cred],
  );
  const [pair, setPair] = useState<Awaited<ReturnType<typeof beginPairing>>>();
  const [draft, setDraft] = useState<Draft>();
  const [publishedSeed, setPublishedSeed] = useState<string>();
  const [edit, setEdit] = useState<Edit>({});
  const [prompt, setPrompt] = useState<Prompt>();
  const [input, setInput] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [frame, setFrame] = useState(0);
  const [stepping, setStepping] = useState(false);
  const [pretty, setPretty] = useState(false);
  const [offset, setOffset] = useState(0);
  const { columns, rows } = useTerminalSize();
  const { reduced } = useMotion();
  const privacy = usePrivacy();
  useEffect(() => {
    if (!draft || reduced || stepping) return;
    const timer = setInterval(() => setFrame((f) => 1 - f), 500);
    return () => clearInterval(timer);
  }, [draft, reduced, stepping]);
  const shownSeed = draft ? draft.seed : publishedSeed;
  const portrait = useMemo(() => (shownSeed ? worldPortrait(shownSeed) : undefined), [shownSeed]);
  const pixels = portrait && (frame ? portrait.frameB : portrait.frameA);
  const art =
    pixels &&
    Array.from({ length: 6 }, (_, y) =>
      Array.from({ length: 12 }, (_, x) =>
        quadrantChar(
          !!pixels[y * 2][x * 2],
          !!pixels[y * 2][x * 2 + 1],
          !!pixels[y * 2 + 1][x * 2],
          !!pixels[y * 2 + 1][x * 2 + 1],
        ),
      ).join(""),
    ).join("\n");
  const doc = draft && (pretty ? JSON.stringify(JSON.parse(draft.bytes), null, 2) : draft.bytes);
  const width = Math.max(1, columns - 2);
  const lines =
    doc
      ?.split("\n")
      .flatMap((line) =>
        Array.from({ length: Math.max(1, Math.ceil(line.length / width)) }, (_, i) =>
          line.slice(i * width, (i + 1) * width),
        ),
      ) ?? [];
  const page = Math.max(1, rows - 18);
  function run(action: () => void | Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    void Promise.resolve()
      .then(action)
      .catch((error: unknown) => {
        const code = error instanceof ContractError && error.code;
        if (code === "revision_conflict") setDraft(undefined);
        if (code === "link_unverified") {
          setDraft(undefined);
          setEdit({ ...edit, link: undefined });
        }
        const known =
          error instanceof BackupPermissionError ||
          (error instanceof Error &&
            /^(Publication unconfirmed|Rescan this checkout|Fetch my garden|Restore your publisher|Choose a |Enter a numeric)/.test(
              error.message,
            ));
        setMessage(
          code === "revision_conflict"
            ? "Another session changed the garden. Fetch my garden to review its changes."
            : code === "link_unverified"
              ? "The link changed or expired. Check it again before publishing."
              : code
                ? code.replaceAll("_", " ")
                : known
                  ? (error as Error).message
                  : "Couldn’t finish. Check the file, connection or pairing and try again.",
        );
        if (session && !session.confirmed()) setDraft(undefined);
      })
      .finally(() => {
        lock.current = false;
        setBusy(false);
      });
  }
  async function preview(next: Edit) {
    if (!session) return;
    const d = next.remove === "all" ? session.withdrawAll() : await session.preview(scan, next);
    setDraft(d);
    setEdit(next);
    setFrame(0);
    setOffset(0);
    setPretty(false);
  }
  function ask(p: Prompt) {
    setPrompt(p);
    setInput("");
    setMessage("");
  }
  function submit(value: string) {
    run(async () => {
      if (!session) return;
      if (prompt === "link")
        await preview({ ...edit, remove: undefined, link: await session.client.link(Number(value)) });
      if (prompt === "export" && draft) atomic(chosenFile(value), draft.bytes, false);
      if (prompt === "backup") backup(session.dir, value);
      if (prompt === "restore" && !restore(session.dir, value, false)) {
        setInput(value);
        setPrompt("replace");
        return;
      }
      if (prompt === "restore" || prompt === "replace") {
        if (prompt === "replace") restore(session.dir, value, true);
        setDraft(undefined);
        setEdit({});
      }
      if (prompt === "revoke") {
        await session.revoke();
        setPublishedSeed(undefined);
        setCred(undefined);
        setDraft(undefined);
        setEdit({});
      }
      setPrompt(undefined);
      if (prompt !== "link") setMessage("Done.");
    });
  }
  useInput((key, k) => {
    if (busy) return;
    if (k.escape) {
      if (prompt) setPrompt(undefined);
      else onClose();
      return;
    }
    if (prompt) {
      if ((prompt === "replace" || prompt === "revoke") && key === "y") submit(input);
      return;
    }
    if (!origin) return;
    if (pair) {
      if (key === "c") writeToSystemClipboard(pair.approvalUrl);
      if (key === "r")
        run(async () => {
          setCred(await redeem(origin, pair.id, pair.verifier, setMode));
          setPublishedSeed(undefined);
          setPair(undefined);
          setEdit({});
          setDraft(undefined);
        });
      return;
    }
    if (key === "a") {
      run(async () => setPair(await beginPairing(origin, setMode)));
      return;
    }
    if (!session) return;
    if (key === "v") run(() => preview(edit));
    if (key === "f")
      run(async () => {
        const matched = await session.fetch();
        if (matched) {
          setDraft(undefined);
          setEdit({});
        } else await preview(edit);
        setMessage(matched ? "The garden matches your last send." : "Fetched. Review this new draft.");
      });
    if (key === "r") ask("revoke");
    if (key === "b") ask("backup");
    if (key === "s") ask("restore");
    if (key === "X") {
      run(() => preview({ remove: "all" }));
      return;
    }
    if (!draft) return;
    if (key === "e") ask("export");
    if (key === "t") {
      setStepping(true);
      setFrame((f) => 1 - f);
    }
    if (key === "j") {
      setPretty(!pretty);
      setOffset(0);
    }
    if (k.downArrow || k.pageDown)
      setOffset((v) => Math.min(Math.max(0, lines.length - page), v + page));
    if (k.upArrow || k.pageUp) setOffset((v) => Math.max(0, v - page));
    if (key === "m") run(() => preview({ ...edit, mood: !draft.opted, remove: undefined }));
    if (key === "l") ask("link");
    if (key === "u") run(() => preview({ ...edit, link: null, remove: undefined }));
    if (key === "x") run(() => preview({ ...edit, remove: "one" }));
    if (key === "p")
      run(async () => {
        await session.publish(draft);
        setPublishedSeed(edit.remove ? undefined : draft.seed);
        setDraft(undefined);
        setEdit({});
        setMessage("Garden updated. New arrivals enter the meadow at the next UTC midnight.");
      });
  });
  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold>
        Publish to the shared garden{mode && " · last reported " + mode.replace("_", " ")}
      </Text>
      <Text>Local project · {privacy.maskName(scan.id, scan.name)}</Text>
      {!origin ? (
        <Text>The shared garden isn't open yet.</Text>
      ) : pair ? (
        <>
          <Text>Approve this terminal in your browser</Text>
          <Text>{pair.approvalUrl}</Text>
          <Text>c copy URL · r redeem after approval</Text>
        </>
      ) : prompt ? (
        <>
          <Text>{prompts[prompt]}</Text>
          {prompt !== "replace" && prompt !== "revoke" && (
            <TextInput autoFocus value={input} onChange={setInput} onSubmit={submit} />
          )}
        </>
      ) : (
        <>
          {shownSeed && portrait && (
            <>
              <Text bold>
                {worldName(shownSeed)} · frame {frame ? "B" : "A"}
                {draft && " · t step"}
              </Text>
              <Text color={portrait.rgb}>{art}</Text>
            </>
          )}
          {draft ? (
            <>
              <Text>
                Last confirmed revision {draft.base.revision} · mood {draft.opted ? "on" : "off"} ·{" "}
                {edit.link?.url ??
                  (edit.link === null
                    ? "unlinked"
                    : draft.base.snapshot.creatures.find((c) => c.seed === draft.seed)?.publicRepoId
                      ? "existing public link"
                      : "unlinked")}
              </Text>
              <Text>
                {pretty ? "Formatted JSON" : "Exact outgoing JSON"} · {offset + 1}–
                {Math.min(offset + page, lines.length)} of {lines.length} · ↑↓ scroll
              </Text>
              <Text>{lines.slice(offset, offset + page).join("\n")}</Text>
              <Text>
                p confirm{" "}
                {edit.remove === "all" ? "withdraw all" : edit.remove ? "withdraw one" : "publish"} · x
                withdraw one · X withdraw all · e export
              </Text>
              <Text>m mood · l check link · u unlink · j JSON view</Text>
            </>
          ) : (
            session && (
              <Text>
                {session.unconfirmed
                  ? "Publication unconfirmed. Fetch my garden to check."
                  : session.confirmed()
                    ? "v preview creature · X preview withdrawal of all creatures"
                    : "No confirmed local copy. Fetch my garden to preview."}
              </Text>
            )
          )}
          <Text>
            a pair terminal{session && " · f Fetch my garden · b back up secret · s restore · r revoke"}
          </Text>
        </>
      )}
      {message && <Text>{message}</Text>}
      <Text dimColor>{busy ? "Working…" : "Esc cancel"}</Text>
    </Box>
  );
}
