import { ContractError, gardenName } from "../src/world";
import { explanation, isClosedError } from "./api";

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}

export function contentColumn(...children: Node[]) {
  const column = el("div", ...children);
  column.className = "below-scene";
  return column;
}

export function pagePlate(...children: Node[]) {
  const plate = el("section", ...children);
  plate.className = "page-plate plate";
  return contentColumn(plate);
}

export function link(label: string, href: string) {
  const a = el("a", label);
  a.href = href;
  return a;
}

export function gardenTitle(id: string) {
  return gardenName(id) + "'s garden";
}

export function gardenLink(id: string, label = gardenName(id)) {
  return link(label, "/g/" + id);
}

export function note(message = "") {
  const p = el("p", message);
  p.setAttribute("role", "status");
  return p;
}

export function banner(mode: string | null) {
  if (mode !== "closed" && mode !== "read_only") return document.createDocumentFragment();
  const p = note(explanation(new ContractError(mode)));
  p.className = "banner plate";
  return p;
}

export function action(label: string, onClick: (button: HTMLButtonElement) => Promise<void>, status: HTMLElement) {
  const button = el("button", label);
  button.type = "button";
  button.onclick = async () => {
    button.disabled = true;
    try {
      await onClick(button);
    } catch (error) {
      if (!button.isConnected) return;
      status.textContent = explanation(error);
      if (isClosedError(error) || (error instanceof ContractError && error.code === "read_only")) {
        window.dispatchEvent(new Event("world-mode-change"));
      }
    } finally {
      button.disabled = false;
    }
  };
  return button;
}
