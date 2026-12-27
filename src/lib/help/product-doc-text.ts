import walkthrough from "../../../docs/estimate-builder-walkthrough.md?raw";
import manufacturingHelper from "../../../docs/manufacturing-helper.md?raw";

/**
 * Build-time copy of the in-app help pages. Vite inlines the markdown into
 * the server and client bundles. Do not paste the wording into this file.
 */
export const BUNDLED_HELP_DOCS: Readonly<Record<string, string>> = {
  "estimate-builder-walkthrough.md": walkthrough,
  "manufacturing-helper.md": manufacturingHelper,
};
