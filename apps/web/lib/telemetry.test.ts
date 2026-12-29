import assert from "node:assert/strict";
import { test } from "node:test";

import { stripQuery, stripQuerySpanProcessor, webTelemetryEnabled } from "./telemetry";

test("web telemetry only turns on with an exporter destination", () => {
  assert.equal(webTelemetryEnabled({}), false);
  assert.equal(webTelemetryEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: " " }), false);
  assert.equal(webTelemetryEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318" }), true);
  assert.equal(webTelemetryEnabled({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://localhost:4318/v1/traces" }), true);
  assert.equal(webTelemetryEnabled({ VERCEL_OTEL_ENDPOINTS: "[]" }), true);
  assert.equal(webTelemetryEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://c", OTEL_SDK_DISABLED: "true" }), false);
  assert.equal(webTelemetryEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://c", OTEL_TRACES_EXPORTER: "none" }), false);
});

test("URL attributes lose their query string before export", () => {
  const span = {
    attributes: {
      "http.target": "/invite/abc?token=secret-token",
      "http.url": "https://openwaka.com/api/auth/callback/google?code=xyz&state=1",
      "url.query": "code=xyz",
      "http.status_code": 500,
      "next.route": "/invite/[id]",
    } as Record<string, unknown>,
  };
  stripQuerySpanProcessor.onEnd(span);
  assert.deepEqual(span.attributes, {
    "http.target": "/invite/[id]",
    "http.url": "https://openwaka.com/api/auth/callback/google",
    "http.status_code": 500,
    "next.route": "/invite/[id]",
  });
  assert.equal(stripQuery("/plain"), "/plain");
  assert.equal(stripQuery("/invite/abc#secret"), "/invite/abc");
});

test("span names and URL attributes redact only the sensitive segment and retain the operation", () => {
  for (const [input, expected] of [
    ["/join/a%2Fb?source=mail", "/join/[token]"],
    ["https://waka.test/api/join/secret", "https://waka.test/api/join/[token]"],
    ["/invite/invitation-id/", "/invite/[id]/"],
    ["/api/invitations/invitation-id/accept#fragment", "/api/invitations/[id]/accept"],
    ["/connect/sealed.value/icon", "/connect/[token]/icon"],
    ["/approvals/secret?org=1", "/approvals/[token]"],
    ["https://waka.test/api/approvals/secret", "https://waka.test/api/approvals/[token]"],
    ["/p/document-id/raw", "/p/[id]/raw"],
    ["https://waka.test/api/docs/document-id/pdf", "https://waka.test/api/docs/[id]/pdf"],
    ["https://api.telegram.org/bot12345:ABC/sendMessage", "https://api.telegram.org/bot[redacted]/sendMessage"],
    ["api.telegram.org/bot12345:ABC/getMe", "api.telegram.org/bot[redacted]/getMe"],
    ["https://api.telegram.org/file/bot123456:SECRET_TOKEN/photos/file_0.jpg", "https://api.telegram.org/file/bot[redacted]/photos/file_0.jpg"],
    ["api.telegram.org:443/file/bot123:abc/getFile", "api.telegram.org:443/file/bot[redacted]/getFile"],
    ["/file/bot123%3AABC/photos/file.jpg", "/file/bot[redacted]/photos/file.jpg"],
    ["/bot12345:ABC/getMe", "/bot[redacted]/getMe"],
    ["/api/connect/start", "/api/connect/start"],
    ["/docs/memory", "/docs/memory"],
  ]) {
    const keys = ["http.target", "http.url", "url.full", "url.path", "next.rsc.url"];
    const attributes = Object.fromEntries(keys.map(key => [key, input]));
    attributes["next.span_name"] = "GET " + input;
    attributes["resource.name"] = input;
    const span = { name: "fetch GET " + input, attributes };
    stripQuerySpanProcessor.onEnd(span);
    assert.equal(span.name, "fetch GET " + expected);
    assert.equal(span.attributes["next.span_name"], "GET " + expected);
    assert.equal(span.attributes["resource.name"], expected);
    for (const key of keys) assert.equal(span.attributes[key], expected, key);
  }
});

test("arbitrary string and array attributes redact Telegram tokens and sensitive route segments without altering unrelated values", () => {
  const span = {
    name: "fetch POST https://api.telegram.org/bot99999:SECRET/getMe",
    attributes: {
      "resource.name": "https://api.telegram.org/bot99999:SECRET/getMe",
      "custom.fetch_target": "https://api.telegram.org/bot99999:SECRET/setWebhook",
      "custom.invite_ref": "opened https://openwaka.com/invite/inv-12345 and /join/tok-999",
      "custom.tags": ["https://api.telegram.org/bot99999:SECRET/getMe", "keep#fragment"],
      "http.user_agent": "Mozilla/5.0 (Macintosh) AppleWebKit/537.36",
    } as Record<string, unknown>,
  };
  stripQuerySpanProcessor.onEnd(span);
  assert.equal(span.name, "fetch POST https://api.telegram.org/bot[redacted]/getMe");
  assert.equal(span.attributes["resource.name"], "https://api.telegram.org/bot[redacted]/getMe");
  assert.equal(span.attributes["custom.fetch_target"], "https://api.telegram.org/bot[redacted]/setWebhook");
  assert.equal(span.attributes["custom.invite_ref"], "opened https://openwaka.com/invite/[id] and /join/[token]");
  assert.deepEqual(span.attributes["custom.tags"], ["https://api.telegram.org/bot[redacted]/getMe", "keep#fragment"]);
  assert.equal(span.attributes["http.user_agent"], "Mozilla/5.0 (Macintosh) AppleWebKit/537.36");
});

test("non-URL span names and non-string attributes keep their values", () => {
  const span = { name: "resolve #42", attributes: { "http.target": 503 } };
  stripQuerySpanProcessor.onEnd(span);
  assert.deepEqual(span, { name: "resolve #42", attributes: { "http.target": 503 } });
});

test("span and event fields remove credentials while retaining ordinary text and event metadata", () => {
  const file = "https://api.telegram.org/file/bot123456:SECRET_TOKEN/photos/file_0.jpg";
  const cleanFile = "https://api.telegram.org/file/bot[redacted]/photos/file_0.jpg";
  const message = `failed ${file}?download=private /bot123:private/send /join/private /connect/private#private`;
  const cleanMessage = `failed ${cleanFile} /bot[redacted]/send /join/[token] /connect/[token]`;
  const normal = "see https://example.test/search?q=flowers";
  const redirect = "https://waka.test/redirect?to=" + file;
  const span = {
    attributes: { file, redirect, note: "GET https://example.test/image?size=2&signature=private then retry", normal },
    status: { code: 2, message },
    events: [{
      name: message, time: [1, 2], attributes: {
        "exception.message": message, "url.query": "token=private", "http.url": [file + "?size=2", "/image?page=3"],
        "resource.name": ["GET /image?size=2"], tags: [normal, "see /image?code=private", 1],
      },
    }, { name: "retry" }],
  };
  stripQuerySpanProcessor.onEnd(span);
  assert.deepEqual(span.attributes, { file: cleanFile, redirect: "https://waka.test/redirect", note: "GET https://example.test/image then retry", normal });
  assert.deepEqual(span.status, { code: 2, message: cleanMessage });
  assert.deepEqual(span.events, [{
    name: cleanMessage, time: [1, 2], attributes: {
      "exception.message": cleanMessage, "http.url": [cleanFile, "/image"],
      "resource.name": ["GET /image"], tags: [normal, "see /image", 1],
    },
  }, { name: "retry" }]);
});
