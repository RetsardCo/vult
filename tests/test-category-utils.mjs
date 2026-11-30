import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CATEGORY_ICONS,
  DEFAULT_CATEGORY_ICON,
  isValidCategoryIcon,
  resolveCategoryIconId,
  getCategoryIconMeta
} from "../src/js/utils/category-icons.js";

import {
  VIEW_MODES,
  ENTRY_TYPE_ORDER,
  createCategoryNavState,
  pushNavTransition,
  popNavState,
  reconcileNavAfterCategoryDelete,
  reconcileNavAfterCategoryUpdate,
  findCategoryById,
  filterCategoriesByQuery,
  filterEntriesByQuery,
  filterAllViewEntries,
  getEntrySubtitle,
  getEntryPrimarySecret,
  mergePreservedEntryFields,
  extractUnknownTopLevelEntryFields
} from "../src/js/utils/category-utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

console.log("Running Custom Category JS Unit & Regression Tests...");

// 1. Controlled Icon Registry Tests
assert.equal(CATEGORY_ICONS.length, 20);
assert.equal(DEFAULT_CATEGORY_ICON, "folder");
for (const icon of CATEGORY_ICONS) {
  assert.equal(isValidCategoryIcon(icon.id), true);
  assert.equal(resolveCategoryIconId(icon.id), icon.id);
  assert.equal(getCategoryIconMeta(icon.id).id, icon.id);
  assert.ok(Array.isArray(icon.shapes) && icon.shapes.length > 0);
}
for (const bad of [
  "",
  null,
  undefined,
  "unknown",
  "<svg><script>alert(1)</script></svg>",
  "https://evil.test/icon.svg",
  "__proto__",
  "constructor",
  "toString"
]) {
  assert.equal(isValidCategoryIcon(bad), false);
  assert.equal(resolveCategoryIconId(bad), DEFAULT_CATEGORY_ICON);
}
console.log("✓ Icon allowlist & safe fallback passed");

// 2. Entry Type Invariant: Exact 10 V1 Entry Types
assert.deepEqual([...ENTRY_TYPE_ORDER], [
  "login",
  "api_key",
  "seed_phrase",
  "recovery_code",
  "product_key",
  "secure_note",
  "ssh_key",
  "wifi_password",
  "payment_card",
  "custom"
]);
console.log("✓ Exact 10 V1 entry types verified");

// 3. Navigation State Machine Tests
let nav = createCategoryNavState("login");
assert.equal(nav.viewMode, VIEW_MODES.OVERVIEW);
assert.equal(nav.entryType, "login");

// Back from Overview exits to Dashboard
assert.equal(popNavState(nav).exitToDashboard, true);

// Overview -> Category -> Manage -> Back -> Back -> Dashboard
nav = pushNavTransition(nav, {
  viewMode: VIEW_MODES.CATEGORY,
  categoryId: "cat-1",
  categoryName: "Work",
  categoryIcon: "briefcase"
});
assert.equal(nav.viewMode, VIEW_MODES.CATEGORY);
assert.equal(nav.categoryName, "Work");

// Rename category while viewing it updates state in place without losing view
nav = reconcileNavAfterCategoryUpdate(nav, {
  id: "cat-1",
  name: "Engineering",
  icon: "code"
});
assert.equal(nav.viewMode, VIEW_MODES.CATEGORY);
assert.equal(nav.categoryName, "Engineering");
assert.equal(nav.categoryIcon, "code");

// Push Manage on top of Category
nav = pushNavTransition(nav, { viewMode: VIEW_MODES.MANAGE });
assert.equal(nav.viewMode, VIEW_MODES.MANAGE);

// Back returns to Category with updated name
let popped = popNavState(nav);
assert.equal(popped.exitToDashboard, false);
assert.equal(popped.state.viewMode, VIEW_MODES.CATEGORY);
assert.equal(popped.state.categoryName, "Engineering");

// Delete category while viewing it transitions cleanly back to Overview
const afterDelete = reconcileNavAfterCategoryDelete(popped.state, "cat-1");
assert.equal(afterDelete.viewMode, VIEW_MODES.OVERVIEW);
assert.equal(afterDelete.categoryId, null);
assert.equal(afterDelete.history.length, 0);

// Deleting a category resets All Entries filter if filtered on deleted category
let allNav = pushNavTransition(createCategoryNavState("login"), {
  viewMode: VIEW_MODES.ALL,
  allFilterCategoryId: "cat-2"
});
allNav = reconcileNavAfterCategoryDelete(allNav, "cat-2");
assert.equal(allNav.viewMode, VIEW_MODES.ALL);
assert.equal(allNav.allFilterCategoryId, "all");
console.log("✓ Navigation state transitions & edge cases passed");

