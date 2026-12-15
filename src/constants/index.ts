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

import type { TFrameConfig } from "../types";
import {
  EditorType,
  ManagerViewMode,
  SDKMode,
  Theme,
  FilterSortOrder,
  FilterSortBy,
  SelectorFilterType,
  HeaderBannerDisplaying,
} from "../enums";

/**
 * The ONLYOFFICE Apps CSP validation endpoint. Used internally to check
 * whether the current host domain is allowed in the target ONLYOFFICE Apps instance.
 *
 * @see {@link TFrameConfig.checkCSP} — enables/disables CSP validation on frame init.
 */
export const CSPApiUrl = "/api/2.0/security/csp" as const;

/**
 * The prefix for iframe `name` attribute. The full name is `{FRAME_NAME}__#{frameId}`.
 * Used internally by the postMessage protocol to route messages to the correct frame.
 *
 * @see {@link TFrameConfig.frameId} — the unique identifier appended to this prefix.
 */
export const FRAME_NAME = "frameDocSpace" as const;

/**
 * The default configuration applied to every frame before user overrides.
 * Merge order in {@link SDKInstance.initFrame}: `defaultConfig` → instance config → user config.
 *
 * Override only the fields you need — unset fields fall back to these defaults.
 *
 * @example
 * ```typescript
 * // Minimal config — everything else comes from defaultConfig
 * sdk.init({
 *   frameId: "ds-frame",
 *   src: "https://portal.example.com",
 *   mode: "manager",
 * });
 * ```
 */
export const defaultConfig: TFrameConfig = {
  src: "",
  rootPath: "/rooms/shared/",
  requestToken: null,
  width: "100%",
  height: "100%",
  name: FRAME_NAME,
  type: EditorType.Desktop,
  frameId: "ds-frame",
  mode: SDKMode.Manager,
  id: null,
  locale: null,
  theme: Theme.System,
  editorType: EditorType.Desktop,
  editorGoBack: true,
  selectorType: SelectorFilterType.All,
  showSelectorCancel: false,
  showSelectorHeader: false,
  showHeader: false,
  showHeaderBanner: HeaderBannerDisplaying.None,
  showTitle: true,
  showMenu: false,
  headerOffset: 0,
  showFilter: false,
  showSignOut: true,
  destroyText: "",
  viewAs: ManagerViewMode.Row,
  viewTableColumns: "Index,Name,Size,Type,Tags",
  checkCSP: true,
  disableActionButton: false,
  showSettings: false,
  waiting: false,
  noLoader: true,
  withSearch: true,
  withBreadCrumbs: true,
  withSubtitle: true,
  filterParam: "ALL",
  buttonColor: "#5299E0",
  infoPanelVisible: true,
  destination: "my-forms",
  personalDestination: "my-documents",
  downloadToEvent: false,
  filter: {
    count: "100",
    page: "1",
    sortOrder: FilterSortOrder.Descending,
    sortBy: FilterSortBy.ModifiedDate,
    search: "",
    withSubfolders: false,
    groupId: undefined,
  },
  editorCustomization: {},
  events: {
    onSelectCallback: null,
    onCloseCallback: null,
    onAppReady: null,
    onAppError: null,
    onAuthError: null,
    onEditorCloseCallback: null,
    onAuthSuccess: null,
    onSignOut: null,
    onDownload: null,
    onNoAccess: null,
    onNotFound: null,
    onContentReady: null,
    onEditorOpen: null,
    onFileManagerClick: null,
    onUploadSuccess: null,
    onUploadError: null,
    onUploadProgress: null,
    onCustomAction: null,
    onNavigate: null,
    onFilterSearch: null,
    onGetExternalData: null,
    onSetExternalData: null,
  },
} as const;

/**
 * Error message shown when the host domain is not in the ONLYOFFICE Apps CSP allowlist.
 * Displayed inside the iframe via `srcdoc` when {@link TFrameConfig.checkCSP} is `true` and validation fails.
 */
export const cspErrorText =
  "The current domain is not set in the Content Security Policy (CSP) settings." as const;

/**
 * Error message shown when the ONLYOFFICE Apps CSP allowlist could not be read ({@link SDKErrorCode.CSPCheckFailed}).
 * Displayed inside the iframe via `srcdoc` and passed to {@link TFrameEvents.onAppError} followed by the reason.
 */
export const cspCheckErrorText =
  "The Content Security Policy (CSP) settings of ONLYOFFICE Apps could not be checked." as const;

/**
 * Pauses in milliseconds before each repeat of a CSP check that could not read the allowlist
 * ({@link SDKErrorCode.CSPCheckFailed}): one repeat per entry, so the check is made at most four times.
 * A host missing from the allowlist is never retried.
 *
 * @internal
 */
export const CSP_CHECK_RETRY_DELAYS_MS = [1000, 2000, 4000] as const;

/**
 * Error message passed to {@link TFrameEvents.onAppError} when a method is called
 * before the postMessage channel is established (i.e. before the first valid message from the iframe).
 */
export const connectErrorText = "Message bus is not connected with frame" as const;

/**
 * Reply the ONLYOFFICE Apps portal sends as `methodReturnData` when the current mode has no handler
 * for the called method. `SDKInstance.#handleMethodResponse` rejects it with {@link SDKErrorCode.ModeMismatch}.
 * @internal
 */
export const wrongMethodText = "Wrong method for this mode" as const;

/**
 * How long before an OAuth access token expires the SDK asks {@link TFrameConfig.getToken} for a
 * fresh one and pushes it into the frame (proactive refresh), in milliseconds.
 * @internal
 */
/**
 * Longest delay `setTimeout` accepts (2^31 - 1 ms); longer waits are split into slices.
 * @internal
 */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

export const TOKEN_REFRESH_LEAD_MS = 60_000 as const;
