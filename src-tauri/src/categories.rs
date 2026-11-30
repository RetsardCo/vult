use crate::models::{zeroize_json_value, CustomCategory, VaultData};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::{HashMap, HashSet};

/// The ten authoritative Vult V1 entry types.
/// Custom categories organize entries strictly within one of these ten types.
pub const VALID_ENTRY_TYPES: [&str; 10] = [
    "login",
    "api_key",
    "seed_phrase",
    "recovery_code",
    "product_key",
    "secure_note",
    "ssh_key",
    "wifi_password",
    "payment_card",
    "custom",
];

pub const DEFAULT_CATEGORY_ICON: &str = "folder";

/// Controlled allowlist of 20 Feather-style icon identifiers.
/// Arbitrary SVG markup and external URLs are strictly rejected.
pub const ALLOWED_CATEGORY_ICONS: [&str; 20] = [
    "folder",
    "briefcase",
    "book",
    "user",
    "users",
    "globe",
    "code",
    "terminal",
    "server",
    "cloud",
    "shield",
    "lock",
    "key",
    "credit-card",
    "home",
    "smartphone",
    "wifi",
    "star",
    "tag",
    "archive",
];

pub const MIN_CATEGORY_NAME_LEN: usize = 1;
pub const MAX_CATEGORY_NAME_LEN: usize = 50;

