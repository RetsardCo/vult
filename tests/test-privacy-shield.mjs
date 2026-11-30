import assert from "node:assert/strict";
import {
  MASKED_ENTRY_TITLE,
  MASKED_CATEGORY_NAME,
  MASKED_VALUE,
  MASKED_FIELD_VALUE,
  maskEntryTitle,
  maskEntrySubtitle,
  maskCategoryName,
  maskSearchHeading,
  maskCopyToast,
  filterRecentEntries,
  createPrivacyShieldController
} from "../src/js/utils/privacy-shield.js";

console.log("Running Privacy Shield Unit Tests...");

// 1. Pure masking helpers
assert.equal(maskEntryTitle("GitHub Corp", true), MASKED_ENTRY_TITLE);
assert.equal(maskEntryTitle("GitHub Corp", false), "GitHub Corp");
assert.equal(maskCategoryName("Work Accounts", true), MASKED_CATEGORY_NAME);
assert.equal(maskCategoryName("Work Accounts", false), "Work Accounts");
assert.equal(maskEntrySubtitle("alice@company.com", "Logins", true), "Logins");
assert.equal(maskEntrySubtitle("alice@company.com", "Logins", false), "alice@company.com");
assert.equal(maskSearchHeading("secret-query", true), "Search Results");
assert.equal(maskSearchHeading("secret-query", false), "Search Results (secret-query)");
assert.equal(maskCopyToast("GitHub Corp", true), "Secret copied to clipboard");
assert.equal(maskCopyToast("GitHub Corp", false), "Copied secret for GitHub Corp");
assert.equal(MASKED_VALUE, "••••••••");
assert.equal(MASKED_FIELD_VALUE, "••••••••••••••••");

// 2. filterRecentEntries excludes hide_from_recent entries without mutating array
const sample = [
  { id: "1", title: "Visible", hide_from_recent: false },
  { id: "2", title: "Hidden", hide_from_recent: true },
  { id: "3", title: "Legacy" }
];
const recent = filterRecentEntries(sample);
assert.deepEqual(recent.map((e) => e.id), ["1", "3"]);
assert.equal(sample.length, 3);

// 3. Controller defaults & focus-loss auto-enable behavior
function createMockTarget() {
  const map = new Map();
  return {
    addEventListener(type, fn) {
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      map.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of map.get(type) || []) fn();
    }
  };
}

const mockWin = createMockTarget();
const mockDoc = createMockTarget();
mockDoc.hidden = false;
let fakeNow = 1000;

const shield = createPrivacyShieldController({
  windowObj: mockWin,
  documentObj: mockDoc,
  nowFn: () => fakeNow,
  blurDebounceMs: 100
});

const history = [];
shield.subscribe((val) => history.push(val));

// Starts disabled while locked
assert.equal(shield.isEnabled(), false);

// Unlock with default settings -> stays OFF; blur while autoEnableOnBlur=false does NOT shield
shield.onUnlocked({ privacy_auto_enable_on_blur: false, privacy_start_enabled: false });
assert.equal(shield.isEnabled(), false);
fakeNow += 500;
mockWin.dispatch("blur");
assert.equal(shield.isEnabled(), false);

// Enable auto-on-blur -> blur immediately activates Privacy Shield
shield.syncSettings({ privacy_auto_enable_on_blur: true, privacy_start_enabled: false });
fakeNow += 500;
mockWin.dispatch("blur");
assert.equal(shield.isEnabled(), true);

// Focus regain must NOT auto-disable shield!
mockDoc.hidden = false;
mockWin.dispatch("focus");
assert.equal(shield.isEnabled(), true, "Shield must stay active after focus regain until user disables it");

// Rapid duplicate blur/visibility events within debounce window do not flicker
shield.setEnabled(false);
fakeNow += 200;
mockWin.dispatch("blur");
assert.equal(shield.isEnabled(), true);
fakeNow += 20; // < 100ms
mockDoc.hidden = true;
mockDoc.dispatch("visibilitychange");
assert.equal(shield.isEnabled(), true);

// Locking resets active shield, then unlocking with startEnabled=true starts shielded
shield.onLocked();
assert.equal(shield.isEnabled(), false);
// Blur while locked must not enable shield prematurely
fakeNow += 500;
mockWin.dispatch("blur");
assert.equal(shield.isEnabled(), false);

shield.onUnlocked({ privacy_auto_enable_on_blur: true, privacy_start_enabled: true });
assert.equal(shield.isEnabled(), true);

shield.destroy();
console.log("ALL PRIVACY SHIELD UNIT TESTS PASSED!");
