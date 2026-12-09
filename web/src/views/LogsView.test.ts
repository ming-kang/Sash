// @vitest-environment happy-dom
import assert from "node:assert/strict";
import { mount } from "@vue/test-utils";
import { describe, it } from "vitest";
import { markRaw, nextTick } from "vue";
import { testStatus } from "../../../src/testing/state.js";
import { t } from "../i18n/index.js";
import { store } from "../stores/index.js";
import LogsView from "./LogsView.vue";

describe("LogsView", () => {
  it("keeps the paused empty state when logs arrive in the background", async () => {
    const previous = { logs: store.logs, status: store.status };
    const status = testStatus();
    status.core.running = true;
    status.core.healthy = true;
    store.status = status;
    store.logs = markRaw([]);
    const wrapper = mount(LogsView);
    try {
      await nextTick();
      assert.equal(wrapper.get(".log-empty").text(), t("logs.listening"));

      await wrapper.get(".log-pause").trigger("click");
      store.logs = markRaw([{ id: 1, type: "info", payload: "background" }]);
      await nextTick();

      assert.equal(wrapper.get(".log-empty").text(), t("logs.listening"));
      assert.equal(wrapper.find(".log-line").exists(), false);
    } finally {
      wrapper.unmount();
      store.logs = previous.logs;
      store.status = previous.status;
    }
  });
});
