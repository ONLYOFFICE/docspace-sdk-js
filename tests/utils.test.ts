/**
 * (c) Copyright Ascensio System SIA 2026
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * @license
 */

import { vi } from "vitest";

import {
  customUrlSearchParams,
  validateCSP,
  getConfigFromParams,
  getCSPErrorBody,
  getLoaderStyle,
  getFramePath,
  getJwtExpiry,
} from "../src/utils";
import { cspCheckErrorText, cspErrorText, defaultConfig } from "../src/constants";
import { SDKError, SDKErrorCode } from "../src/errors";
import type { TFrameConfig } from "../src/types";
import { SDKMode, Theme } from "../src/enums";

const registerScript = (src: string) => {
  const script = document.createElement("script");
  script.src = src;
  document.body.appendChild(script);
  Object.defineProperty(document, "currentScript", { value: script, configurable: true });
  return script;
};

const originalLocation = window.location;

afterEach(() => {
  const scripts = Array.from(document.querySelectorAll("script"));
  scripts.forEach((s) => s.parentElement?.removeChild(s));

  Object.defineProperty(window, "location", {
    value: originalLocation,
    writable: true,
    configurable: true,
  });
  vi.restoreAllMocks();
});

describe("customUrlSearchParams", () => {
  test.each<[{[k: string]: any}, string, string]>([
    [{ key1: "value1", key2: "value2" }, "key1=value1&key2=value2", "string values"],
    [{ key1: 1, key2: 2 }, "key1=1&key2=2", "number values"],
    [{ key1: true, key2: false }, "key1=true&key2=false", "boolean values"],
    [{ key1: "value1", key2: 2, key3: true }, "key1=value1&key2=2&key3=true", "mixed values"],
    [{}, "", "empty object"],
  ])("serializes %s (%s)", (input, expected) => {
    const result = customUrlSearchParams(input);
    expect(result).toBe(expected);
  });

  test("should omit undefined & null values", () => {
    const result = customUrlSearchParams({ a: "1", b: undefined, c: null });
    expect(result).toBe("a=1");
  });

  test("returns empty string for falsy input", () => {
    expect(customUrlSearchParams(null as any)).toBe("");
    expect(customUrlSearchParams(undefined as any)).toBe("");
  });
});

