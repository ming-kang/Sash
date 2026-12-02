import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "vitest";
import YAML from "yaml";
import {
  asCoreConfigDocument,
  buildDefaultConfig,
  fetchSubscriptionProfile,
  overlayManagedKeys,
  parseContentDispositionFilename,
  parseSafeHttpUrl,
  parseSubscriptionUserinfo,
  renderConfig,
  resolveSubscriptionRedirect,
  stripManagedKeys,
  tunDisabledGeneratedConfig,
} from "./mihomo-config.js";
import type { SashSettings } from "./settings.js";
import { defaultTunSettings } from "./tun-settings.js";

describe("mihomo-config", () => {
  const mockSettings: SashSettings = {
    mixedPort: 7890,
    controller: "127.0.0.1:9090",
    secret: "test-secret-1234",
    allowLan: false,
    daemonPort: 19090,
    daemonSecret: "test-daemon-secret-1234",
    systemProxy: false,
    tun: defaultTunSettings(),
  };

  describe("asCoreConfigDocument", () => {
    it("accepts any non-array object and rejects every other document", () => {
      const document = { proxies: [] };
      assert.equal(asCoreConfigDocument(document), document);
      for (const value of [null, undefined, [], ["proxies"], "str", 12345, true]) {
        assert.throws(() => asCoreConfigDocument(value), /not a core configuration document/);
      }
    });
  });

  describe("tunDisabledGeneratedConfig", () => {
    it("serializes the document with TUN disabled while retaining generated metadata", () => {
      const generated = {
        yaml: "mixed-port: 7890\ntun:\n  enable: true\n  stack: system\n",
        proxyCount: 2,
        source: "subscription" as const,
        warnings: ["kept"],
      };
      const disabled = tunDisabledGeneratedConfig(generated);
      assert.deepEqual(YAML.parse(disabled.yaml).tun, { enable: false });
      assert.equal(YAML.parse(disabled.yaml)["mixed-port"], 7890);
      assert.equal(disabled.proxyCount, 2);
      assert.equal(disabled.source, "subscription");
      assert.deepEqual(disabled.warnings, ["kept"]);
      assert.equal(YAML.parse(generated.yaml).tun.enable, true);
    });
  });

  describe("parseSafeHttpUrl", () => {
    it("accepts only valid http(s) URLs", () => {
      assert.equal(parseSafeHttpUrl("https://example.com/path"), "https://example.com/path");
      assert.equal(parseSafeHttpUrl("http://example.com"), "http://example.com/");
      assert.equal(parseSafeHttpUrl("javascript:alert(1)"), undefined);
      assert.equal(parseSafeHttpUrl("not a url"), undefined);
    });
  });

  describe("subscription metadata and redirects", () => {
    it("parses subscription documents with their metadata headers", async () => {
      const text = 'proxies: []\nrules: ["DOMAIN,example.test,DIRECT"]\n';
      const server = http.createServer((_req, res) => {
        res.setHeader("subscription-userinfo", "upload=0;download=1;total=2");
        res.setHeader("profile-update-interval", "12");
        res.end(text);
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      assert.ok(address && typeof address === "object");
      try {
        const fetched = await fetchSubscriptionProfile(`http://127.0.0.1:${address.port}`);
        assert.equal("doc" in fetched, false, "fetch returns source text, not a second document");
        assert.deepEqual(fetched.subInfo, { upload: 0, download: 1, total: 2 });
        assert.equal(fetched.intervalHours, 12);
        assert.equal(fetched.yamlText, text);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it("sends a clash-verge versioned user agent so gateways do not filter newer protocols", async () => {
      const text = 'proxies: []\nrules: ["DOMAIN,example.test,DIRECT"]\n';
      const agents: string[] = [];
      const server = http.createServer((req, res) => {
        agents.push(req.headers["user-agent"] ?? "");
        res.end(text);
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      assert.ok(address && typeof address === "object");
      try {
        await fetchSubscriptionProfile(`http://127.0.0.1:${address.port}`);
        assert.ok(agents.length > 0);
        for (const agent of agents) {
          assert.match(
            agent,
            /^clash-verge\/v\d+\.\d+\.\d+/,
            "v2board-style gateways gate hysteria2/anytls behind a clash-verge version",
          );
          assert.ok(agent.includes("sash"), "user agent keeps the sash token");
        }
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it("rejects a subscription body that is not a core configuration document", async () => {
      const server = http.createServer((_req, res) => res.end("scalar"));
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      assert.ok(address && typeof address === "object");
      try {
        await assert.rejects(
          fetchSubscriptionProfile(`http://127.0.0.1:${address.port}`),
          /not a core configuration document/,
        );
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it("keeps missing quota values unknown while accepting explicit zero", () => {
      for (const header of [
        "upload=;download=0;total=10",
        "upload=0;download= ;total=10",
        "upload=0;download=0;total=",
      ])
        assert.equal(parseSubscriptionUserinfo(header), undefined);
      assert.deepEqual(parseSubscriptionUserinfo("upload=0;download=0;total=0;expire="), {
        upload: 0,
        download: 0,
        total: 0,
      });
    });

    it("removes terminal control characters from Content-Disposition filenames", () => {
      assert.equal(
        parseContentDispositionFilename('attachment; filename="plan\r\nnext.yaml"'),
        "plannext",
      );
      assert.equal(
        parseContentDispositionFilename("attachment; filename*=UTF-8''plan%00%7F.yaml"),
        "plan",
      );
    });

    it("refuses redirect targets outside http(s)", () => {
      const current = new URL("https://subscriptions.example/profile");
      assert.throws(
        () => resolveSubscriptionRedirect(current, current, "ftp://subscriptions.example/next"),
        /non-http\(s\)/,
      );
      assert.throws(
        () => resolveSubscriptionRedirect(current, current, "file:///etc/passwd"),
        /non-http\(s\)/,
      );
      assert.equal(
        resolveSubscriptionRedirect(current, current, "/next").href,
        "https://subscriptions.example/next",
      );
    });
  });

  describe("buildDefaultConfig", () => {
    it("returns valid default config object with DIRECT-only proxy group and MATCH rule", () => {
      const config = buildDefaultConfig();
      assert.equal(config.mode, "rule");
      assert.equal(config["log-level"], "info");
      assert.equal(config.ipv6, true);
      assert.deepEqual(config.proxies, []);
      assert.deepEqual(config["proxy-groups"], [
        { name: "PROXY", type: "select", proxies: ["DIRECT"] },
      ]);
      assert.deepEqual(config.rules, ["MATCH,PROXY"]);
    });
  });

  describe("overlayManagedKeys", () => {
    it("generates enabled TUN and fills only missing DNS fields", () => {
      const options = { ...mockSettings, tun: { ...defaultTunSettings(), enable: true } };
      const dns = { nameserver: ["1.1.1.1"], "enhanced-mode": "redir-host" };
      const overlaid = overlayManagedKeys({ dns }, options);
      assert.deepEqual(overlaid.dns, { ...dns, listen: "127.0.0.1:1053", enable: true });
      assert.deepEqual(overlaid.tun, {
        enable: true,
        stack: "mixed",
        "auto-route": true,
        "strict-route": false,
        "auto-detect-interface": true,
        "dns-hijack": ["any:53", "tcp://any:53"],
        "route-exclude-address": [],
        ...(process.platform === "darwin" ? { "dns-mode": "native" } : {}),
      });
      assert.ok(overlayManagedKeys({}, options).dns);
      const fixed = overlayManagedKeys(
        { dns: { enable: false, nameserver: ["1.1.1.1"] } },
        options,
      );
      assert.equal((fixed.dns as { enable: boolean }).enable, true);
    });

    it("keeps profile TUN keys while merging managed keys and warning on overrides", () => {
      const options = { ...mockSettings, tun: { ...defaultTunSettings(), enable: true } };
      const warnings: string[] = [];
      const overlaid = overlayManagedKeys(
        {
          tun: {
            enable: true,
            "strict-route": true,
            mtu: 1500,
            "udp-timeout": 300,
            "dns-hijack": ["any:53", "tls://8.8.8.8:853"],
            "route-exclude-address": ["10.0.0.0/8"],
          },
        },
        options,
        warnings,
      );
      assert.deepEqual(overlaid.tun, {
        enable: true,
        stack: "mixed",
        "auto-route": true,
        "strict-route": false,
        "auto-detect-interface": true,
        "dns-hijack": ["any:53", "tls://8.8.8.8:853", "tcp://any:53"],
        "route-exclude-address": ["10.0.0.0/8"],
        mtu: 1500,
        "udp-timeout": 300,
        ...(process.platform === "darwin" ? { "dns-mode": "native" } : {}),
      });
      assert.ok(warnings.some((w) => w.includes("tun.strict-route")));
      assert.ok(!warnings.some((w) => w.includes("tun.enable")));
    });

    it("preserves DNS and provider options while disabling profile TUN without mutating input", () => {
      const profile = {
        tun: { enable: true, "auto-route": true },
        dns: { enable: false, nameserver: ["1.1.1.1"] },
        "proxy-groups": [{ name: "PROXY", type: "url-test", "expected-status": 204 }],
        "rule-providers": {
          remote: { type: "http", url: "https://example.test/rules", proxy: "PROXY" },
        },
      };
      const original = structuredClone(profile);
      const overlaid = overlayManagedKeys(profile, mockSettings);
      assert.deepEqual(profile, original);
      assert.deepEqual(overlaid.tun, { enable: false, "auto-route": true });
      assert.deepEqual(overlaid.dns, profile.dns);
      assert.deepEqual(overlaid["proxy-groups"], [
        { name: "PROXY", type: "url-test", "expected-status": 204, "empty-fallback": "REJECT" },
        {
          name: "GLOBAL",
          type: "select",
          proxies: ["PROXY"],
          "include-all": true,
          "default-selected": "PROXY",
          "empty-fallback": "REJECT",
        },
      ]);
      assert.deepEqual(profile["proxy-groups"], original["proxy-groups"]);
      assert.deepEqual(overlaid["rule-providers"], profile["rule-providers"]);
    });

    it("uses the MATCH group as the generated GLOBAL default without mutating profile groups", () => {
      const profile = {
        "proxy-groups": [
          { name: "JP", type: "url-test", use: ["airport"] },
          { name: "PROXY", type: "select", proxies: ["JP"] },
        ],
        rules: ["GEOSITE,cn,DIRECT", "MATCH,PROXY"],
      };
      const original = structuredClone(profile);
      const overlaid = overlayManagedKeys(profile, mockSettings);
      const groups = overlaid["proxy-groups"] as Array<Record<string, unknown>>;
      const global = groups.find((group) => group.name === "GLOBAL");
      assert.deepEqual(global, {
        name: "GLOBAL",
        type: "select",
        proxies: ["PROXY", "JP"],
        "include-all": true,
        "default-selected": "PROXY",
        "empty-fallback": "REJECT",
      });
      assert.deepEqual(profile, original);
    });

    it("keeps an explicit GLOBAL group while adding its empty fallback", () => {
      const explicit = { name: "GLOBAL", type: "select", proxies: ["node-a"] };
      const original = structuredClone(explicit);
      const overlaid = overlayManagedKeys({ "proxy-groups": [explicit] }, mockSettings);
      assert.deepEqual(overlaid["proxy-groups"], [{ ...original, "empty-fallback": "REJECT" }]);
      assert.deepEqual(explicit, original);
    });

    it("fails empty groups closed in generated configs regardless of TUN state", () => {
      for (const enable of [false, true]) {
        const settings = { ...mockSettings, tun: { ...defaultTunSettings(), enable } };
        const generated = renderConfig(
          {
            "proxy-groups": [
              { name: "Auto", type: "url-test", use: ["airport"] },
              {
                name: "CompatibleFallback",
                type: "select",
                proxies: [],
                "empty-fallback": "COMPATIBLE",
              },
              { name: "PinnedFallback", type: "select", proxies: [], "empty-fallback": "node-a" },
            ],
          },
          settings,
          "subscription",
        );
        const document = YAML.parse(generated.yaml) as Record<string, unknown>;
        const groups = document["proxy-groups"] as Array<Record<string, unknown>>;
        assert.equal(groups.find((group) => group.name === "Auto")?.["empty-fallback"], "REJECT");
        assert.equal(
          groups.find((group) => group.name === "CompatibleFallback")?.["empty-fallback"],
          "REJECT",
        );
        assert.equal(
          groups.find((group) => group.name === "PinnedFallback")?.["empty-fallback"],
          "node-a",
        );
        assert.ok(
          generated.warnings?.some(
            (warning) => warning.includes("CompatibleFallback") && !warning.includes("TUN"),
          ),
        );
      }
    });

    it("overrides managed keys while preserving unmanaged subscription keys", () => {
      const subscriptionBase: Record<string, unknown> = {
        "mixed-port": 1111,
        port: 2222,
        "socks-port": 3333,
        "external-controller": "0.0.0.0:1111",
        "external-controller-tls": "0.0.0.0:2222",
        "external-controller-unix": "/tmp/controller.sock",
        "external-controller-pipe": "controller-pipe",
        tunnels: ["tcp,0.0.0.0:27894,example.com:80,DIRECT"],
        "external-ui": "old-ui",
        "external-ui-url": "https://example.com/ui.tar.gz",
        "external-ui-name": "old-ui-name",
        secret: "old-secret",
        "allow-lan": true,
        tun: { enable: false },
        mode: "rule",
        dns: { enable: true, nameserver: ["1.1.1.1"] },
        proxies: [{ name: "sub-node", type: "ss", server: "1.2.3.4", port: 443 }],
        rules: ["DOMAIN,example.com,DIRECT", "MATCH,PROXY"],
      };

      const settings: SashSettings = {
        mixedPort: 7890,
        controller: "127.0.0.1:9090",
        secret: "managed-secret",
        allowLan: false,
        daemonPort: 19090,
        daemonSecret: "daemon-secret",
        systemProxy: false,
        tun: defaultTunSettings(),
      };

      const overlaid = overlayManagedKeys(subscriptionBase, settings);

      assert.equal(overlaid["mixed-port"], 7890);
      assert.equal(overlaid["allow-lan"], false);
      assert.equal(overlaid["external-controller"], "127.0.0.1:9090");
      assert.equal(overlaid.secret, "managed-secret");
      assert.equal("external-ui" in overlaid, false);
      assert.equal("port" in overlaid, false);
      assert.equal("socks-port" in overlaid, false);
      assert.equal("external-ui-url" in overlaid, false);
      assert.equal("external-ui-name" in overlaid, false);
      assert.equal("external-controller-tls" in overlaid, false);
      assert.equal("external-controller-unix" in overlaid, false);
      assert.equal("external-controller-pipe" in overlaid, false);
      assert.equal("tunnels" in overlaid, false);
      assert.deepEqual(overlaid.tun, { enable: false });

      assert.equal(overlaid.mode, "rule");
      assert.deepEqual(overlaid.dns, { enable: true, nameserver: ["1.1.1.1"] });
      assert.deepEqual(overlaid.proxies, [
        { name: "sub-node", type: "ss", server: "1.2.3.4", port: 443 },
      ]);
      assert.deepEqual(overlaid.rules, ["DOMAIN,example.com,DIRECT", "MATCH,PROXY"]);
    });

    it("strips every managed operational key without changing profile routing content", () => {
      const stripped = stripManagedKeys({
        "mixed-port": 7890,
        port: 8080,
        "external-controller": "127.0.0.1:9090",
        secret: "secret",
        tun: { enable: true },
        "allow-lan": true,
        proxies: [{ name: "node" }],
        rules: ["MATCH,DIRECT"],
      });

      assert.deepEqual(stripped, {
        proxies: [{ name: "node" }],
        rules: ["MATCH,DIRECT"],
      });
    });
  });
});
