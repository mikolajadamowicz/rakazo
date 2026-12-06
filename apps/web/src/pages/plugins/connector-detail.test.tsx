// @vitest-environment jsdom
import type { Connection, ConnectionCatalogItem } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentAccess } from "../../components/integrations/agent-access";
import { ConnectorDetail } from "./connector-detail";
import type { PluginConnections } from "./use-plugin-connections";

vi.mock("./parts", () => ({ ChatAppLink: () => null }));
vi.mock("./tool-permissions", () => ({ ToolPermissions: () => null }));
vi.mock("../../components/integrations/connection-owner-picker", () => ({
  ConnectionOwnerPicker: () => null,
}));
vi.mock("../../components/integrations/agent-access", async () => {
  const { createElement } = await import("react");
  return {
    AgentAccessControl: ({
      access,
      onChange,
    }: {
      access: AgentAccess;
      onChange: (next: AgentAccess) => void;
    }) =>
      createElement(
        "button",
        {
          type: "button",
          "data-testid": "agent-access",
          onClick: () => onChange({ allBots: false, botIds: ["bot-1"] }),
        },
        access.allBots ? "all" : access.botIds.join(","),
      ),
  };
});
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));
vi.mock("@rakazo/ui-web", async () => {
  const { createElement } = await import("react");
  const element =
    (tag: string) =>
    ({ children }: { children?: ReactNode }) =>
      createElement(tag, null, children);
  return {
    Button: element("button"),
    FieldGroup: element("div"),
    Input: ({ value }: { value: string }) => createElement("input", { value, readOnly: true }),
    Spinner: () => null,
  };
});

const item: ConnectionCatalogItem = {
  connectorId: "composio",
  slug: "gmail",
  name: "Gmail",
  logo: null,
  connected: true,
  noAuth: false,
};

function account(id: string, extra: Partial<Connection>): Connection {
  return {
    id,
    connectorId: "composio",
    provider: "gmail",
    displayName: id,
    status: "connected",
    capabilities: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("offers the bot choice on the member's own accounts only, and saves it for that account", async () => {
  const own = account("work", { allBots: false, botIds: ["bot-2"] });
  const setAccountBots = vi.fn();
  const state = {
    connections: [own, account("shared", { organization: true, manageable: false })],
    pending: null,
    labelDrafts: {},
    setLabelDrafts: vi.fn(),
    tools: [],
    toolsLoading: false,
    toolsFailed: false,
    connect: vi.fn(),
    revokeAccount: vi.fn(),
    uninstall: vi.fn(),
    renameAccount: vi.fn(),
    bots: [],
    botsPending: false,
    setAccountBots,
  } as unknown as PluginConnections;

  await act(async () =>
    root.render(<ConnectorDetail item={item} state={state} onBack={() => {}} />),
  );

  const controls = host.querySelectorAll<HTMLButtonElement>('[data-testid="agent-access"]');
  expect([...controls].map((control) => control.textContent)).toEqual(["bot-2"]);
  await act(async () => controls[0]!.click());
  expect(setAccountBots).toHaveBeenCalledWith(own, { allBots: false, botIds: ["bot-1"] });
});