describe("validateCSP", () => {
  const defaultOrigin = window.location.origin;
  const host = window.location.host;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  test("passes when origin includes targetSrc (short-circuit) and skips fetch", async () => {
    const fetchSpy = vi.spyOn(global, "fetch");
    await expect(validateCSP(defaultOrigin)).resolves.toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("passes when host is in fetched domains", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ response: { domains: [host, `https://${host}/path`] } }),
    } as Response);
    await expect(validateCSP("https://remote.example"))
      .resolves.toBeUndefined();
  });

  test("passes when host is empty but origin host matches (simulated by domains including origin host)", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ response: { domains: [new URL(defaultOrigin).host] } }),
    } as Response);
    await expect(validateCSP("https://remote.example"))
      .resolves.toBeUndefined();
  });

  test("throws CSPViolation when host not included, without retrying", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ response: { domains: ["other.com"] } }),
    } as Response);
    const error = await validateCSP("https://remote.example").catch((e) => e);
    expect(error).toBeInstanceOf(SDKError);
    expect(error.code).toBe(SDKErrorCode.CSPViolation);
    expect(error.message).toBe(cspErrorText);
    expect(error.recoverable).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  describe("an allowlist that cannot be read", () => {
    const htmlAnswer = {
      ok: true,
      json: () => Promise.reject(new SyntaxError("Unexpected token '<'")),
    } as unknown as Response;
    const allowlist = (domains: string[]) =>
      ({ ok: true, json: () => Promise.resolve({ response: { domains } }) }) as Response;

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    test("is requested again after 1, 2 and 4 seconds, then fails", async () => {
      const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(htmlAnswer);
      const pending = validateCSP("https://remote.example").catch((e) => e);

      await vi.advanceTimersByTimeAsync(0);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(999);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2000);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(4000);
      expect(fetchSpy).toHaveBeenCalledTimes(4);

      const error = await pending;
      expect(error).toBeInstanceOf(SDKError);
      expect(error.code).toBe(SDKErrorCode.CSPCheckFailed);
      await vi.runAllTimersAsync();
      expect(fetchSpy).toHaveBeenCalledTimes(4);
    });

    test("passes once a repeated request gets the allowlist", async () => {
      const fetchSpy = vi
        .spyOn(global, "fetch")
        .mockResolvedValueOnce(htmlAnswer)
        .mockResolvedValueOnce(allowlist([host]));
      const pending = validateCSP("https://remote.example");

      await vi.runAllTimersAsync();

      await expect(pending).resolves.toBeUndefined();
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    test("reports a missing host found on a repeated request as CSPViolation", async () => {
      vi.spyOn(global, "fetch")
        .mockResolvedValueOnce(htmlAnswer)
        .mockResolvedValueOnce(allowlist(["other.com"]));
      const pending = validateCSP("https://remote.example").catch((e) => e);

      await vi.runAllTimersAsync();

      expect((await pending).code).toBe(SDKErrorCode.CSPViolation);
    });
  });

  test.each<[string, () => Promise<Response>, string]>([
    [
      "an HTML page instead of JSON",
      () =>
        Promise.resolve({
          ok: true,
          json: () => Promise.reject(new SyntaxError("Unexpected token '<'")),
        } as unknown as Response),
      "The answer is not JSON",
    ],
    [
      "an error status",
      () => Promise.resolve({ ok: false, status: 502, json: () => Promise.resolve({}) } as unknown as Response),
      "status 502",
    ],
    [
      "a failed request",
      () => Promise.reject(new TypeError("Failed to fetch")),
      "The request failed",
    ],
    [
      "JSON without a domains list",
      () => Promise.resolve({ ok: true, json: () => Promise.resolve({ response: {} }) } as Response),
      "no list of domains",
    ],
  ])("throws CSPCheckFailed, not CSPViolation, on %s", async (_, answer, reason) => {
    vi.useFakeTimers();
    vi.spyOn(global, "fetch").mockImplementation(answer);
    const pending = validateCSP("https://remote.example").catch((e) => e);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    const error = await pending;
    expect(error).toBeInstanceOf(SDKError);
    expect(error.code).toBe(SDKErrorCode.CSPCheckFailed);
    expect(error.recoverable).toBe(true);
    expect(error.message.startsWith(cspCheckErrorText)).toBe(true);
    expect(error.message).toContain(reason);
    expect(error.message).not.toContain(cspErrorText);
  });
});