pub const RESERVED_CATEGORY_NAMES: [&str; 3] = ["all", "all entries", "uncategorized"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CategorySummary {
    pub id: String,
    pub entry_type: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub sort_order: i32,
    pub entry_count: usize,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntryTypeOverview {
    pub entry_type: String,
    pub total_count: usize,
    pub uncategorized_count: usize,
    pub categories: Vec<CategorySummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SanitizationIssueKind {
    InvalidRecord,
    DuplicateId,
    DuplicateName,
    InvalidEntryType,
    InvalidIcon,
    DanglingAssignment,
    CrossEntryTypeAssignment,
    NormalizedRecord,
    SkippedRecord,
}

/// Diagnostic item describing a structural normalization or skipped category record.
/// NEVER includes entry titles, passwords, API keys, recovery codes, or any secret value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SanitizationIssue {
    pub kind: SanitizationIssueKind,
    pub detail: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SanitizationReport {
    pub issues: Vec<SanitizationIssue>,
    pub normalized_count: usize,
    pub skipped_count: usize,
    pub unassigned_entries: usize,
}

impl SanitizationReport {
    pub fn has_issues(&self) -> bool {
        !self.issues.is_empty()
    }

    pub fn push(&mut self, kind: SanitizationIssueKind, detail: impl Into<String>) {
        self.issues.push(SanitizationIssue {
            kind,
            detail: detail.into(),
        });
    }

    pub fn merge(&mut self, other: SanitizationReport) {
        self.issues.extend(other.issues);
        self.normalized_count += other.normalized_count;
        self.skipped_count += other.skipped_count;
        self.unassigned_entries += other.unassigned_entries;
    }
}

/// Validate and normalize an entry type against the 10 V1 entry types.
pub fn validate_entry_type(raw: &str) -> Result<String, String> {
    let normalized = raw.trim().to_lowercase();
    if VALID_ENTRY_TYPES.contains(&normalized.as_str()) {
        Ok(normalized)
    } else {
        Err("Invalid entry type".to_string())
    }
}

/// Returns true if a Unicode scalar value is a bidirectional formatting/override control character.
pub fn is_bidi_control(c: char) -> bool {
    matches!(
        c,
        '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
    )
}

/// Single authoritative category name validation & normalization procedure.
///
/// Rules:
/// - Reject control characters and bidirectional control characters.
/// - Trim leading/trailing whitespace and collapse repeated internal whitespace.
/// - Length must be between 1 and 50 Unicode scalar values.
/// - Reject reserved system names: All, All Entries, Uncategorized (case-insensitive).
pub fn validate_category_name(raw: &str) -> Result<String, String> {
    for c in raw.chars() {
        if c.is_control() {
            return Err("Category name cannot contain control characters".to_string());
        }
        if is_bidi_control(c) {
            return Err("Category name cannot contain bidirectional control characters".to_string());
        }
    }

    let normalized = raw
        .split_whitespace()
        .collect::<Vec<&str>>()
        .join(" ");

    let char_len = normalized.chars().count();
    if char_len < MIN_CATEGORY_NAME_LEN {
        return Err("Category name cannot be empty".to_string());
    }
    if char_len > MAX_CATEGORY_NAME_LEN {
        return Err(format!(
            "Category name must be {} characters or fewer",
            MAX_CATEGORY_NAME_LEN
        ));
    }

    let lower = normalized.to_lowercase();
    if RESERVED_CATEGORY_NAMES.contains(&lower.as_str()) {
        return Err(format!(
            "'{}' is a reserved system view name",
            normalized
        ));
    }

    Ok(normalized)
}

/// Validate a category icon against the controlled allowlist.
/// Returns `Ok(Some("folder"))` when `None` is supplied.
/// Rejects empty strings, unknown identifiers, SVG markup, and URLs.
pub fn validate_category_icon(icon: Option<&str>) -> Result<Option<String>, String> {
    match icon {
        None => Ok(Some(DEFAULT_CATEGORY_ICON.to_string())),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err("Invalid category icon identifier".to_string());
            }
            if ALLOWED_CATEGORY_ICONS.contains(&trimmed) {
                Ok(Some(trimmed.to_string()))
            } else {
                Err("Invalid category icon identifier".to_string())
            }
        }
    }
}

pub fn is_valid_icon_id(icon: &str) -> bool {
    ALLOWED_CATEGORY_ICONS.contains(&icon)
}

/// Enforce case-insensitive category name uniqueness within the same entry type.
pub fn ensure_unique_category_name(
    categories: &[CustomCategory],
    entry_type: &str,
    normalized_name: &str,
    exclude_id: Option<&str>,
) -> Result<(), String> {
    let target_lower = normalized_name.to_lowercase();
    let duplicate = categories.iter().any(|c| {
        c.entry_type.eq_ignore_ascii_case(entry_type)
            && Some(c.id.as_str()) != exclude_id
            && c.name.to_lowercase() == target_lower
    });
    if duplicate {
        return Err(format!(
            "A category named '{}' already exists in this vault type",
            normalized_name
        ));
    }
    Ok(())
}

/// Compute the category overview for a given entry type in a single O(N) pass over entries.
/// Never reads or serializes entry secrets.
pub fn compute_entry_type_overview(
    vault: &VaultData,
    entry_type: &str,
) -> Result<EntryTypeOverview, String> {
    let norm_type = validate_entry_type(entry_type)?;

    let mut type_cats: Vec<&CustomCategory> = vault
        .custom_categories
        .iter()
        .filter(|c| c.entry_type.eq_ignore_ascii_case(&norm_type))
        .collect();

    type_cats.sort_by(|a, b| {
        a.sort_order
            .cmp(&b.sort_order)
            .then_with(|| a.created_at.cmp(&b.created_at))
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut id_to_idx: HashMap<&str, usize> = HashMap::with_capacity(type_cats.len());
    for (idx, cat) in type_cats.iter().enumerate() {
        id_to_idx.insert(cat.id.as_str(), idx);
    }

    let mut counts = vec![0usize; type_cats.len()];
    let mut total_count = 0usize;
    let mut uncategorized_count = 0usize;

    for entry in &vault.entries {
        if !entry.category.eq_ignore_ascii_case(&norm_type) {
            continue;
        }
        total_count += 1;
        match entry.custom_category_id.as_deref() {
            Some(cid) => {
                if let Some(&idx) = id_to_idx.get(cid) {
                    counts[idx] += 1;
                } else {
                    uncategorized_count += 1;
                }
            }
            None => {
                uncategorized_count += 1;
            }
        }
    }

    let categories = type_cats
        .into_iter()
        .enumerate()
        .map(|(idx, cat)| CategorySummary {
            id: cat.id.clone(),
            entry_type: norm_type.clone(),
            name: cat.name.clone(),
            icon: Some(cat.effective_icon().to_string()),
            sort_order: cat.sort_order,
            entry_count: counts[idx],
            created_at: cat.created_at.clone(),
            updated_at: cat.updated_at.clone(),
        })
        .collect();

    Ok(EntryTypeOverview {
        entry_type: norm_type,
        total_count,
        uncategorized_count,
        categories,
    })
}

/// Extract a single category record defensively from an untrusted JSON value,
/// recovering valid fields and recording diagnostics without crashing vault load.
fn parse_raw_category_value(
    val: &serde_json::Value,
    index: usize,
    now: &str,
    report: &mut SanitizationReport,
) -> Option<CustomCategory> {
    let obj = match val.as_object() {
        Some(o) => o,
        None => {
            report.push(
                SanitizationIssueKind::InvalidRecord,
                format!("custom_categories[{}] was not an object", index),
            );
            report.push(
                SanitizationIssueKind::SkippedRecord,
                format!("Skipped non-object category record at index {}", index),
            );
            report.skipped_count += 1;
            return None;
        }
    };

    let raw_entry_type = match obj.get("entry_type").and_then(|v| v.as_str()) {
        Some(s) => s,
        None => {
            report.push(
                SanitizationIssueKind::InvalidEntryType,
                format!("custom_categories[{}] missing valid string entry_type", index),
            );
            report.push(
                SanitizationIssueKind::SkippedRecord,
                format!("Skipped category record at index {}", index),
            );
            report.skipped_count += 1;
            return None;
        }
    };

    let entry_type = match validate_entry_type(raw_entry_type) {
        Ok(et) => {
            if et != raw_entry_type {
                report.push(
                    SanitizationIssueKind::NormalizedRecord,
                    format!("Normalized entry_type on custom_categories[{}]", index),
                );
                report.normalized_count += 1;
            }
            et
        }
        Err(_) => {
            report.push(
                SanitizationIssueKind::InvalidEntryType,
                format!("custom_categories[{}] has unsupported entry_type", index),
            );
            report.push(
                SanitizationIssueKind::SkippedRecord,
                format!("Skipped category record at index {} with invalid entry_type", index),
            );
            report.skipped_count += 1;
            return None;
        }
    };

    let raw_name = match obj.get("name").and_then(|v| v.as_str()) {
        Some(s) => s,
        None => {
            report.push(
                SanitizationIssueKind::InvalidRecord,
                format!("custom_categories[{}] missing valid string name", index),
            );
            report.push(
                SanitizationIssueKind::SkippedRecord,
                format!("Skipped category record at index {} without name", index),
            );
            report.skipped_count += 1;
            return None;
        }
    };

    let name = match validate_category_name(raw_name) {
        Ok(n) => {
            if n != raw_name {
                report.push(
                    SanitizationIssueKind::NormalizedRecord,
                    format!("Normalized whitespace on custom_categories[{}] name", index),
                );
                report.normalized_count += 1;
            }
            n
        }
        Err(reason) => {
            report.push(
                SanitizationIssueKind::InvalidRecord,
                format!("custom_categories[{}] invalid name ({})", index, reason),
            );
            report.push(
                SanitizationIssueKind::SkippedRecord,
                format!("Skipped category record at index {} due to invalid name", index),
            );
            report.skipped_count += 1;
            return None;
        }
    };

    let id = match obj.get("id").and_then(|v| v.as_str()) {
        Some(raw_id) if !raw_id.trim().is_empty() => {
            let trimmed = raw_id.trim();
            if trimmed != raw_id {
                report.push(
                    SanitizationIssueKind::NormalizedRecord,
                    format!("Trimmed whitespace on custom_categories[{}] id", index),
                );
                report.normalized_count += 1;
            }
            trimmed.to_string()
        }
        _ => {
            report.push(
                SanitizationIssueKind::NormalizedRecord,
                format!("Assigned new UUID to custom_categories[{}] with missing id", index),
            );
            report.normalized_count += 1;
            uuid::Uuid::new_v4().to_string()
        }
    };

    let icon = match obj.get("icon") {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(s)) => {
            let trimmed = s.trim();
            if is_valid_icon_id(trimmed) {
                if trimmed != s {
                    report.push(
                        SanitizationIssueKind::NormalizedRecord,
                        format!("Trimmed whitespace on icon for category '{}'", id),
                    );
                    report.normalized_count += 1;
                }
                Some(trimmed.to_string())
            } else {
                report.push(
                    SanitizationIssueKind::InvalidIcon,
                    format!(
                        "Reset invalid icon on category '{}' to default folder icon",
                        id
                    ),
                );
                report.normalized_count += 1;
                None
            }
        }
        Some(_) => {
            report.push(
                SanitizationIssueKind::InvalidIcon,
                format!(
                    "Reset non-string icon on category '{}' to default folder icon",
                    id
                ),
            );
            report.normalized_count += 1;
            None
        }
    };

    let sort_order = match obj.get("sort_order").and_then(|v| v.as_i64()) {
        Some(n) if n >= i32::MIN as i64 && n <= i32::MAX as i64 => n as i32,
        None if !obj.contains_key("sort_order") => index as i32,
        _ => {
            report.push(
                SanitizationIssueKind::NormalizedRecord,
                format!("Reset invalid sort_order on category '{}'", id),
            );
            report.normalized_count += 1;
            index as i32
        }
    };

    let created_at = match obj.get("created_at").and_then(|v| v.as_str()).map(|s| s.trim()) {
        Some(s) if !s.is_empty() => s.to_string(),
        _ => now.to_string(),
    };

    let updated_at = match obj.get("updated_at").and_then(|v| v.as_str()).map(|s| s.trim()) {
        Some(s) if !s.is_empty() => s.to_string(),
        _ => created_at.clone(),
    };

    Some(CustomCategory {
        id,
        entry_type,
        name,
        icon,
        sort_order,
        created_at,
        updated_at,
    })
}

/// Serde lenient deserializer for `VaultData.custom_categories`.
/// Ensures direct `serde_json::from_str::<VaultData>` never fails on malformed category metadata.
pub fn deserialize_categories_defensive<'de, D>(
    deserializer: D,
) -> Result<Vec<CustomCategory>, D::Error>
where
    D: Deserializer<'de>,
{
    let mut raw_val = serde_json::Value::deserialize(deserializer)?;
    let mut report = SanitizationReport::default();
    let now = chrono::Utc::now().to_rfc3339();
    let out = match &raw_val {
        serde_json::Value::Array(items) => {
            let mut parsed = Vec::with_capacity(items.len());
            for (idx, item) in items.iter().enumerate() {
                if let Some(cat) = parse_raw_category_value(item, idx, &now, &mut report) {
                    parsed.push(cat);
                }
            }
            parsed
        }
        _ => Vec::new(),
    };
    zeroize_json_value(&mut raw_val);
    Ok(out)
}

/// Serde lenient deserializer for `VaultEntry.custom_category_id`.
/// Ensures malformed non-string category assignments never fail vault deserialization.
pub fn deserialize_category_id_defensive<'de, D>(
    deserializer: D,
) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let mut raw_val = serde_json::Value::deserialize(deserializer)?;
    let out = match &raw_val {
        serde_json::Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        _ => None,
    };
    zeroize_json_value(&mut raw_val);
    Ok(out)
}

