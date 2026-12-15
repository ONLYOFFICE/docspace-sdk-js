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

/**
 * @module
 * @mergeModuleWith <project>
 */

import { CSP_CHECK_RETRY_DELAYS_MS, cspCheckErrorText, cspErrorText, CSPApiUrl, defaultConfig } from "../constants";
import { SDKError, SDKErrorCode } from "../errors";
import type { TFrameConfig, TPersonalSection } from "../types";
import { SDKMode } from "../enums";

/**
 * Reads the expiry of a JWT access token from its `exp` claim.
 *
 * Best effort: the token is not verified, only its payload segment is decoded. Used by the
 * proactive refresh in OAuth mode when {@link TFrameConfig.tokenExpiresAt} is not set.
 *
 * @param token - The access token as returned by {@link TFrameConfig.getToken}.
 * @returns The expiry as epoch milliseconds, or `undefined` when the token is not a JWT or carries no `exp`.
 *
 * @example
 * ```typescript
 * getJwtExpiry("eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjE3MDAwMDAwMDB9.sig");
 * // → 1700000000000
 * ```
 *
 * @internal
 */
export const getJwtExpiry = (token: string): number | undefined => {
  const segments = token.split(".");
  if (segments.length !== 3) return undefined;

  try {
    const base64 = segments[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof payload.exp === "number" ? payload.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Converts a record of primitive values into a URL query string.
 * Strips `null` and `undefined` entries before serialization.
 *
 * Used internally by {@link getFramePath} to build iframe `src` query parameters.
 *
 * @param data - Key-value pairs to serialize. `null`/`undefined` values are removed.
 * @returns A URL-encoded query string (without the leading `?`), or `""` if `data` is falsy.
 *
 * @example
 * ```typescript
 * customUrlSearchParams({ theme: "Dark", locale: null, page: 1 });
 * // → "theme=Dark&page=1"
 * ```
 *
 * @internal
 */
export const customUrlSearchParams = (
  data: Record<string, string | number | boolean | undefined | null>
) => {
  if (!data) return "";

  const cleaned = Object.fromEntries(
    Object.entries(data).filter(([, v]) => v !== undefined && v !== null)
  );

  return new URLSearchParams(cleaned as Record<string, string>).toString();
};

/**
 * Reads the `domains` array of the ONLYOFFICE Apps CSP allowlist once.
 *
 * @param targetSrc - The ONLYOFFICE Apps portal URL.
 * @returns The allowlisted domains as the portal lists them.
 *
 * @throws {@link SDKError} — {@link SDKErrorCode.CSPCheckFailed} with {@link cspCheckErrorText} and the reason.
 *
 * @internal
 */
const readCSPDomains = async (targetSrc: string): Promise<string[]> => {
  const checkFailed = (reason: string) =>
    new SDKError(SDKErrorCode.CSPCheckFailed, `${cspCheckErrorText} ${reason}`, true);

  let response: Response;

  try {
    response = await fetch(`${targetSrc}${CSPApiUrl}`);
  } catch (error) {
    throw checkFailed(`The request failed: ${error}`);
  }

  if (!response.ok) {
    throw checkFailed(`The portal answered with status ${response.status}.`);
  }

  let json;

  try {
    json = await response.json();
  } catch (error) {
    throw checkFailed(`The answer is not JSON: ${error}`);
  }

  const domains: unknown = json?.response?.domains;

  if (!Array.isArray(domains) || domains.some((domain) => typeof domain !== "string")) {
    throw checkFailed("The answer has no list of domains.");
  }

  return domains;
};

/**
 * Reads the CSP allowlist, repeating a failed read after each pause of {@link CSP_CHECK_RETRY_DELAYS_MS}.
 *
 * @param targetSrc - The ONLYOFFICE Apps portal URL.
 * @returns The allowlisted domains.
 *
 * @throws {@link SDKError} — {@link SDKErrorCode.CSPCheckFailed} of the last attempt.
 *
 * @internal
 */
const readCSPDomainsWithRetries = async (targetSrc: string): Promise<string[]> => {
  for (const delay of CSP_CHECK_RETRY_DELAYS_MS) {
    try {
      return await readCSPDomains(targetSrc);
    } catch {
      await new Promise((resolve) => {
        setTimeout(resolve, delay);
      });
    }
  }

  return readCSPDomains(targetSrc);
};

/**
 * Checks whether the current host domain is in the ONLYOFFICE Apps CSP allowlist.
 *
 * Fetches `{targetSrc}{@link CSPApiUrl}` and compares `window.location.host` (host name
 * and port, lower-cased) with the host of every entry of the `domains` array in the JSON
 * response; the scheme is ignored and an entry with a path never matches. If the host is
 * not listed, throws an error with {@link cspErrorText}.
 *
 * Skipped when `window.location.origin` equals the origin of `targetSrc`
 * (same-origin embedding).
 *
 * An allowlist that could not be read is requested again after each pause of
 * {@link CSP_CHECK_RETRY_DELAYS_MS}; a host missing from the allowlist is reported at once.
 *
 * Called by `SDKInstance.initFrame` when {@link TFrameConfig.checkCSP} is `true`.
 *
 * @param targetSrc - The ONLYOFFICE Apps portal URL (e.g. `"https://portal.example.com"`).
 * @returns Resolves on success; rejects with an {@link SDKError} on failure.
 *
 * @throws {@link SDKError} — {@link SDKErrorCode.CSPCheckFailed} with {@link cspCheckErrorText} and the reason
 *   if the last attempt fails: the request fails, the status is not 2xx, or the answer is not JSON with a
 *   `domains` array.
 * @throws {@link SDKError} — {@link SDKErrorCode.CSPViolation} with {@link cspErrorText} if the current host
 *   is not in the allowlist.
 *
 * @internal
 */
export const validateCSP = async (targetSrc: string) => {
  const { origin, host } = window.location;

  if (origin === new URL(targetSrc).origin) return;

  const domains = await readCSPDomainsWithRetries(targetSrc);

  const currentSrcHost = host || new URL(origin).host;

  const normalizedDomains = domains.map((domain: string) => {
    try {
      const url = new URL(domain.toLowerCase());
      return url.host + (url.pathname !== "/" ? url.pathname : "");
    } catch {
      return domain;
    }
  });

  if (!normalizedDomains.includes(currentSrcHost.toLowerCase())) {
    throw new SDKError(SDKErrorCode.CSPViolation, cspErrorText);
  }
};

/**
 * Returns an HTML string for the CSP error page displayed inside the iframe
 * via `srcdoc` when {@link validateCSP} fails.
 *
 * The page shows the ONLYOFFICE Apps logo, an error illustration and a message:
 * for {@link SDKErrorCode.CSPViolation}, {@link cspErrorText} with a link to the Developer Tools
 * section where the domain can be added; for {@link SDKErrorCode.CSPCheckFailed},
 * {@link cspCheckErrorText} with a suggestion to try again later.
 *
 * @param src - The ONLYOFFICE Apps portal URL used to resolve static image assets and the Developer Tools link.
 * @param code - Why the validation failed. Default: {@link SDKErrorCode.CSPViolation}.
 * @returns A complete `<body>` HTML string ready for iframe `srcdoc`.
 *
 * @internal
 */
export const getCSPErrorBody = (src: string, code: SDKErrorCode = SDKErrorCode.CSPViolation) => {
  const safeSrc = src
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  const message =
    code === SDKErrorCode.CSPCheckFailed
      ? `${cspCheckErrorText} Reload the page or try again later.`
      : [
          `${cspErrorText} Please add it via `,
          `<a href="${safeSrc}/developer-tools/javascript-sdk" `,
          `style="color:#4781d1;text-align:center;font-family:Open Sans;`,
          `font-size:14px;font-style:normal;font-weight:700;line-height:16px;`,
          `text-decoration-line:underline" target="_blank">`,
          `the Developer Tools section</a>.`,
        ].join("");

  return [
    `<body style="background:#f3f4f4">`,
    `<link href="https://fonts.googleapis.com/css?family=Open+Sans:400,600,300" rel="stylesheet">`,
    `<div style="display:flex;flex-direction:column;gap:80px;align-items:center;`,
    `justify-content:flex-start;margin-top:60px;padding:0 30px">`,
    `<div style="flex-shrink:0;position:relative">`,
    `<img src="${safeSrc}/static/images/logo/lightsmall.svg">`,
    `</div>`,
    `<div style="display:flex;flex-direction:column;gap:16px;align-items:center;`,
    `justify-content:flex-start;flex-shrink:0;position:relative">`,
    `<div style="flex-shrink:0;width:120px;height:100px;position:relative">`,
    `<img src="${safeSrc}/static/images/frame-error.svg">`,
    `</div>`,
    `<span style="color:#a3a9ae;text-align:center;font-family:Open Sans;`,
    `font-size:14px;font-style:normal;font-weight:700;line-height:16px">`,
    message,
    `</span>`,
    `</div></div></body>`,
  ].join("");
};

/**
 * Returns a CSS string for the spinning loader animation injected into the
 * iframe container while ONLYOFFICE Apps is loading.
 *
 * Features:
 * - Dark/light mode via `prefers-color-scheme`.
 * - Reduced motion support via `prefers-reduced-motion` (slows animation to 1.5 s).
 *
 * The loader is created by `SDKInstance.initFrame` when {@link TFrameConfig.noLoader} is `false`
 * and removed by `SDKInstance.setIsLoaded`.
 *
 * @param className - The CSS class name applied to the loader `<div>`. Used to scope the styles.
 * @returns A `<style>`-ready CSS string (without `<style>` tags).
 *
 * @internal
 */
export const getLoaderStyle = (className: string) => {
  return `@keyframes rotate { 0%{ transform: rotate(-45deg); will-change: transform; } 15%{ transform: rotate(45deg); } 30%{ transform: rotate(135deg); } 45%{ transform: rotate(225deg); } 60%, 100%{ transform: rotate(315deg); } } .${className} { width: 74px; height: 74px; border: 4px solid rgba(51,51,51, 0.1); border-top-color: #333333; border-radius: 50%; transform: rotate(-45deg); position: relative; box-sizing: border-box; animation: 1s linear infinite rotate; will-change: transform; } @media (prefers-color-scheme: dark) { .${className} { border-color: rgba(204, 204, 204, 0.1); border-top-color: #CCCCCC; } } @media (prefers-reduced-motion: reduce) { .${className} { animation-duration: 1.5s; } }`;
};

/**
 * Parses the current `<script>` element's URL query parameters into a {@link TFrameConfig} object.
 *
 * Designed for the **script-tag embedding** pattern where the SDK is loaded via a
 * `<script src="...sdk.js?src=https://portal.example.com&mode=manager&...">` tag.
 * The function reads `document.currentScript.src`, decodes it, and merges the
 * query parameters on top of {@link defaultConfig}.
 *
 * Boolean strings `"true"` / `"false"` are converted to actual booleans.
 * Parameters whose keys match {@link TFrameConfig.filter | filter} fields
 * (e.g. `sortBy`, `sortOrder`, `count`) are placed inside `config.filter`.
 *
 * @returns A complete {@link TFrameConfig} with parsed overrides.
 *
 * @example
 * ```html
 * <div id="ds-frame"></div>
 * <script src="https://cdn.example.com/sdk.js?src=https://portal.example.com&mode=manager&showMenu=true"></script>
 * ```
 *
 * ```typescript
 * const config = getConfigFromParams();
 * // config.src  → "https://portal.example.com"
 * // config.mode → "manager"
 * // config.showMenu → true
 * ```
 */
export const getConfigFromParams = (): TFrameConfig => {
  const configTemplate: TFrameConfig = {
    ...defaultConfig,
    filter: { ...defaultConfig.filter },
  };

  const scriptElement = document.currentScript as HTMLScriptElement | null;
  if (!scriptElement?.src) return configTemplate;

  const searchParams = new URL(scriptElement.src).searchParams;

  type TFilterParams = Record<string, string | number | boolean>;
  const filterKeys = defaultConfig.filter ?? {};

  searchParams.forEach((value, key) => {
    const parsedValue =
      value === "true" ? true : value === "false" ? false : value;
    if (Object.prototype.hasOwnProperty.call(filterKeys, key)) {
      (configTemplate.filter as TFilterParams)[key] = parsedValue;
    } else {
      (configTemplate as unknown as TFilterParams)[key] = parsedValue;
    }
  });

  configTemplate.mode = (searchParams.get("mode") || "manager") as TFrameConfig["mode"];
  configTemplate.src = searchParams.get("src") || "";

  return configTemplate;
};

/**
 * Builds the iframe URL path (without the origin) for the given {@link TFrameConfig}.
 *
 * The returned path is appended to {@link TFrameConfig.src} to form the full iframe `src`.
 * Each {@link SDKMode} produces a different base path and query string:
 *
 * | Mode | Base path | Key parameters |
 * |------|-----------|----------------|
 * | {@link SDKMode.Manager} | `{rootPath}` | `filter.*`, `requestToken` |
 * | {@link SDKMode.RoomSelector} | `/sdk/room-selector` | `theme`, `locale`, selector options |
 * | {@link SDKMode.FileSelector} | `/sdk/file-selector` | `selectorType`, `filterParam`, selector options |
 * | {@link SDKMode.PublicRoom} | `/sdk/public-room` | `requestToken`, `showFilter`, `showHeader` |
 * | {@link SDKMode.System} | `/old-sdk/system` | `theme`, `locale` |
 * | {@link SDKMode.Editor} | `/doceditor` | `fileId`, `editorType`, `share` |
 * | {@link SDKMode.Viewer} | `/doceditor` | `fileId`, `editorType`, `action=view` |
 * | {@link SDKMode.Uploader} | `/sdk/uploader` | `targetId`, `acceptExtensions`, size limits |
 * | {@link SDKMode.Forms} | `/sdk/forms/my-forms` | `roomId`, `libraryId`, `showMenu`, `providerName` |
 * | {@link SDKMode.Personal} | `/sdk/personal-files` | `folder` (from `id` or `personalDestination`), `disableActionButton`, `providerName` |
 * | {@link SDKMode.Chat} | `/sdk/chat` | `agentId`, `entityId`, `fileId`, `threadId`, `providerName` |
 * | {@link SDKMode.MediaViewer} | `/sdk/media-viewer` | `folder` (from `id`), `key` (from `requestToken`), `fileId` |
 * | _(unknown)_ | `{rootPath}` or `"/"` | — |
 *
 * @param config - The frame configuration. At minimum, {@link TFrameConfig.mode} must be set.
 * @returns A URL path string (e.g. `"/sdk/room-selector?theme=Dark&locale=en-US"`).
 *
 * @example
 * ```typescript
 * const path = getFramePath({ ...defaultConfig, mode: SDKMode.System, theme: Theme.Dark });
 * // → "/old-sdk/system?theme=Dark"
 * ```
 *
 * @internal
 */
/**
 * Builds the iframe URL path for {@link SDKMode.Personal} mode.
 * Extracted from {@link getFramePath} to keep that function below the complexity budget.
 *
 * @param config - The frame configuration.
 * @param baseFrameOptions - Theme/locale/stylesUrl options shared across modes.
 * @returns A URL path string (e.g. `"/sdk/personal-files?folder=@my"`).
 *
 * @internal
 */
/**
 * Builds the iframe URL path for {@link SDKMode.Chat} mode.
 * Extracted from {@link getFramePath} to keep that function below the complexity budget.
 *
 * @param config - The frame configuration.
 * @param baseFrameOptions - Theme/locale/stylesUrl options shared across modes.
 * @returns A URL path string (e.g. `"/sdk/chat?agentId=123"`).
 *
 * @internal
 */
const getChatPath = (
  config: TFrameConfig,
  baseFrameOptions: Record<string, string | number | boolean | undefined | null>,
): string => {
  const qs = customUrlSearchParams({
    ...baseFrameOptions,
    agentId: config.agentId,
    entityId: config.entityId ?? undefined,
    fileId: config.fileId ?? undefined,
    threadId: config.threadId || undefined,
    headerOffset: config.headerOffset,
    headerHeight: config.headerHeight,
    providerName: config.providerName || undefined,
    inviteKey: config.inviteKey || undefined,
    emplType: config.emplType || undefined,
    uid: config.uid || undefined,
  });

  return qs ? `/sdk/chat?${qs}` : "/sdk/chat";
};

/**
 * Builds the iframe URL path for {@link SDKMode.Manager} mode.
 * Extracted from {@link getFramePath} to keep that function below the complexity budget.
 *
 * @param config - The frame configuration.
 * @param oauth - `"oauth"` when the frame runs in OAuth mode, `undefined` otherwise.
 * @returns A URL path string (e.g. `"/rooms/shared/42/filter?count=100"`).
 *
 * @internal
 */
const getManagerPath = (config: TFrameConfig, oauth: "oauth" | undefined): string => {
  const filter = { ...config.filter };
  if (config.id) filter.folder = config.id as string;

  const params: Record<string, string | number | boolean | undefined | null> = config.requestToken
    ? { key: config.requestToken, ...filter }
    : { ...filter };

  if (!params.withSubfolders) {
    delete params.withSubfolders;
  }

  if (oauth) params.auth = oauth;
  if (config.theme) params.theme = config.theme;

  const urlParams = customUrlSearchParams(params);

  if (config.requestToken) return `${config.rootPath}?${urlParams}`;

  const root = config.rootPath?.endsWith("/") ? config.rootPath : `${config.rootPath ?? ""}/`;
  const folder = config.id ? `${encodeURIComponent(String(config.id))}/` : "";

  return `${root}${folder}filter?${urlParams}`;
};

/** Folder aliases the portal's personal files list resolves for each {@link TPersonalSection}. */
const PERSONAL_SECTION_FOLDERS: Record<Exclude<TPersonalSection, "settings">, string> = {
  "my-documents": "@my",
  favorites: "@favorites",
  recent: "@recent",
  "shared-with-me": "@share",
  trash: "@trash",
};

const getPersonalPath = (
  config: TFrameConfig,
  baseFrameOptions: Record<string, string | number | boolean | undefined | null>,
): string => {
  const section = config.personalDestination ?? "my-documents";

  const common = {
    ...baseFrameOptions,
    headerOffset: config.headerOffset,
    headerHeight: config.headerHeight,
    disableActionButton: config.disableActionButton,
    providerName: config.providerName || undefined,
    inviteKey: config.inviteKey || undefined,
    emplType: config.emplType || undefined,
    uid: config.uid || undefined,
  };

  if (section === "settings") {
    const qs = customUrlSearchParams(common);
    return qs ? `/sdk/personal-files/settings?${qs}` : "/sdk/personal-files/settings";
  }

  // The list page is addressed by folder directly: the /sdk/personal-files/{section} route only
  // redirects to it and drops theme, locale and the sign-in parameters on the way.
  const qs = customUrlSearchParams({
    ...common,
    folder: config.id || PERSONAL_SECTION_FOLDERS[section],
    sortBy: config.filter?.sortBy,
    sortOrder: config.filter?.sortOrder,
    search: config.filter?.search,
    pageCount: config.filter?.count,
    page: config.filter?.page,
  });

  return `/sdk/personal-files?${qs}`;
};

export const getFramePath = (config: TFrameConfig) => {
  const oauth = config.getToken || config.accessToken ? "oauth" : undefined;

  const baseFrameOptions = {
    theme: config.theme,
    locale: config.locale,
    stylesUrl: config.stylesUrl,
    auth: oauth,
  };

  const baseSelectorOptions = {
    acceptLabel: config.acceptButtonLabel,
    cancel: config.showSelectorCancel,
    cancelLabel: config.cancelButtonLabel,
    header: config.showSelectorHeader,
    roomType: config.roomType,
    search: config.withSearch,
  };

  const baseEditorOptions = {
    isSDK: true,
    fileId:
      !config.id || config.id === "undefined" || config.id === "null"
        ? -1
        : config.id,
    editorType: config.editorType,
    share: config.requestToken ? config.requestToken : undefined,
    is_file: config.requestToken ? true : undefined,
    editorGoBack:
      config.events?.onEditorCloseCallback &&
      typeof config.events.onEditorCloseCallback === "function"
        ? "event"
        : config.editorGoBack
        ? config.editorGoBack
        : undefined,
  };

  const buildPath = (
    base: string,
    params: Record<string, string | number | boolean | undefined | null>
  ): string => {
    const qs = customUrlSearchParams(params);
    return qs ? `${base}?${qs}` : base;
  };

  switch (config.mode) {
    case SDKMode.Manager:
      return getManagerPath(config, oauth);

    case SDKMode.RoomSelector:
      return buildPath("/sdk/room-selector", {
        ...baseFrameOptions,
        ...baseSelectorOptions,
      });

    case SDKMode.FileSelector:
      return buildPath("/sdk/file-selector", {
        ...baseFrameOptions,
        ...baseSelectorOptions,
        breadCrumbs: config.withBreadCrumbs,
        filter: config.filterParam,
        id: config.id,
        selectorType: config.selectorType,
        subtitle: config.withSubtitle,
      });

    case SDKMode.PublicRoom:
      return buildPath("/sdk/public-room", {
        ...baseFrameOptions,
        folder: config.id,
        key: config.requestToken,
        showFilter: config.showFilter,
        showHeader: config.showHeader,
        showTitle: config.showTitle,
      });

    case SDKMode.System:
      return buildPath("/old-sdk/system", baseFrameOptions);

    case SDKMode.Editor:
    case SDKMode.Viewer:
      return buildPath("/doceditor", {
        ...baseFrameOptions,
        ...baseEditorOptions,
        ...(config.mode === SDKMode.Viewer && { action: "view" }),
      });

    case SDKMode.Uploader:
      return buildPath("/sdk/uploader", {
        ...baseFrameOptions,
        targetId: config.id,
        acceptExtensions: config.acceptExtensions,
        linkMainText: config.linkMainText,
        secondaryText: config.secondaryText,
        extensionsText: config.extensionsText,
        isFolderUpload: config.isFolderUpload,
        isMultipleUpload: config.isMultipleUpload,
        maxPerUploadSize: config.maxPerUploadSize,
        maxTotalUploadSize: config.maxTotalUploadSize,
      });

    case SDKMode.Forms:
      return buildPath(`/sdk/forms/${config.destination}`, {
        ...baseFrameOptions,
        roomId: config.id,
        libraryId: config.libraryId,
        showMenu: config.showMenu,
        headerOffset: config.headerOffset,
        headerHeight: config.headerHeight,
        providerName: config.providerName,
        inviteKey: config.inviteKey,
        emplType: config.emplType,
        uid: config.uid,
      });

    case SDKMode.Personal:
      return getPersonalPath(config, baseFrameOptions);

    case SDKMode.Chat:
      return getChatPath(config, baseFrameOptions);

    case SDKMode.MediaViewer:
      return buildPath("/sdk/media-viewer", {
        ...baseFrameOptions,
        folder: config.id,
        key: config.requestToken,
        fileId: config.fileId,
      });

    default:
      return config.rootPath || "/";
  }
};