describe("getConfigFromParams", () => {
  test("returns merged default config from URL parameters", () => {
    registerScript(
      "https://example.com/api.js?src=&showHeaderBanner=none&showMenu=false&withSearch=true&count=100&mode=manager"
    );
    const result = getConfigFromParams();
    expect(result).toEqual(defaultConfig);
  });

  test("applies provided src and mode", () => {
    registerScript(
      "https://example.com?src=https://example.com&mode=editor"
    );
    const config = getConfigFromParams();
    expect(config).toEqual({
      ...defaultConfig,
      src: "https://example.com",
      mode: "editor",
    });
  });

  test("adds non-filter extra options at root level", () => {
    registerScript(
      "https://example.com/api.js?src=https://example.com&mode=editor&test=true"
    );
    const result = getConfigFromParams();
  expect(result).toHaveProperty("test", true);
  });

  test("maps filter keys into filter object only", () => {
    registerScript(
      "https://example.com/api.js?src=&mode=manager&count=50&search=query"
    );
    const result = getConfigFromParams();
    expect(result?.filter?.count).toBe("50");
    expect(result?.filter?.search).toBe("query");
  });

  test("returns the defaults when document.currentScript is null (module script, bundled api.js)", () => {
    Object.defineProperty(document, "currentScript", { value: null, configurable: true });
    expect(getConfigFromParams()).toEqual(defaultConfig);
  });

  test("keeps an encoded ampersand inside a value", () => {
    registerScript("https://example.com/api.js?src=https://example.com&mode=manager&search=a%26b");
    expect(getConfigFromParams().filter?.search).toBe("a&b");
  });

  test("ignores inherited keys when routing filter params", () => {
    registerScript("https://example.com/api.js?src=https://example.com&mode=manager&toString=x");
    const result = getConfigFromParams();
    expect(result.filter).not.toHaveProperty("toString", "x");
    expect(result).toHaveProperty("toString", "x");
  });

  describe("filter param syntax", () => {
    test("bare filter keys are case-sensitive: sortOrder maps, sortorder does not", () => {
      registerScript(
        "https://example.com/api.js?src=&mode=manager&sortOrder=ascending&sortorder=descending"
      );
      const result = getConfigFromParams();
      expect(result?.filter?.sortOrder).toBe("ascending");
      expect(result?.filter).not.toHaveProperty("sortorder");
      expect(result).toHaveProperty("sortorder", "descending");
    });

    test("groupId is routed into config.filter", () => {
      registerScript("https://example.com/api.js?src=&mode=manager&groupId=42");
      const result = getConfigFromParams();
      expect(result?.filter?.groupId).toBe("42");
      expect(result).not.toHaveProperty("groupId");
    });

    test("legacy bracket syntax filter[...] is not mapped into config.filter", () => {
      registerScript(
        "https://example.com/api.js?src=&mode=manager&filter[count]=25&filter[sortorder]=descending"
      );
      const result = getConfigFromParams();
      expect(result?.filter?.count).toBe(defaultConfig.filter?.count);
      expect(result?.filter?.sortOrder).toBe(defaultConfig.filter?.sortOrder);
      expect(result).toHaveProperty(["filter[count]"], "25");
      expect(result?.filter).not.toHaveProperty("filter[count]");
    });
  });
});

describe("getCSPErrorBody", () => {
  test.each([
    "https://example.com",
    "https://another-example.com",
  ])("generates HTML containing dynamic src for %s", (src) => {
    const result = getCSPErrorBody(src);
    expect(result).toContain(`${src}/static/images/logo/lightsmall.svg`);
    expect(result).toContain(cspErrorText);
    expect(result).toContain(`${src}/developer-tools/javascript-sdk`);
  });

  test("a failed check shows its own message without the advice to add the domain", () => {
    const result = getCSPErrorBody("https://example.com", SDKErrorCode.CSPCheckFailed);
    expect(result).toContain(cspCheckErrorText);
    expect(result).not.toContain(cspErrorText);
    expect(result).not.toContain("/developer-tools/javascript-sdk");
  });
});

describe("getLoaderStyle", () => {
  test.each(["loader", "spinner", "any-class"])(
    "returns CSS containing expected class token for %s",
    (className) => {
      const css = getLoaderStyle(className);
      expect(css).toContain(`.${className}`);
      expect(css).toContain("@keyframes rotate");
    }
  );
});

