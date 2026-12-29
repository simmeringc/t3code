import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAlignment } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { AppearanceSettingsPanel } from "../settings/AppearanceSettingsPanel";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import { PopoverCreateHandle } from "../ui/popover";
import { ChatCanvas } from "./ChatCanvas";
import { createChatCanvasStore } from "./canvasStore";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import "~/index.css";

const threadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("alignment"),
};

function shell() {
  const store = createChatCanvasStore();
  const handle = PopoverCreateHandle();
  const anchor = { current: null };
  return (
    alignment: ChatAlignment,
    sidebar: number,
    details = true,
    panel = 0,
    rightPanelOpen = panel > 0,
  ) => (
    <div className="fixed inset-0 flex" data-panel-animations>
      <div data-slot="sidebar-gap" style={{ width: sidebar }} />
      <ChatCanvas
        store={store}
        chatAlignment={alignment}
        threadRef={threadRef}
        rightPanelOpen={rightPanelOpen}
        detailsCardInlineOpen={details}
        preview={null}
        composerOverlayElement={null}
      >
        <div className="messages-timeline-scroll">
          <div className="chat-content-lane h-8" />
        </div>
        <div className="chat-composer-lane">
          <div className="chat-content-lane h-8" />
        </div>
        {details && (
          <ThreadDetailsCard
            threadRef={threadRef}
            handle={handle}
            anchor={anchor}
            contentKey="alignment"
          >
            {() => <div className="h-32" />}
          </ThreadDetailsCard>
        )}
      </ChatCanvas>
      <div style={{ width: panel }} />
    </div>
  );
}

function bounds(container: HTMLElement) {
  const rect = (selector: string) => container.querySelector(selector)!.getBoundingClientRect();
  const chat = rect(".messages-timeline-scroll .chat-content-lane");
  const composer = rect(".chat-composer-lane .chat-content-lane");
  expect(Math.abs(chat.left - composer.left)).toBeLessThan(1);
  expect(Math.abs(chat.right - composer.right)).toBeLessThan(1);
  return {
    chat,
    canvas: rect("[data-chat-canvas]"),
    card: () => rect("[data-thread-details-card]"),
  };
}

it("anchors both columns to the window until padding or inline details constrain them", async () => {
  await page.viewport(1512, 900);
  const layout = shell();
  await using screen = await render(layout("window", 0));
  const initial = bounds(screen.container).chat;
  expect(initial.width).toBe(736);
  expect(initial.left).toBe(388);
  for (const details of [true, false]) {
    await screen.rerender(layout("window", 0, details));
    const sidebar = screen.container.querySelector<HTMLElement>('[data-slot="sidebar-gap"]')!;
    // Read synchronously before ResizeObserver so only live CSS can hold the anchor.
    for (const width of [256, 0, 128, 256, 340, 360, 420]) {
      sidebar.style.width = `${width}px`;
      const { chat, card } = bounds(screen.container);
      expect(Math.abs(chat.left - Math.max(initial.left, width + 48))).toBeLessThan(1);
      expect(chat.left - width).toBeGreaterThanOrEqual(48);
      if (details) expect(card().left - chat.right).toBeGreaterThanOrEqual(32);
    }
    sidebar.style.width = "0px";
  }
});

it("balances open space in lane mode and in a split window", async () => {
  await page.viewport(1728, 900);
  const layout = shell();
  await using screen = await render(layout("lane", 256));
  for (const ui of [layout("lane", 256), layout("window", 128, true, 360)]) {
    await screen.rerender(ui);
    await vi.waitFor(() => {
      const { chat, canvas, card } = bounds(screen.container);
      expect(chat.width).toBe(736);
      expect(chat.left - canvas.left).toBe(card().left - chat.right);
    });
  }
});

