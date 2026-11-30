use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthSettings {
    #[serde(default = "default_auth_mode")]
    pub auth_mode: String, // "pin_and_password", "password_only", "pin_only"

    #[serde(default)]
    pub pin_hash: Option<String>,

    #[serde(default)]
    pub pin_length: Option<usize>,

    #[serde(default = "default_win_hello")]
    pub windows_hello_enabled: bool,

    #[serde(default = "default_auto_lock")]
    pub auto_lock_minutes: u32,

    #[serde(default = "default_clipboard_clear")]
    pub clipboard_clear_seconds: u32,

    #[serde(default)]
    pub privacy_auto_enable_on_blur: bool,

    #[serde(default)]
    pub privacy_start_enabled: bool,

    #[serde(default)]
    pub tray_enabled: bool,

    #[serde(default)]
    pub tray_close_to_tray: bool,

    #[serde(default)]
    pub tray_start_minimized: bool,
}

fn default_auth_mode() -> String {
    "pin_and_password".to_string()
}
fn default_win_hello() -> bool {
    false
}
fn default_auto_lock() -> u32 {
    5
}
fn default_clipboard_clear() -> u32 {
    30
}

impl Default for AuthSettings {
    fn default() -> Self {
        Self {
            auth_mode: default_auth_mode(),
            pin_hash: None,
            pin_length: None,
            windows_hello_enabled: default_win_hello(),
            auto_lock_minutes: default_auto_lock(),
            clipboard_clear_seconds: default_clipboard_clear(),
            privacy_auto_enable_on_blur: false,
            privacy_start_enabled: false,
            tray_enabled: false,
            tray_close_to_tray: false,
            tray_start_minimized: false,
        }
    }
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomCategory {
    pub id: String,
    pub entry_type: String,
    pub name: String,

    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,

    #[serde(default)]
    pub sort_order: i32,

    #[serde(default)]
    pub created_at: String,

    #[serde(default)]
    pub updated_at: String,
}

impl CustomCategory {
    pub fn effective_icon(&self) -> &str {
        self.icon
            .as_deref()
            .unwrap_or(crate::categories::DEFAULT_CATEGORY_ICON)
    }
}

impl zeroize::Zeroize for CustomCategory {
    fn zeroize(&mut self) {
        self.id.zeroize();
        self.entry_type.zeroize();
        self.name.zeroize();
        if let Some(ref mut icon) = self.icon {
            icon.zeroize();
        }
        self.icon = None;
        self.sort_order = 0;
        self.created_at.zeroize();
        self.updated_at.zeroize();
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultEntry {
    pub id: String,
    pub category: String,
    pub title: String,
    pub fields: serde_json::Value,

    #[serde(default)]
    pub notes: Option<String>,

    #[serde(default)]
    pub tags: Vec<String>,

    #[serde(default)]
    pub favorite: bool,

    #[serde(default, skip_serializing_if = "is_false")]
    pub hide_from_recent: bool,

    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::categories::deserialize_category_id_defensive"
    )]
    pub custom_category_id: Option<String>,

    #[serde(default)]
    pub created_at: String,

    #[serde(default)]
    pub modified_at: String,

    #[serde(default)]
    pub accessed_at: String,

    #[serde(flatten, default)]
    pub extra_fields: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultData {
    pub version: u32,
    pub entries: Vec<VaultEntry>,
    pub settings: AuthSettings,
    pub created_at: String,
    pub modified_at: String,

    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "crate::categories::deserialize_categories_defensive"
    )]
    pub custom_categories: Vec<CustomCategory>,

    #[serde(flatten, default)]
    pub extra_fields: serde_json::Map<String, serde_json::Value>,
}

impl Default for VaultData {
    fn default() -> Self {
        let now = chrono::Utc::now().to_rfc3339();
        Self {
            version: 1,
            entries: Vec::new(),
            settings: AuthSettings::default(),
            created_at: now.clone(),
            modified_at: now,
            custom_categories: Vec::new(),
            extra_fields: serde_json::Map::new(),
        }
    }
}