// 4. Filtering & Lookup Helpers
const sampleCats = [
  { id: "c1", name: "Work", icon: "briefcase", entry_count: 2 },
  { id: "c2", name: "School", icon: "book", entry_count: 1 }
];
assert.equal(findCategoryById(sampleCats, "c1").name, "Work");
assert.equal(findCategoryById(sampleCats, "missing"), null);
assert.equal(filterCategoriesByQuery(sampleCats, "sch").length, 1);
assert.equal(filterCategoriesByQuery(sampleCats, "").length, 2);

const sampleEntries = [
  { id: "e1", category: "login", title: "GitHub", custom_category_id: "c1", tags: ["dev"], notes: "", fields: { username: "alice", password: "p1" } },
  { id: "e2", category: "login", title: "Canvas", custom_category_id: "c2", tags: ["uni"], notes: "", fields: { username: "student", password: "p2" } },
  { id: "e3", category: "login", title: "Old Forum", custom_category_id: null, tags: [], notes: "legacy", fields: { username: "bob", password: "p3" } },
  { id: "e4", category: "login", title: "Dangling", custom_category_id: "ghost", tags: [], notes: "", fields: {} }
];
const validIds = new Set(["c1", "c2"]);
assert.equal(filterAllViewEntries(sampleEntries, "all", validIds).length, 4);
assert.equal(filterAllViewEntries(sampleEntries, "c1", validIds).length, 1);
assert.equal(filterAllViewEntries(sampleEntries, "uncategorized", validIds).length, 2);
assert.equal(filterEntriesByQuery(sampleEntries, "legacy").length, 1);
assert.equal(filterEntriesByQuery(sampleEntries, "alice").length, 1);
console.log("✓ Category & entry filtering helpers passed");

// 5. Subtitle & Primary Secret Extraction across entry types
assert.equal(getEntrySubtitle({ category: "login", fields: { username: "u1" } }), "u1");
assert.equal(getEntrySubtitle({ category: "api_key", fields: { service: "Stripe" } }), "Stripe");
assert.equal(getEntrySubtitle({ category: "seed_phrase", fields: { words: ["a", "b", "c"] } }), "3 words mnemonic");
assert.equal(
  getEntrySubtitle({ category: "recovery_code", fields: { codes: [{ code: "1", used: false }, { code: "2", used: true }] } }),
  "1/2 remaining"
);
assert.equal(getEntrySubtitle({ category: "wifi_password", fields: { ssid: "Home5G" } }), "Home5G");
assert.equal(getEntryPrimarySecret({ category: "login", fields: { password: 'p"w<d>' } }), 'p"w<d>');
assert.equal(getEntryPrimarySecret({ category: "api_key", fields: { key_value: "sk_live_123" } }), "sk_live_123");
console.log("✓ Entry subtitle & primary secret helpers passed");

// 6. Unknown JSON Subfield & Top-Level Field Preservation
const existingFields = {
  username: "old_user",
  password: 'keep"quote<secret>&1',
  unknown_vendor_flag: true,
  nested_unknown: { version: 2, list: ["a", "b"] }
};
const merged = mergePreservedEntryFields(existingFields, {
  username: "new_user",
  password: existingFields.password,
  email: null
});
assert.equal(merged.username, "new_user");
assert.equal(merged.password, 'keep"quote<secret>&1');
assert.equal(merged.unknown_vendor_flag, true);
assert.deepEqual(merged.nested_unknown, { version: 2, list: ["a", "b"] });

const topExtra = extractUnknownTopLevelEntryFields({
  id: "e1",
  category: "login",
  title: "Test",
  fields: {},
  custom_category_id: "c1",
  future_extension: { tag: "v1.2" }
});
assert.deepEqual(topExtra, { future_extension: { tag: "v1.2" } });
console.log("✓ Unknown subfield & top-level field preservation passed");

// 7. Static Regression Guards for Fixed V1 Bugs (Sections 8.1 & 8.2)
const entryFormSource = fs.readFileSync(
  path.join(repoRoot, "src/js/screens/entry-form.js"),
  "utf8"
);
assert.ok(
  /import\s*\{[^}]*\bcleanCodeLine\b[^}]*\}\s*from\s*["']\.\.\/utils\/code-detector\.js["']/.test(entryFormSource),
  "entry-form.js must import cleanCodeLine to prevent recovery_code edit crash"
);
assert.equal(
  /value="\$\{/.test(entryFormSource),
  false,
  "entry-form.js must never interpolate values into HTML value attributes"
);
assert.equal(
  />\$\{ef\./.test(entryFormSource),
  false,
  "entry-form.js must never interpolate ef.* directly into HTML/textarea markup"
);
console.log("✓ Bug 8.1 & 8.2 static regression guards passed");

console.log("\nALL CUSTOM CATEGORY JS UNIT TESTS PASSED!");