it("fills the available width when Wide and Full share the same probe size", async () => {
  await page.viewport(1408, 900);
  const root = document.documentElement;
  const original = root.dataset.chatWidth;
  using _restore = {
    [Symbol.dispose]() {
      if (original === undefined) delete root.dataset.chatWidth;
      else root.dataset.chatWidth = original;
    },
  };
  root.dataset.chatWidth = "wide";
  const layout = shell();
  await using screen = await render(layout("window", 256));
  root.dataset.chatWidth = "full";
  await vi.waitFor(() => {
    const { chat, card, canvas } = bounds(screen.container);
    expect(canvas.width).toBe(1152);
    expect(chat.left - canvas.left).toBe(48);
    expect(card().left - chat.right).toBe(32);
    expect(
      screen.container
        .querySelector<HTMLElement>("[data-chat-canvas]")!
        .style.getPropertyValue("--chat-lane-inset-end"),
    ).toBe("276px");
  });
  await screen.rerender(layout("window", 256, false));
  const { chat, canvas } = bounds(screen.container);
  expect(chat.width).toBe(canvas.width - 96);
  expect(chat.left - canvas.left).toBe(48);
  await page.viewport(390, 844);
  await screen.rerender(layout("window", 0));
  await vi.waitFor(() => {
    const mobile = bounds(screen.container).chat;
    expect(mobile.left).toBe(12);
    expect(mobile.width).toBe(366);
  });
});

it("resets alignment independently of chat width in Appearance", async () => {
  await page.viewport(1440, 900);
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}} deviceOnly>
      <AppearanceSettingsPanel />
    </SettingsScopeProvider>,
    { router: "/settings/appearance" },
  );
  const width = screen.getByRole("combobox", { name: "Chat width", exact: true });
  const alignment = screen.getByRole("combobox", { name: "Chat alignment" });
  await width.click();
  await page.getByRole("option", { name: "Wide", exact: true }).click();
  await expect.element(alignment).toHaveTextContent("Window");
  for (const name of ["Open lane", "Canvas"]) {
    await alignment.click();
    await page.getByRole("option", { name }).click();
    await expect.element(alignment).toHaveTextContent(name);
  }
  await screen.getByRole("button", { name: "Reset chat alignment to default" }).click();
  await expect.element(alignment).toHaveTextContent("Window");
  await expect.element(width).toHaveTextContent("Wide");
  await screen.getByRole("button", { name: "Reset chat width to default" }).click();
});

it("keeps chat smoothly anchored without jumping left while a right panel animates closed", async () => {
  await page.viewport(1728, 900);
  const layout = shell();
  // rightPanelOpen flips false immediately while the inline right panel width animates down to 0.
  await using screen = await render(layout("window", 256, false, 200, false));
  await vi.waitFor(() => {
    const { chat, canvas } = bounds(screen.container);
    expect(canvas.width).toBe(1272);
    expect(Math.abs(chat.left - canvas.left - 240)).toBeLessThan(1);
    expect(Math.abs(chat.left - 496)).toBeLessThan(1);
  });
  await screen.rerender(layout("window", 256, false, 0, false));
  await vi.waitFor(() => {
    const { chat, canvas } = bounds(screen.container);
    expect(canvas.width).toBe(1472);
    expect(Math.abs(chat.left - canvas.left - 240)).toBeLessThan(1);
    expect(Math.abs(chat.left - 496)).toBeLessThan(1);
  });
});

it("centers an embedded right-hand sub-pane inside its own column", async () => {
  await page.viewport(1728, 900);
  const layout = shell();
  // Embedded side-chat / workflow panes live at a large canvasLeft and pass chatAlignment="canvas".
  await using screen = await render(layout("canvas", 828, false, 0, false));
  await vi.waitFor(() => {
    const { chat, canvas } = bounds(screen.container);
    expect(canvas.width).toBe(900);
    expect(Math.abs(chat.left - canvas.left - 82)).toBeLessThan(1);
    expect(Math.abs(canvas.right - chat.right - 82)).toBeLessThan(1);
  });
});
