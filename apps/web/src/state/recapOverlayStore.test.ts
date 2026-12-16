import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { useRecapOverlayStore as store } from "./recapOverlayStore";

const project = { environmentId: EnvironmentId.make("env"), projectId: ProjectId.make("project") };

describe("Recap overlay", () => {
  beforeEach(() => store.setState(store.getInitialState(), true));

  it("switches tabs without losing the project and clears the filter on close", () => {
    const actions = store.getState();
    expect(actions).toMatchObject({ open: false, activeTab: "needs-you", projectFilter: null });
    actions.toggleOverlay({ tab: "plans", projectFilter: project });
    expect(store.getState()).toMatchObject({
      open: true,
      activeTab: "plans",
      projectFilter: project,
    });
    actions.setActiveTab("working");
    expect(store.getState().projectFilter).toEqual(project);
    actions.setProjectFilter(null);
    expect(store.getState().projectFilter).toBeNull();
    actions.setProjectFilter(project);
    actions.toggleOverlay();
    expect(store.getState()).toMatchObject({ open: false, projectFilter: null });
    actions.openOverlay();
    expect(store.getState()).toMatchObject({ open: true, activeTab: "needs-you" });
  });

  it("keeps the opening trigger across tab changes and releases it on close", () => {
    const trigger = { isConnected: true } as HTMLElement;
    const actions = store.getState();
    actions.openOverlay({ returnFocusElement: trigger });
    actions.openOverlay({ tab: "drafts-queued" });
    expect(store.getState().returnFocusElement).toBe(trigger);
    actions.closeOverlay();
    expect(store.getState().returnFocusElement).toBeNull();
    actions.toggleOverlay({ returnFocusElement: { isConnected: false } as HTMLElement });
    expect(store.getState().returnFocusElement).toBeNull();
  });

  it("falls back only when the selected extension is disabled", () => {
    const actions = store.getState();
    actions.openOverlay({ tab: "plans", projectFilter: project });
    actions.reconcileActiveTab(new Set(["plans"]));
    expect(store.getState().activeTab).toBe("plans");
    actions.reconcileActiveTab(new Set());
    expect(store.getState()).toMatchObject({
      activeTab: "needs-you",
      open: true,
      projectFilter: project,
    });
    actions.setActiveTab("unread-done");
    actions.reconcileActiveTab(new Set());
    expect(store.getState().activeTab).toBe("unread-done");
  });
});