describe("getFramePath", () => {
  describe("getFramePath modes", () => {
    test("Manager mode with id adds folder param and omits withSubfolders when false", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Manager,
        id: "1",
        rootPath: "/root/",
        filter: { withSubfolders: false },
      };
      const path = getFramePath(config);
      expect(path).toMatch(/\/root\/1\/filter\?folder=1/);
      expect(path).not.toContain("withSubfolders=false");
    });

    test("Manager mode passes the theme param", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Manager,
        rootPath: "/rooms/shared/",
        theme: Theme.Base,
        filter: { search: "" },
      };
      const path = getFramePath(config);
      expect(path).toContain("theme=Base");
    });

    test("Manager mode passes filter.groupId and omits it when unset", () => {
      const withGroup = getFramePath({
        ...defaultConfig,
        mode: SDKMode.Manager,
        filter: { ...defaultConfig.filter, groupId: "42" },
      });
      expect(withGroup).toContain("groupId=42");

      const withoutGroup = getFramePath({ ...defaultConfig, mode: SDKMode.Manager });
      expect(withoutGroup).not.toContain("groupId");
    });

    test("Manager mode with requestToken uses key query style", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Manager,
        id: "55",
        requestToken: "abc123",
        rootPath: "/rooms/shared/",
        filter: { search: "doc" },
      };
      const path = getFramePath(config);
      expect(path).toContain("?key=abc123");
      expect(path).toContain("search=doc");
      expect(path).not.toContain("filter?");
    });

    test("PublicRoom mode builds expected path", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.PublicRoom,
        id: "999",
        requestToken: "tok",
        showFilter: true,
        showHeader: true,
        showTitle: false,
        theme: "Base",
      } as any;
      const path = getFramePath(config);
      expect(path).toContain("/sdk/public-room");
      expect(path).toContain("folder=999");
      expect(path).toContain("key=tok");
    });

    test("RoomSelector mode base path", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.RoomSelector,
      };
      const path = getFramePath(config);
      expect(path).toBe(`/sdk/room-selector`);
    });

    test("FileSelector mode with selectorType", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.FileSelector,
        selectorType: "all",
      } as any;
      const path = getFramePath(config);
      expect(path).toBe("/sdk/file-selector?selectorType=all");
    });

    test.each([
      "undefined",
      "null",
    ])("Editor mode uses fileId -1 when id is %s", (id) => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Editor,
        id,
        editorType: "desktop",
      } as any;
      const path = getFramePath(config);
      expect(path).toContain("fileId=-1");
    });

    test("Editor mode uses fileId -1 when id is missing", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Editor,
        editorType: "desktop",
      } as any;
      const path = getFramePath(config);
      expect(path).toContain("fileId=-1");
    });

    test("Editor mode includes editorGoBack true", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Editor,
        id: "123",
        editorType: "desktop",
        editorGoBack: true,
        theme: "Base",
      } as any;
      const path = getFramePath(config);
      expect(path).toContain("/doceditor?theme=Base&isSDK=true&fileId=123&editorType=desktop&editorGoBack=true");
    });

    test("Editor mode with onEditorCloseCallback converts editorGoBack to event", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Editor,
        id: "1",
        editorType: "desktop",
        events: { onEditorCloseCallback: () => {} },
      } as any;
      const path = getFramePath(config);
      expect(path).toContain("editorGoBack=event");
    });

    test("Viewer mode includes action=view", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Viewer,
        id: "123",
        editorType: "embedded",
        theme: "Dark",
      } as any;
      const path = getFramePath(config);
      expect(path).toContain("action=view");
      expect(path).toContain("fileId=123");
    });

    test("System mode base path", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.System,
      };
      const path = getFramePath(config);
      expect(path).toBe("/old-sdk/system");
    });

    test("Uploader mode builds expected path", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Uploader,
        id: "folder-42",
        acceptExtensions: ".docx,.xlsx",
      };
      const path = getFramePath(config);
      expect(path).toContain("/sdk/uploader");
      expect(path).toContain("targetId=folder-42");
      expect(path).toContain("acceptExtensions=.docx%2C.xlsx");
    });

    test("Forms mode uses default destination (my-forms)", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Forms,
        id: "room-1",
        destination: "my-forms",
      } as any;
      const path = getFramePath(config);
      expect(path).toContain("/sdk/forms/my-forms");
      expect(path).toContain("roomId=room-1");
    });

    test("Forms mode respects custom destination", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Forms,
        id: "room-1",
        destination: "completed-forms",
      } as any;
      const path = getFramePath(config);
      expect(path).toContain("/sdk/forms/completed-forms");
      expect(path).toContain("roomId=room-1");
    });

    test("Forms mode builds path for each section", () => {
      const sections = ["my-forms", "in-progress", "completed-forms", "library", "settings"] as const;
      for (const section of sections) {
        const config: TFrameConfig = {
          src: "https://example.com",
          frameId: "ds-frame",
          mode: SDKMode.Forms,
          destination: section,
        };
        const path = getFramePath(config);
        expect(path).toContain(`/sdk/forms/${section}`);
      }
    });

    test("Chat mode builds expected path with agentId and optional params", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Chat,
        agentId: 42,
        fileId: 99,
        threadId: "thread-abc",
      };
      const path = getFramePath(config);
      expect(path).toContain("/sdk/chat");
      expect(path).toContain("agentId=42");
      expect(path).toContain("fileId=99");
      expect(path).toContain("threadId=thread-abc");
    });

    test("Chat mode omits falsy optional params", () => {
      const config: TFrameConfig = {
        src: "https://example.com",
        frameId: "ds-frame",
        mode: SDKMode.Chat,
        agentId: 7,
      };
      const path = getFramePath(config);
      expect(path).toContain("agentId=7");
      expect(path).not.toContain("fileId");
      expect(path).not.toContain("threadId");
    });

    test("stylesUrl is a base param — included across modes", () => {
      const modes = [
        SDKMode.RoomSelector,
        SDKMode.FileSelector,
        SDKMode.PublicRoom,
        SDKMode.System,
        SDKMode.Editor,
        SDKMode.Viewer,
        SDKMode.Uploader,
        SDKMode.Forms,
        SDKMode.Chat,
        SDKMode.MediaViewer,
      ];
      for (const mode of modes) {
        const config: TFrameConfig = {
          src: "https://example.com",
          frameId: "ds-frame",
          mode,
          stylesUrl: "https://cdn.example.com/theme.css",
        };
        const path = getFramePath(config);
        expect(path).toContain("stylesUrl=https%3A%2F%2Fcdn.example.com%2Ftheme.css");
      }
    });

    test("handles all modes without throwing", () => {
      Object.values(SDKMode).forEach((mode) => {
        const conf: TFrameConfig = { src: "https://example.com", frameId: "ds-frame", mode };
        expect(() => getFramePath(conf)).not.toThrow();
      });
    });

    test("default branch returns rootPath for unknown mode", () => {
      const conf = { src: "https://example.com", frameId: "ds-frame", mode: "unknown-mode", rootPath: "/custom/" } as unknown as TFrameConfig;
      expect(getFramePath(conf)).toBe("/custom/");
    });

    test("default branch returns / when rootPath is empty", () => {
      const conf = { src: "https://example.com", frameId: "ds-frame", mode: "unknown-mode", rootPath: "" } as unknown as TFrameConfig;
      expect(getFramePath(conf)).toBe("/");
    });
  });
});

describe("getJwtExpiry", () => {
  const jwt = (payload: object) =>
    `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

  test("returns the exp claim in milliseconds", () => {
    expect(getJwtExpiry(jwt({ exp: 1_700_000_000 }))).toBe(1_700_000_000_000);
  });

  test("decodes a base64url payload without padding", () => {
    expect(getJwtExpiry(jwt({ exp: 1_700_000_000, sub: "u" }))).toBe(1_700_000_000_000);
  });

  test("returns undefined for an opaque token", () => {
    expect(getJwtExpiry("opaque-access-token")).toBeUndefined();
  });

  test("returns undefined for a JWT without exp or with a non-numeric exp", () => {
    expect(getJwtExpiry(jwt({ sub: "user" }))).toBeUndefined();
    expect(getJwtExpiry(jwt({ exp: "soon" }))).toBeUndefined();
  });

  test("returns undefined when the payload is not JSON", () => {
    expect(getJwtExpiry("a.not-json.c")).toBeUndefined();
  });
});
