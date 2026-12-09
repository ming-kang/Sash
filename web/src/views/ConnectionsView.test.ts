// @vitest-environment happy-dom
import assert from "node:assert/strict";
import { mount } from "@vue/test-utils";
import { describe, it } from "vitest";
import { markRaw, nextTick } from "vue";
import { testStatus } from "../../../src/testing/state.js";
import { vTooltip } from "../directives/tooltip.js";
import { store } from "../stores/index.js";
import type { ConnectionItem } from "../types/index.js";
import ConnectionsView from "./ConnectionsView.vue";

function connection(): ConnectionItem {
  return {
    id: "connection-1",
    metadata: {
      network: "tcp",
      type: "http",
      sourceIP: "127.0.0.1",
      destinationIP: "192.0.2.1",
      sourcePort: "12345",
      destinationPort: "443",
      host: "example.test",
    },
    upload: 0,
    download: 0,
    start: "2026-09-08T00:00:00.000Z",
    chains: ["HK-01", "PROXY"],
    rule: "DomainSuffix",
    rulePayload: "example.test",
  };
}

describe("ConnectionsView", () => {
  it("updates a connection route when chain names change without changing length", async () => {
    const previous = {
      connections: store.connections,
      resourceLoaded: store.resourceLoaded,
      status: store.status,
    };
    const status = testStatus();
    status.core.running = true;
    status.core.healthy = true;
    store.status = status;
    store.resourceLoaded = { connections: true };
    store.connections = markRaw([connection()]);
    const wrapper = mount(ConnectionsView, { global: { directives: { tooltip: vTooltip } } });
    try {
      assert.equal(wrapper.get(".tag-chain").text(), "PROXY → HK-01");

      store.connections = markRaw([{ ...connection(), chains: ["JP-01", "PROXY"] }]);
      await nextTick();

      assert.equal(wrapper.get(".tag-chain").text(), "PROXY → JP-01");
    } finally {
      wrapper.unmount();
      store.connections = previous.connections;
      store.resourceLoaded = previous.resourceLoaded;
      store.status = previous.status;
    }
  });
});