impl zeroize::Zeroize for VaultEntry {
    fn zeroize(&mut self) {
        self.id.zeroize();
        self.category.zeroize();
        self.title.zeroize();
        if let Some(ref mut n) = self.notes {
            n.zeroize();
        }
        self.notes = None;
        for tag in &mut self.tags {
            tag.zeroize();
        }
        self.tags.clear();
        if let Some(ref mut cid) = self.custom_category_id {
            cid.zeroize();
        }
        self.custom_category_id = None;
        self.favorite = false;
        self.hide_from_recent = false;
        self.created_at.zeroize();
        self.modified_at.zeroize();
        self.accessed_at.zeroize();
        zeroize_json_value(&mut self.fields);
        for (_, val) in self.extra_fields.iter_mut() {
            zeroize_json_value(val);
        }
        self.extra_fields.clear();
    }
}

pub fn zeroize_json_value(v: &mut serde_json::Value) {
    match v {
        serde_json::Value::String(s) => {
            s.zeroize();
            *s = String::new();
        }
        serde_json::Value::Array(arr) => {
            for item in arr.iter_mut() {
                zeroize_json_value(item);
            }
            arr.clear();
        }
        serde_json::Value::Object(map) => {
            for (_, val) in map.iter_mut() {
                zeroize_json_value(val);
            }
            map.clear();
        }
        _ => {}
    }
}

impl zeroize::Zeroize for VaultData {
    fn zeroize(&mut self) {
        for entry in &mut self.entries {
            entry.zeroize();
        }
        self.entries.clear();
        for cat in &mut self.custom_categories {
            cat.zeroize();
        }
        self.custom_categories.clear();
        for (_, val) in self.extra_fields.iter_mut() {
            zeroize_json_value(val);
        }
        self.extra_fields.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_vault_data_serialization() {
        let mut vault = VaultData::default();
        let entry = VaultEntry {
            id: "uuid-1234".to_string(),
            category: "recovery_code".to_string(),
            title: "Discord Backup".to_string(),
            fields: serde_json::json!({
                "service": "Discord",
                "codes": [
                    { "code": "xxxx-xxxx", "used": false },
                    { "code": "yyyy-yyyy", "used": true }
                ]
            }),
            notes: Some("Keep safe".to_string()),
            tags: vec!["2fa".to_string(), "discord".to_string()],
            favorite: true,
            hide_from_recent: false,
            custom_category_id: None,
            created_at: "2026-10-31T00:00:00Z".to_string(),
            modified_at: "2026-10-31T00:00:00Z".to_string(),
            accessed_at: "2026-10-31T00:00:00Z".to_string(),
            extra_fields: serde_json::Map::new(),
        };
        vault.entries.push(entry);

        let json = serde_json::to_string(&vault).unwrap();
        let deserialized: VaultData = serde_json::from_str(&json).unwrap();

        assert_eq!(deserialized.entries.len(), 1);
        assert_eq!(deserialized.entries[0].title, "Discord Backup");
        assert_eq!(deserialized.entries[0].category, "recovery_code");
    }

    #[test]
    fn test_zeroize_vault_data() {
        let mut vault = VaultData::default();
        let entry = VaultEntry {
            id: "uuid-sensitive".to_string(),
            category: "login".to_string(),
            title: "SuperSecretSite".to_string(),
            fields: serde_json::json!({
                "password": "MySuperSecretPassword123!",
                "api_key": "sk-1234567890abcdef"
            }),
            notes: Some("Confidential note".to_string()),
            tags: vec!["critical".to_string()],
            favorite: false,
            hide_from_recent: false,
            custom_category_id: None,
            created_at: "".to_string(),
            modified_at: "".to_string(),
            accessed_at: "".to_string(),
            extra_fields: serde_json::Map::new(),
        };
        vault.entries.push(entry);

        assert_eq!(vault.entries.len(), 1);
        vault.zeroize();
        assert_eq!(vault.entries.len(), 0);
    }
}