/// Parse vault JSON defensively without running post-parse `sanitize_vault_categories` yet.
/// Deserializes directly from `&serde_json::Value` (avoiding unzeroized plaintext secret clones)
/// and explicitly zeroizes the intermediate JSON tree before returning.
pub fn parse_vault_data_defensive_raw(
    bytes: &[u8],
) -> Result<(VaultData, SanitizationReport), serde_json::Error> {
    let mut root_val: serde_json::Value = serde_json::from_slice(bytes)?;
    let mut report = SanitizationReport::default();
    let now = chrono::Utc::now().to_rfc3339();
    let mut recovered_categories: Vec<CustomCategory> = Vec::new();

    if let Some(root_obj) = root_val.as_object_mut() {
        // 1. Extract and defensively parse custom_categories once (zeroizing temporary raw JSON)
        if let Some(mut raw_cats) = root_obj.remove("custom_categories") {
            match &raw_cats {
                serde_json::Value::Null => {}
                serde_json::Value::Array(items) => {
                    recovered_categories.reserve(items.len());
                    for (idx, item) in items.iter().enumerate() {
                        if let Some(cat) = parse_raw_category_value(item, idx, &now, &mut report) {
                            recovered_categories.push(cat);
                        }
                    }
                }
                _ => {
                    report.push(
                        SanitizationIssueKind::InvalidRecord,
                        "Root custom_categories field was not an array; reset to empty list",
                    );
                    report.skipped_count += 1;
                }
            }
            zeroize_json_value(&mut raw_cats);
        }

        // 2. Inspect raw custom_category_id types on entries without touching secrets
        if let Some(serde_json::Value::Array(entries)) = root_obj.get_mut("entries") {
            for (idx, entry_val) in entries.iter_mut().enumerate() {
                if let Some(entry_obj) = entry_val.as_object_mut() {
                    let action = match entry_obj.get("custom_category_id") {
                        None | Some(serde_json::Value::Null) => 0,
                        Some(serde_json::Value::String(s)) => {
                            let trimmed = s.trim();
                            if trimmed.is_empty() {
                                1 // empty string -> remove
                            } else if trimmed != s {
                                2 // whitespace padded -> trim
                            } else {
                                0
                            }
                        }
                        Some(_) => 3, // non-string -> remove & record dangling
                    };

                    match action {
                        1 => {
                            if let Some(mut old) = entry_obj.remove("custom_category_id") {
                                zeroize_json_value(&mut old);
                            }
                            report.push(
                                SanitizationIssueKind::NormalizedRecord,
                                format!("Cleared empty custom_category_id on entry index {}", idx),
                            );
                            report.normalized_count += 1;
                        }
                        2 => {
                            if let Some(serde_json::Value::String(s)) =
                                entry_obj.get_mut("custom_category_id")
                            {
                                *s = s.trim().to_string();
                            }
                            report.push(
                                SanitizationIssueKind::NormalizedRecord,
                                format!(
                                    "Trimmed whitespace on custom_category_id on entry index {}",
                                    idx
                                ),
                            );
                            report.normalized_count += 1;
                        }
                        3 => {
                            if let Some(mut old) = entry_obj.remove("custom_category_id") {
                                zeroize_json_value(&mut old);
                            }
                            report.push(
                                SanitizationIssueKind::DanglingAssignment,
                                format!(
                                    "Cleared non-string custom_category_id on entry index {}",
                                    idx
                                ),
                            );
                            report.unassigned_entries += 1;
                        }
                        _ => {}
                    }
                }
            }
        }
    }

    // Borrow `&root_val` directly for deserialization so NO unzeroized clone of entry secrets is created
    let parsed_res: Result<VaultData, serde_json::Error> = VaultData::deserialize(&root_val);
    zeroize_json_value(&mut root_val);
    let mut vault_data = parsed_res?;
    vault_data.custom_categories = recovered_categories;

    Ok((vault_data, report))
}

/// Parse vault JSON defensively and run authoritative category sanitization,
/// returning both the recovered `VaultData` and a structural `SanitizationReport`.
/// Temporary JSON buffers are explicitly zeroized before returning.
pub fn parse_vault_data_defensive(
    bytes: &[u8],
) -> Result<(VaultData, SanitizationReport), serde_json::Error> {
    let (mut vault_data, mut report) = parse_vault_data_defensive_raw(bytes)?;
    let post_report = sanitize_vault_categories(&mut vault_data);
    report.merge(post_report);
    Ok((vault_data, report))
}

/// Single authoritative sanitization procedure for in-memory `VaultData`.
///
/// Verifies:
/// - Category ID uniqueness
/// - Category name uniqueness per entry type (case-insensitive)
/// - Valid entry type
/// - Valid category icon
/// - Valid contiguous sort order per entry type
/// - Valid category references on entries
/// - Entry assignment matches the category's entry type
///
/// Invalid or dangling assignments become Uncategorized (`None`) without mutating
/// unrelated entry fields or timestamps.
pub fn sanitize_vault_categories(vault: &mut VaultData) -> SanitizationReport {
    let mut report = SanitizationReport::default();
    let now = chrono::Utc::now().to_rfc3339();

    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut seen_names_per_type: HashSet<(String, String)> = HashSet::new();
    let mut surviving: Vec<CustomCategory> = Vec::with_capacity(vault.custom_categories.len());

    for mut cat in vault.custom_categories.drain(..) {
        // 1. Validate entry type
        let norm_type = match validate_entry_type(&cat.entry_type) {
            Ok(et) => {
                if et != cat.entry_type {
                    cat.entry_type = et.clone();
                    report.push(
                        SanitizationIssueKind::NormalizedRecord,
                        format!("Normalized entry_type for category '{}'", cat.id),
                    );
                    report.normalized_count += 1;
                }
                et
            }
            Err(_) => {
                report.push(
                    SanitizationIssueKind::InvalidEntryType,
                    format!("Removed category '{}' with invalid entry_type", cat.id),
                );
                report.push(
                    SanitizationIssueKind::SkippedRecord,
                    format!("Skipped category '{}'", cat.id),
                );
                report.skipped_count += 1;
                continue;
            }
        };

        // 2. Validate and normalize category name
        let norm_name = match validate_category_name(&cat.name) {
            Ok(n) => {
                if n != cat.name {
                    cat.name = n.clone();
                    report.push(
                        SanitizationIssueKind::NormalizedRecord,
                        format!("Normalized name on category '{}'", cat.id),
                    );
                    report.normalized_count += 1;
                }
                n
            }
            Err(reason) => {
                report.push(
                    SanitizationIssueKind::InvalidRecord,
                    format!("Removed category '{}' with invalid name ({})", cat.id, reason),
                );
                report.push(
                    SanitizationIssueKind::SkippedRecord,
                    format!("Skipped category '{}'", cat.id),
                );
                report.skipped_count += 1;
                continue;
            }
        };

        // 3. Ensure non-empty unique category ID
        let trimmed_id = cat.id.trim().to_string();
        if trimmed_id.is_empty() {
            cat.id = uuid::Uuid::new_v4().to_string();
            report.push(
                SanitizationIssueKind::NormalizedRecord,
                "Generated UUID for category with empty id",
            );
            report.normalized_count += 1;
        } else if trimmed_id != cat.id {
            cat.id = trimmed_id;
            report.push(
                SanitizationIssueKind::NormalizedRecord,
                format!("Trimmed whitespace on category id '{}'", cat.id),
            );
            report.normalized_count += 1;
        }

        if !seen_ids.insert(cat.id.clone()) {
            report.push(
                SanitizationIssueKind::DuplicateId,
                format!("Removed duplicate category id '{}'", cat.id),
            );
            report.push(
                SanitizationIssueKind::SkippedRecord,
                format!("Skipped duplicate category id '{}'", cat.id),
            );
            report.skipped_count += 1;
            continue;
        }

        // 4. Enforce case-insensitive uniqueness per entry type
        let name_key = (norm_type.clone(), norm_name.to_lowercase());
        if !seen_names_per_type.insert(name_key) {
            report.push(
                SanitizationIssueKind::DuplicateName,
                format!(
                    "Removed duplicate category name in entry_type '{}' (id '{}')",
                    norm_type, cat.id
                ),
            );
            report.push(
                SanitizationIssueKind::SkippedRecord,
                format!("Skipped duplicate-name category '{}'", cat.id),
            );
            report.skipped_count += 1;
            continue;
        }

        // 5. Validate icon allowlist (preserve recoverable category by resetting bad icon)
        if let Some(ref ic) = cat.icon {
            let trimmed_ic = ic.trim();
            if is_valid_icon_id(trimmed_ic) {
                if trimmed_ic != ic {
                    cat.icon = Some(trimmed_ic.to_string());
                    report.push(
                        SanitizationIssueKind::NormalizedRecord,
                        format!("Trimmed icon identifier on category '{}'", cat.id),
                    );
                    report.normalized_count += 1;
                }
            } else {
                cat.icon = None;
                report.push(
                    SanitizationIssueKind::InvalidIcon,
                    format!(
                        "Reset invalid icon on category '{}' to default folder icon",
                        cat.id
                    ),
                );
                report.normalized_count += 1;
            }
        }

        // 6. Ensure timestamps are populated
        if cat.created_at.trim().is_empty() {
            cat.created_at = now.clone();
            report.normalized_count += 1;
        }
        if cat.updated_at.trim().is_empty() {
            cat.updated_at = cat.created_at.clone();
            report.normalized_count += 1;
        }

        surviving.push(cat);
    }

    // 7. Normalize sort_order contiguously per entry type
    let mut by_type: HashMap<String, Vec<CustomCategory>> = HashMap::new();
    for cat in surviving {
        by_type.entry(cat.entry_type.clone()).or_default().push(cat);
    }

    let mut normalized_all: Vec<CustomCategory> = Vec::new();
    for et in VALID_ENTRY_TYPES {
        if let Some(mut list) = by_type.remove(et) {
            list.sort_by(|a, b| {
                a.sort_order
                    .cmp(&b.sort_order)
                    .then_with(|| a.created_at.cmp(&b.created_at))
                    .then_with(|| a.id.cmp(&b.id))
            });
            for (idx, cat) in list.iter_mut().enumerate() {
                let expected = idx as i32;
                if cat.sort_order != expected {
                    cat.sort_order = expected;
                    report.push(
                        SanitizationIssueKind::NormalizedRecord,
                        format!("Normalized sort_order on category '{}' to {}", cat.id, expected),
                    );
                    report.normalized_count += 1;
                }
            }
            normalized_all.extend(list);
        }
    }

    vault.custom_categories = normalized_all;

    // 8. Build valid category lookup map and sanitize entry references without mutating entry secrets or timestamps
    let cat_type_map: HashMap<&str, &str> = vault
        .custom_categories
        .iter()
        .map(|c| (c.id.as_str(), c.entry_type.as_str()))
        .collect();

    for entry in &mut vault.entries {
        if let Some(ref cid) = entry.custom_category_id {
            match cat_type_map.get(cid.as_str()) {
                None => {
                    report.push(
                        SanitizationIssueKind::DanglingAssignment,
                        format!(
                            "Cleared dangling custom_category_id '{}' on entry '{}'",
                            cid, entry.id
                        ),
                    );
                    entry.custom_category_id = None;
                    report.unassigned_entries += 1;
                }
                Some(cat_entry_type) => {
                    if !entry.category.eq_ignore_ascii_case(cat_entry_type) {
                        report.push(
                            SanitizationIssueKind::CrossEntryTypeAssignment,
                            format!(
                                "Cleared cross-entry-type assignment '{}' on entry '{}'",
                                cid, entry.id
                            ),
                        );
                        entry.custom_category_id = None;
                        report.unassigned_entries += 1;
                    }
                }
            }
        }
    }

    report
}
